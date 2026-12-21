use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;

#[cfg(target_os = "linux")]
use zbus::zvariant::{OwnedValue, Value};

const MPRIS_PREFIX: &str = "org.mpris.MediaPlayer2.";
const MPRIS_OBJECT_PATH: &str = "/org/mpris/MediaPlayer2";
const MPRIS_ROOT_IFACE: &str = "org.mpris.MediaPlayer2";
const MPRIS_PLAYER_IFACE: &str = "org.mpris.MediaPlayer2.Player";
const DBUS_PROPS_IFACE: &str = "org.freedesktop.DBus.Properties";
const MAX_ART_FILE_BYTES: u64 = 15 * 1024 * 1024;
const MAX_REMOTE_ART_BYTES: usize = 1024 * 1024; // 1 MB max body
const REMOTE_ART_TIMEOUT: Duration = Duration::from_millis(1500);
const MAX_ART_CACHE_ENTRIES: usize = 24;
const MAX_INLINE_DATA_URL_LEN: usize = 256 * 1024;
const MAX_REMOTE_URL_LEN: usize = 1024;
#[cfg(target_os = "linux")]
const DBUS_CALL_TIMEOUT_MS: u64 = 650;
#[cfg(target_os = "linux")]
const MAX_PLAYERS_TO_SCAN: usize = 8;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaStatus {
    pub available: bool,
    pub player_name: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub status: String, // "Playing" | "Paused" | "Stopped"
    pub art_data_url: Option<String>,
}

impl MediaStatus {
    pub fn empty() -> Self {
        Self {
            available: false,
            player_name: String::new(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            status: "Stopped".to_string(),
            art_data_url: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlayerCandidate {
    pub bus_name: String,
    pub player_name: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub status: String,
    pub art_url: Option<String>,
}

#[derive(Debug)]
pub(crate) struct ArtLruCache {
    capacity: usize,
    entries: Vec<(String, Option<String>)>,
}

impl ArtLruCache {
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: Vec::with_capacity(capacity.max(1)),
        }
    }

    pub(crate) fn get(&mut self, key: &str) -> Option<Option<String>> {
        let pos = self.entries.iter().position(|(k, _)| k == key)?;
        let item = self.entries.remove(pos);
        let value = item.1.clone();
        self.entries.push(item);
        Some(value)
    }

    pub(crate) fn insert(&mut self, key: String, value: Option<String>) {
        if let Some(pos) = self.entries.iter().position(|(k, _)| k == &key) {
            self.entries.remove(pos);
        } else if self.entries.len() >= self.capacity {
            self.entries.remove(0);
        }
        self.entries.push((key, value));
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }
}

pub struct MediaState {
    #[cfg(target_os = "linux")]
    conn: Mutex<Option<zbus::Connection>>,
    art_cache: Arc<Mutex<ArtLruCache>>,
    in_flight_remote: Arc<Mutex<HashSet<String>>>,
    last_active_bus: Mutex<Option<String>>,
}

impl MediaState {
    pub fn new() -> Self {
        Self {
            #[cfg(target_os = "linux")]
            conn: Mutex::new(None),
            art_cache: Arc::new(Mutex::new(ArtLruCache::new(MAX_ART_CACHE_ENTRIES))),
            in_flight_remote: Arc::new(Mutex::new(HashSet::new())),
            last_active_bus: Mutex::new(None),
        }
    }

    fn get_cached_art(&self, key: &str) -> Option<Option<String>> {
        self.art_cache
            .lock()
            .ok()
            .and_then(|mut cache| cache.get(key))
    }

    fn store_cached_art(&self, key: String, value: Option<String>) {
        if let Ok(mut cache) = self.art_cache.lock() {
            cache.insert(key, value);
        }
    }
}

pub(crate) fn map_media_control_action(action: &str) -> Result<&'static str, String> {
    match action.trim() {
        "play_pause" => Ok("PlayPause"),
        "next" => Ok("Next"),
        "previous" => Ok("Previous"),
        other => Err(format!("Acción multimedia no reconocida: {other}")),
    }
}

pub(crate) fn normalize_playback_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "playing" => "Playing",
        "paused" => "Paused",
        _ => "Stopped",
    }
}

pub(crate) fn parse_player_name_from_bus(bus_name: &str) -> String {
    let suffix = bus_name.strip_prefix(MPRIS_PREFIX).unwrap_or(bus_name);
    let base = suffix
        .split(".instance")
        .next()
        .unwrap_or(suffix)
        .trim();

    let lower = base.to_ascii_lowercase();
    match lower.as_str() {
        "plasma-browser-integration" => "Navegador".to_string(),
        "chromium" | "chrome" => "Chromium".to_string(),
        "firefox" => "Firefox".to_string(),
        "spotify" => "Spotify".to_string(),
        "vlc" => "VLC".to_string(),
        "mpv" => "mpv".to_string(),
        "elisa" => "Elisa".to_string(),
        "strawberry" => "Strawberry".to_string(),
        "rhythmbox" => "Rhythmbox".to_string(),
        "amberol" => "Amberol".to_string(),
        "lollypop" => "Lollypop".to_string(),
        "audacious" => "Audacious".to_string(),
        "clementine" => "Clementine".to_string(),
        "brave" => "Brave".to_string(),
        _ => {
            let short = base.rsplit('.').next().unwrap_or(base).trim();
            if short.is_empty() {
                "Reproductor".to_string()
            } else {
                let mut chars = short.chars();
                match chars.next() {
                    Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                    None => "Reproductor".to_string(),
                }
            }
        }
    }
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

pub(crate) fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn decode_file_url_to_path(art_url: &str) -> Option<PathBuf> {
    let trimmed = art_url.trim();
    let rest = trimmed
        .strip_prefix("file://localhost/")
        .map(|s| format!("/{s}"))
        .or_else(|| trimmed.strip_prefix("file://").map(ToString::to_string))?;

    let path_only = rest.split(['?', '#']).next().unwrap_or(&rest);
    if !path_only.starts_with('/') {
        return None;
    }

    let decoded = percent_decode_utf8(path_only);
    if decoded.is_empty() || decoded.contains('\0') {
        return None;
    }

    let path = PathBuf::from(decoded);
    if path.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return None;
    }
    Some(path)
}

pub(crate) fn select_preferred_player<'a>(
    candidates: &'a [PlayerCandidate],
    last_active_bus: Option<&str>,
) -> Option<&'a PlayerCandidate> {
    candidates
        .iter()
        .filter(|c| {
            c.status == "Playing"
                || c.status == "Paused"
                || !c.title.trim().is_empty()
                || !c.artist.trim().is_empty()
        })
        .max_by_key(|c| {
            let status_rank: u8 = match c.status.as_str() {
                "Playing" => 3,
                "Paused" => 2,
                _ => 1,
            };
            let has_title: u8 = u8::from(!c.title.trim().is_empty());
            let has_art: u8 = u8::from(c.art_url.as_deref().is_some_and(|u| !u.is_empty()));
            let is_last: u8 = u8::from(last_active_bus.is_some_and(|b| b == c.bus_name));
            (status_rank, has_title, is_last, has_art)
        })
}

#[cfg(target_os = "linux")]
fn unwrap_value<'a>(mut val: &'a Value<'a>) -> &'a Value<'a> {
    while let Value::Value(inner) = val {
        val = inner.as_ref();
    }
    val
}

#[cfg(target_os = "linux")]
fn value_to_string(val: &Value<'_>) -> Option<String> {
    match unwrap_value(val) {
        Value::Str(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn value_to_joined_strings(val: &Value<'_>) -> Option<String> {
    match unwrap_value(val) {
        Value::Str(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Array(arr) => {
            let parts: Vec<String> = arr
                .iter()
                .filter_map(value_to_string)
                .filter(|s| !s.is_empty())
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(", "))
            }
        }
        _ => None,
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn extract_metadata_fields(
    metadata: &HashMap<String, OwnedValue>,
) -> (String, String, String, Option<String>) {
    let title = metadata
        .get("xesam:title")
        .and_then(|v| value_to_string(v))
        .unwrap_or_default();

    let artist = metadata
        .get("xesam:artist")
        .and_then(|v| value_to_joined_strings(v))
        .or_else(|| {
            metadata
                .get("xesam:albumArtist")
                .and_then(|v| value_to_joined_strings(v))
        })
        .unwrap_or_default();

    let album = metadata
        .get("xesam:album")
        .and_then(|v| value_to_string(v))
        .unwrap_or_default();

    let art_url = metadata
        .get("mpris:artUrl")
        .and_then(|v| value_to_string(v));

    (title, artist, album, art_url)
}

fn is_private_or_loopback_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.starts_with('[')
        || lower.contains(':')
    {
        return true;
    }

    if let Ok(ip) = lower.parse::<std::net::Ipv4Addr>() {
        return ip.is_loopback()
            || ip.is_private()
            || ip.is_link_local()
            || ip.is_unspecified()
            || ip.is_broadcast()
            || ip.is_multicast();
    }

    false
}

pub(crate) fn validate_remote_art_url(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_REMOTE_URL_LEN
        || !trimmed.starts_with("https://")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }

    let after_scheme = &trimmed["https://".len()..];
    let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return None;
    }

    let host = match authority.split_once(':') {
        Some((h, port)) => {
            if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            h
        }
        None => authority,
    };

    if host.is_empty()
        || !host.contains('.')
        || host.starts_with('.')
        || host.ends_with('.')
        || is_private_or_loopback_host(host)
    {
        return None;
    }

    Some(trimmed)
}

#[cfg(target_os = "linux")]
fn load_resized_art_data_url_sync(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_ART_FILE_BYTES {
        return None;
    }

    let pixbuf = gtk::gdk_pixbuf::Pixbuf::from_file_at_scale(path, 128, 128, true).ok()?;
    let bytes = pixbuf
        .save_to_bufferv("jpeg", &[("quality", "82")])
        .ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/jpeg;base64,{}",
        crate::wallpapers::encode_base64(&bytes)
    ))
}

#[cfg(target_os = "linux")]
fn resize_art_bytes_to_data_url_sync(raw_bytes: &[u8]) -> Option<String> {
    use gtk::gdk_pixbuf::prelude::PixbufLoaderExt;

    if raw_bytes.is_empty() || raw_bytes.len() > MAX_REMOTE_ART_BYTES {
        return None;
    }

    let loader = gtk::gdk_pixbuf::PixbufLoader::new();
    loader.write(raw_bytes).ok()?;
    loader.close().ok()?;
    let pixbuf = loader.pixbuf()?;

    let w = pixbuf.width();
    let h = pixbuf.height();
    if w <= 0 || h <= 0 {
        return None;
    }

    let scaled = if w > 128 || h > 128 {
        let ratio = 128.0 / f64::from(w.max(h));
        let tw = ((f64::from(w) * ratio).round() as i32).max(1);
        let th = ((f64::from(h) * ratio).round() as i32).max(1);
        pixbuf.scale_simple(tw, th, gtk::gdk_pixbuf::InterpType::Bilinear)?
    } else {
        pixbuf
    };

    let jpeg = scaled
        .save_to_bufferv("jpeg", &[("quality", "82")])
        .ok()?;
    if jpeg.is_empty() {
        return None;
    }

    Some(format!(
        "data:image/jpeg;base64,{}",
        crate::wallpapers::encode_base64(&jpeg)
    ))
}

#[cfg(not(target_os = "linux"))]
fn load_resized_art_data_url_sync(_path: &Path) -> Option<String> {
    None
}

#[cfg(not(target_os = "linux"))]
fn resize_art_bytes_to_data_url_sync(_raw_bytes: &[u8]) -> Option<String> {
    None
}

fn fetch_remote_art_bytes_blocking(url: &str) -> Option<Vec<u8>> {
    let valid_url = validate_remote_art_url(url)?;

    let mut child = Command::new("curl")
        .args([
            "--silent",
            "--fail",
            "--location",
            "--max-redirs",
            "3",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "1",
            "--max-time",
            "1.5",
            "--max-filesize",
            "1048576",
            "--",
            valid_url,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let stdout_pipe = child.stdout.take()?;
    let reader_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut limited = stdout_pipe.take((MAX_REMOTE_ART_BYTES + 1) as u64);
        let _ = limited.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + REMOTE_ART_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader_handle.join();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader_handle.join();
                return None;
            }
        }
    };

    let bytes = reader_handle.join().ok()?;
    if !status.success() || bytes.is_empty() || bytes.len() > MAX_REMOTE_ART_BYTES {
        return None;
    }

    Some(bytes)
}

fn download_and_resize_remote_art_blocking(url: &str) -> Option<String> {
    let bytes = fetch_remote_art_bytes_blocking(url)?;
    resize_art_bytes_to_data_url_sync(&bytes)
}

fn schedule_remote_art_fetch(state: &MediaState, url: String) {
    let inserted = state
        .in_flight_remote
        .lock()
        .ok()
        .is_some_and(|mut set| set.insert(url.clone()));
    if !inserted {
        return;
    }

    let cache_arc = Arc::clone(&state.art_cache);
    let in_flight_arc = Arc::clone(&state.in_flight_remote);

    tauri::async_runtime::spawn(async move {
        let fetch_url = url.clone();
        let data_url = tauri::async_runtime::spawn_blocking(move || {
            download_and_resize_remote_art_blocking(&fetch_url)
        })
        .await
        .ok()
        .flatten();

        if let Ok(mut cache) = cache_arc.lock() {
            cache.insert(url.clone(), data_url);
        }
        if let Ok(mut set) = in_flight_arc.lock() {
            set.remove(&url);
        }
    });
}

async fn resolve_art_data_url(state: &MediaState, art_url: Option<&str>) -> Option<String> {
    let raw = art_url?.trim();
    if raw.is_empty() {
        return None;
    }

    if let Some(cached) = state.get_cached_art(raw) {
        return cached;
    }

    if raw.starts_with("data:image/") && raw.len() <= MAX_INLINE_DATA_URL_LEN {
        let resolved = Some(raw.to_string());
        state.store_cached_art(raw.to_string(), resolved.clone());
        return resolved;
    }

    if let Some(path) = decode_file_url_to_path(raw) {
        let resolved =
            tauri::async_runtime::spawn_blocking(move || load_resized_art_data_url_sync(&path))
                .await
                .ok()
                .flatten();
        state.store_cached_art(raw.to_string(), resolved.clone());
        return resolved;
    }

    if let Some(valid_https) = validate_remote_art_url(raw) {
        // Descarga asíncrona en segundo plano sin bloquear jamás el sondeo de reproducción
        schedule_remote_art_fetch(state, valid_https.to_string());
        return None;
    }

    state.store_cached_art(raw.to_string(), None);
    None
}

#[cfg(target_os = "linux")]
async fn get_session_connection(state: &MediaState) -> Result<zbus::Connection, String> {
    if let Ok(guard) = state.conn.lock() {
        if let Some(conn) = guard.as_ref() {
            return Ok(conn.clone());
        }
    }

    let conn = tokio::time::timeout(
        Duration::from_millis(DBUS_CALL_TIMEOUT_MS),
        zbus::Connection::session(),
    )
    .await
    .map_err(|_| "Tiempo de espera agotado al conectar con D-Bus.".to_string())?
    .map_err(|e| format!("No se pudo conectar con la sesión D-Bus: {e}"))?;

    if let Ok(mut guard) = state.conn.lock() {
        *guard = Some(conn.clone());
    }
    Ok(conn)
}

#[cfg(target_os = "linux")]
async fn list_mpris_bus_names(conn: &zbus::Connection) -> Vec<String> {
    let proxy = match zbus::Proxy::new(
        conn,
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
    )
    .await
    {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };

    let names: Vec<String> = match tokio::time::timeout(
        Duration::from_millis(DBUS_CALL_TIMEOUT_MS),
        proxy.call::<_, _, Vec<String>>("ListNames", &()),
    )
    .await
    {
        Ok(Ok(list)) => list,
        _ => return Vec::new(),
    };

    names
        .into_iter()
        .filter(|name| name.starts_with(MPRIS_PREFIX) && name.len() > MPRIS_PREFIX.len())
        .take(MAX_PLAYERS_TO_SCAN)
        .collect()
}

#[cfg(target_os = "linux")]
async fn inspect_mpris_player(
    conn: &zbus::Connection,
    bus_name: &str,
) -> Option<PlayerCandidate> {
    let props_proxy = zbus::Proxy::new(
        conn,
        bus_name,
        MPRIS_OBJECT_PATH,
        DBUS_PROPS_IFACE,
    )
    .await
    .ok()?;

    let props = tokio::time::timeout(
        Duration::from_millis(DBUS_CALL_TIMEOUT_MS),
        props_proxy.call::<_, _, HashMap<String, OwnedValue>>("GetAll", &(MPRIS_PLAYER_IFACE,)),
    )
    .await
    .ok()?
    .ok()?;

    let raw_status = props
        .get("PlaybackStatus")
        .and_then(|v| value_to_string(v))
        .unwrap_or_else(|| "Stopped".to_string());
    let status = normalize_playback_status(&raw_status).to_string();

    let (title, artist, album, art_url) = props
        .get("Metadata")
        .and_then(|v| HashMap::<String, OwnedValue>::try_from(v.clone()).ok())
        .map(|meta| extract_metadata_fields(&meta))
        .unwrap_or_else(|| (String::new(), String::new(), String::new(), None));

    Some(PlayerCandidate {
        bus_name: bus_name.to_string(),
        player_name: parse_player_name_from_bus(bus_name),
        title,
        artist,
        album,
        status,
        art_url,
    })
}

#[cfg(target_os = "linux")]
async fn fetch_player_identity(conn: &zbus::Connection, bus_name: &str) -> Option<String> {
    let props_proxy = zbus::Proxy::new(
        conn,
        bus_name,
        MPRIS_OBJECT_PATH,
        DBUS_PROPS_IFACE,
    )
    .await
    .ok()?;

    let val = tokio::time::timeout(
        Duration::from_millis(350),
        props_proxy.call::<_, _, OwnedValue>("Get", &(MPRIS_ROOT_IFACE, "Identity")),
    )
    .await
    .ok()?
    .ok()?;

    value_to_string(&val)
}

#[cfg(target_os = "linux")]
async fn query_all_players(conn: &zbus::Connection) -> Vec<PlayerCandidate> {
    let bus_names = list_mpris_bus_names(conn).await;
    if bus_names.is_empty() {
        return Vec::new();
    }

    let mut players = Vec::with_capacity(bus_names.len());
    for name in bus_names {
        if let Some(candidate) = inspect_mpris_player(conn, &name).await {
            players.push(candidate);
        }
    }
    players
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn get_media_status(state: State<'_, MediaState>) -> Result<MediaStatus, String> {
    let conn = match get_session_connection(&state).await {
        Ok(c) => c,
        Err(_) => return Ok(MediaStatus::empty()),
    };

    let candidates = query_all_players(&conn).await;
    if candidates.is_empty() {
        return Ok(MediaStatus::empty());
    }

    let last_bus = state
        .last_active_bus
        .lock()
        .ok()
        .and_then(|g| g.clone());

    let Some(winner) = select_preferred_player(&candidates, last_bus.as_deref()) else {
        return Ok(MediaStatus::empty());
    };

    if let Ok(mut guard) = state.last_active_bus.lock() {
        *guard = Some(winner.bus_name.clone());
    }

    let identity = fetch_player_identity(&conn, &winner.bus_name)
        .await
        .unwrap_or_else(|| winner.player_name.clone());

    let art_data_url = resolve_art_data_url(&state, winner.art_url.as_deref()).await;

    Ok(MediaStatus {
        available: true,
        player_name: identity,
        title: winner.title.clone(),
        artist: winner.artist.clone(),
        album: winner.album.clone(),
        status: winner.status.clone(),
        art_data_url,
    })
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn get_media_status(_state: State<'_, MediaState>) -> Result<MediaStatus, String> {
    Ok(MediaStatus::empty())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn media_control(action: String, state: State<'_, MediaState>) -> Result<(), String> {
    let method = map_media_control_action(&action)?;
    let conn = get_session_connection(&state).await?;

    let candidates = query_all_players(&conn).await;
    if candidates.is_empty() {
        return Err("No hay ningún reproductor activo.".to_string());
    }

    let last_bus = state
        .last_active_bus
        .lock()
        .ok()
        .and_then(|g| g.clone());

    let target_bus = select_preferred_player(&candidates, last_bus.as_deref())
        .or_else(|| candidates.first())
        .map(|c| c.bus_name.clone())
        .ok_or_else(|| "No hay ningún reproductor activo.".to_string())?;

    if let Ok(mut guard) = state.last_active_bus.lock() {
        *guard = Some(target_bus.clone());
    }

    let player_proxy = zbus::Proxy::new(
        &conn,
        target_bus.as_str(),
        MPRIS_OBJECT_PATH,
        MPRIS_PLAYER_IFACE,
    )
    .await
    .map_err(|e| format!("No se pudo conectar con el reproductor: {e}"))?;

    tokio::time::timeout(
        Duration::from_millis(DBUS_CALL_TIMEOUT_MS),
        player_proxy.call::<_, _, ()>(method, &()),
    )
    .await
    .map_err(|_| "El reproductor no respondió a tiempo.".to_string())?
    .map_err(|e| format!("No se pudo controlar el reproductor: {e}"))?;

    Ok(())
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn media_control(action: String, _state: State<'_, MediaState>) -> Result<(), String> {
    let _ = map_media_control_action(&action)?;
    Err("Control multimedia MPRIS disponible solo en Linux.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_media_control_actions_safely() {
        assert_eq!(map_media_control_action("play_pause").unwrap(), "PlayPause");
        assert_eq!(map_media_control_action("next").unwrap(), "Next");
        assert_eq!(map_media_control_action("previous").unwrap(), "Previous");
        assert!(map_media_control_action("stop").is_err());
        assert!(map_media_control_action("").is_err());
    }

    #[test]
    fn parses_friendly_player_names_from_mpris_bus() {
        assert_eq!(
            parse_player_name_from_bus("org.mpris.MediaPlayer2.spotify"),
            "Spotify"
        );
        assert_eq!(
            parse_player_name_from_bus("org.mpris.MediaPlayer2.firefox.instance_1_4821"),
            "Firefox"
        );
        assert_eq!(
            parse_player_name_from_bus("org.mpris.MediaPlayer2.plasma-browser-integration"),
            "Navegador"
        );
        assert_eq!(
            parse_player_name_from_bus("org.mpris.MediaPlayer2.vlc"),
            "VLC"
        );
        assert_eq!(
            parse_player_name_from_bus("org.mpris.MediaPlayer2.org.gnome.Lollypop"),
            "Lollypop"
        );
    }

    #[test]
    fn decodes_file_urls_and_rejects_unsafe_or_remote_urls() {
        assert_eq!(
            decode_file_url_to_path("file:///home/user/M%C3%BAsica/cover%20art.jpg"),
            Some(PathBuf::from("/home/user/Música/cover art.jpg"))
        );
        assert_eq!(
            decode_file_url_to_path("file://localhost/tmp/art.png?v=1"),
            Some(PathBuf::from("/tmp/art.png"))
        );
        assert_eq!(
            decode_file_url_to_path("https://i.scdn.co/image/abc"),
            None
        );
        assert_eq!(
            decode_file_url_to_path("file:///home/user/../etc/passwd"),
            None
        );
    }

    #[test]
    fn prefers_playing_over_paused_and_stopped_players() {
        let candidates = vec![
            PlayerCandidate {
                bus_name: "org.mpris.MediaPlayer2.vlc".to_string(),
                player_name: "VLC".to_string(),
                title: "Clip".to_string(),
                artist: "".to_string(),
                album: "".to_string(),
                status: "Stopped".to_string(),
                art_url: None,
            },
            PlayerCandidate {
                bus_name: "org.mpris.MediaPlayer2.firefox.instance_1_2".to_string(),
                player_name: "Firefox".to_string(),
                title: "Lo-Fi Radio".to_string(),
                artist: "Chilled".to_string(),
                album: "".to_string(),
                status: "Paused".to_string(),
                art_url: None,
            },
            PlayerCandidate {
                bus_name: "org.mpris.MediaPlayer2.spotify".to_string(),
                player_name: "Spotify".to_string(),
                title: "Midnight City".to_string(),
                artist: "M83".to_string(),
                album: "Hurry Up, We're Dreaming".to_string(),
                status: "Playing".to_string(),
                art_url: Some("file:///tmp/m83.jpg".to_string()),
            },
        ];

        let winner = select_preferred_player(&candidates, None).expect("winner");
        assert_eq!(winner.bus_name, "org.mpris.MediaPlayer2.spotify");

        // When no player is Playing, prefers Paused over Stopped
        let paused_only = &candidates[0..2];
        let winner2 = select_preferred_player(paused_only, None).expect("paused winner");
        assert_eq!(winner2.bus_name, "org.mpris.MediaPlayer2.firefox.instance_1_2");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn extracts_mpris_metadata_with_artist_array_or_string() {
        let mut map: HashMap<String, OwnedValue> = HashMap::new();
        map.insert(
            "xesam:title".to_string(),
            OwnedValue::from(zbus::zvariant::Str::from("Nuvole Bianche")),
        );
        map.insert(
            "xesam:artist".to_string(),
            OwnedValue::try_from(Value::from(vec!["Ludovico Einaudi", "Orquesta"])).unwrap(),
        );
        map.insert(
            "xesam:album".to_string(),
            OwnedValue::from(zbus::zvariant::Str::from("Una Mattina")),
        );
        map.insert(
            "mpris:artUrl".to_string(),
            OwnedValue::from(zbus::zvariant::Str::from("file:///tmp/album.jpg")),
        );

        let (title, artist, album, art) = extract_metadata_fields(&map);
        assert_eq!(title, "Nuvole Bianche");
        assert_eq!(artist, "Ludovico Einaudi, Orquesta");
        assert_eq!(album, "Una Mattina");
        assert_eq!(art.as_deref(), Some("file:///tmp/album.jpg"));
    }

    #[test]
    fn validates_remote_https_art_urls_strictly() {
        assert_eq!(
            validate_remote_art_url("https://i.scdn.co/image/ab67616d0000b273e8b066f70c206551210d902b"),
            Some("https://i.scdn.co/image/ab67616d0000b273e8b066f70c206551210d902b")
        );
        assert_eq!(
            validate_remote_art_url("  https://lh3.googleusercontent.com/cover.jpg?w=256  "),
            Some("https://lh3.googleusercontent.com/cover.jpg?w=256")
        );
        assert_eq!(validate_remote_art_url("http://i.scdn.co/image/abc"), None);
        assert_eq!(validate_remote_art_url("file:///tmp/cover.jpg"), None);
        assert_eq!(validate_remote_art_url("https://localhost/cover.jpg"), None);
        assert_eq!(validate_remote_art_url("https://127.0.0.1/cover.jpg"), None);
        assert_eq!(validate_remote_art_url("https://192.168.1.10/cover.jpg"), None);
        assert_eq!(validate_remote_art_url("https://10.0.0.1/cover.jpg"), None);
        assert_eq!(validate_remote_art_url("https://user@i.scdn.co/image/abc"), None);
        assert_eq!(validate_remote_art_url("https://i.scdn.co/image/with space.jpg"), None);
    }

    #[test]
    fn art_lru_cache_bounds_at_24_and_evicts_least_recently_used() {
        let mut cache = ArtLruCache::new(MAX_ART_CACHE_ENTRIES);
        assert_eq!(MAX_ART_CACHE_ENTRIES, 24);

        for i in 0..24 {
            cache.insert(format!("https://i.scdn.co/image/{i}"), Some(format!("data:{i}")));
        }
        assert_eq!(cache.len(), 24);

        // Touch key 0 so key 1 becomes the least recently used entry
        assert_eq!(
            cache.get("https://i.scdn.co/image/0"),
            Some(Some("data:0".to_string()))
        );

        // Inserting a 25th URL should evict key 1, keeping key 0 and key 24
        cache.insert(
            "https://i.scdn.co/image/24".to_string(),
            Some("data:24".to_string()),
        );
        assert_eq!(cache.len(), 24);
        assert_eq!(cache.get("https://i.scdn.co/image/1"), None);
        assert_eq!(
            cache.get("https://i.scdn.co/image/0"),
            Some(Some("data:0".to_string()))
        );
        assert_eq!(
            cache.get("https://i.scdn.co/image/24"),
            Some(Some("data:24".to_string()))
        );
    }
}
