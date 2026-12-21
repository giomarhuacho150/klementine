use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

const MAX_RUNNING_APPS: usize = 7;
const DESKTOP_INDEX_TTL: Duration = Duration::from_secs(60);
const ICON_RENDER_PX: i32 = 48;
const MAX_ICON_FILE_BYTES: u64 = 4 * 1024 * 1024;

const BLOCKED_PROCESS_NAMES: &[&str] = &[
    "klementine",
    "nitrocontrol",
    "nitro-control",
    "nitro_control",
    "systemd",
    "dbus-daemon",
    "dbus-broker",
    "dbus-broker-launch",
    "pipewire",
    "pipewire-pulse",
    "wireplumber",
    "pulseaudio",
    "kwin_wayland",
    "kwin_x11",
    "kwin_wayland_wrapper",
    "plasmashell",
    "plasma-desktop",
    "startplasma-wayland",
    "startplasma-x11",
    "kded5",
    "kded6",
    "krunner",
    "ksmserver",
    "kglobalacceld",
    "kscreenlocker_greet",
    "kscreenlocker",
    "ksplashqml",
    "kwalletd5",
    "kwalletd6",
    "kactivitymanagerd",
    "ksecretd",
    "baloo_file",
    "baloo_file_extractor",
    "baloorunner",
    "xdg-desktop-portal",
    "xdg-desktop-portal-kde",
    "xdg-desktop-portal-gtk",
    "xdg-desktop-portal-gnome",
    "xdg-desktop-portal-hyprland",
    "xdg-desktop-portal-wlr",
    "xdg-document-portal",
    "xdg-permission-store",
    "polkit-kde-authentication-agent-1",
    "polkit-gnome-authentication-agent-1",
    "gmenudbusmenuproxy",
    "xembedsniproxy",
    "xwaylandvideobridge",
    "xwayland",
    "at-spi-bus-launcher",
    "at-spi2-registryd",
    "dconf-service",
    "gvfsd",
    "gvfsd-fuse",
    "gvfs-udisks2-volume-monitor",
    "tracker-miner-fs-3",
    "ibus-daemon",
    "fcitx5",
    "ssh-agent",
    "gpg-agent",
    "gnome-keyring-daemon",
    "mpris-proxy",
    "obexd",
    "powerdevil",
    "org_kde_powerdevil",
    "kdeconnectd",
    "discover-notifier",
    "kalendarac",
    "akonadi_control",
    "akonadiserver",
    "mysqld",
    "bwrap",
    "flatpak-session-helper",
    "flatpak-portal",
    "rtkit-daemon",
    "upowerd",
    "udisksd",
    "bash",
    "zsh",
    "fish",
    "sh",
    "dash",
    "tmux",
    "screen",
    "sudo",
    "pkexec",
    "su",
    "env",
    "nohup",
    "sleep",
    "cat",
    "grep",
    "awk",
    "sed",
];

const BLOCKED_DESKTOP_IDS: &[&str] = &[
    "klementine",
    "nitrocontrol",
    "nitro-control",
    "nitro_control",
    "org.kde.plasmashell",
    "org.kde.krunner",
    "org.kde.kded5",
    "org.kde.kded6",
    "org.kde.kwin_wayland",
    "org.kde.kwin_x11",
    "org.kde.polkit-kde-authentication-agent-1",
    "org.kde.xwaylandvideobridge",
    "org.kde.kdeconnect.daemon",
    "org.kde.discover.notifier",
    "org.freedesktop.impl.portal.desktop.kde",
    "org.freedesktop.impl.portal.desktop.gtk",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunningAppItem {
    pub id: String,
    pub name: String,
    pub process_count: u32,
    pub ram_mb: f32,
    pub cpu_percent: f32,
    pub icon_data_url: Option<String>,
    pub pids: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DesktopAppEntry {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub fallback_icons: Vec<String>,
    pub exec_bin: Option<String>,
    pub try_exec_bin: Option<String>,
    pub flatpak_id: Option<String>,
    pub wm_class: Option<String>,
    pub steam_app_id: Option<String>,
    pub is_web_shortcut: bool,
    pub has_extra_exec_args: bool,
}

#[derive(Debug, Default, Clone)]
pub(crate) struct DesktopAppIndex {
    pub by_exec_bin: HashMap<String, DesktopAppEntry>,
    pub by_desktop_id: HashMap<String, DesktopAppEntry>,
    pub by_flatpak_id: HashMap<String, DesktopAppEntry>,
    pub by_wm_class: HashMap<String, DesktopAppEntry>,
    pub by_steam_app_id: HashMap<String, DesktopAppEntry>,
}

fn canonical_match_score(entry: &DesktopAppEntry, key: &str) -> i32 {
    let mut score = 0i32;
    let id_lower = entry.id.to_ascii_lowercase();
    let key_lower = key.to_ascii_lowercase();

    if entry.is_web_shortcut {
        score -= 220;
    }

    if id_lower == key_lower {
        score += 120;
    } else if id_lower.rsplit('.').next() == Some(key_lower.as_str()) {
        score += 90;
    } else if id_lower.starts_with(&key_lower) || key_lower.starts_with(&id_lower) {
        score += 35;
    }

    if entry.exec_bin.as_deref() == Some(key_lower.as_str()) {
        score += 40;
    }
    if entry.wm_class.as_deref() == Some(key_lower.as_str()) {
        score += 20;
    }
    if !entry.has_extra_exec_args {
        score += 25;
    }
    if entry.icon.is_some() {
        score += 5;
    }

    // Desempate sutil a favor de identificadores canónicos más cortos (ej. `firefox` vs `firefox-private`)
    score -= (id_lower.len().min(60) as i32) / 6;
    score
}

fn push_fallback_icon(target: &mut DesktopAppEntry, candidate: &str) {
    let trimmed = candidate.trim();
    if trimmed.is_empty() || target.icon.as_deref() == Some(trimmed) {
        return;
    }
    if !target.fallback_icons.iter().any(|existing| existing == trimmed) {
        target.fallback_icons.push(trimmed.to_string());
    }
}

fn merge_fallback_icons(target: &mut DesktopAppEntry, donor: &DesktopAppEntry) {
    if donor.is_web_shortcut {
        return;
    }
    if let Some(ref icon) = donor.icon {
        push_fallback_icon(target, icon);
    }
    for fb in &donor.fallback_icons {
        push_fallback_icon(target, fb);
    }
}

fn insert_ranked(
    map: &mut HashMap<String, DesktopAppEntry>,
    key: String,
    mut entry: DesktopAppEntry,
) {
    match map.get_mut(&key) {
        Some(existing) => {
            if canonical_match_score(&entry, &key) > canonical_match_score(existing, &key) {
                merge_fallback_icons(&mut entry, existing);
                *existing = entry;
            } else {
                merge_fallback_icons(existing, &entry);
            }
        }
        None => {
            map.insert(key, entry);
        }
    }
}

impl DesktopAppIndex {
    pub(crate) fn insert(&mut self, entry: DesktopAppEntry) {
        let id_lower = entry.id.to_ascii_lowercase();
        if is_blocked_desktop_id(&id_lower) {
            return;
        }
        insert_ranked(&mut self.by_desktop_id, id_lower.clone(), entry.clone());

        if let Some(last_seg) = id_lower.rsplit('.').next() {
            if !last_seg.is_empty() && !is_blocked_process_name(last_seg) && !entry.is_web_shortcut
            {
                insert_ranked(&mut self.by_desktop_id, last_seg.to_string(), entry.clone());
            }
        }

        // Los accesos directos web (`Exec=firefox --new-window https://...`, `--app=...`)
        // jamás deben reclamar el binario del navegador en `by_exec_bin`.
        if !entry.is_web_shortcut {
            if let Some(ref bin) = entry.exec_bin {
                if !is_blocked_process_name(bin) {
                    insert_ranked(&mut self.by_exec_bin, bin.clone(), entry.clone());
                }
            }
            if let Some(ref try_bin) = entry.try_exec_bin {
                if !is_blocked_process_name(try_bin) {
                    insert_ranked(&mut self.by_exec_bin, try_bin.clone(), entry.clone());
                }
            }
        }

        if let Some(ref fp) = entry.flatpak_id {
            insert_ranked(&mut self.by_flatpak_id, fp.clone(), entry.clone());
            if !entry.is_web_shortcut {
                if let Some(last_seg) = fp.rsplit('.').next() {
                    if !last_seg.is_empty() && !is_blocked_process_name(last_seg) {
                        insert_ranked(&mut self.by_exec_bin, last_seg.to_string(), entry.clone());
                    }
                }
            }
        }
        if let Some(ref wmc) = entry.wm_class {
            if !is_blocked_process_name(wmc) {
                let hijacks_browser_bin =
                    entry.is_web_shortcut && entry.exec_bin.as_deref() == Some(wmc.as_str());
                if !hijacks_browser_bin {
                    insert_ranked(&mut self.by_wm_class, wmc.clone(), entry.clone());
                }
            }
        }
        if let Some(ref steam_id) = entry.steam_app_id {
            self.by_steam_app_id
                .entry(steam_id.clone())
                .or_insert_with(|| entry.clone());
        }
    }

    pub(crate) fn lookup_by_token(&self, token: &str) -> Option<&DesktopAppEntry> {
        let lower = token.trim().to_ascii_lowercase();
        if lower.is_empty() || is_blocked_process_name(&lower) {
            return None;
        }
        if let Some(hit) = self
            .by_exec_bin
            .get(&lower)
            .or_else(|| self.by_flatpak_id.get(&lower))
            .or_else(|| self.by_wm_class.get(&lower))
            .or_else(|| self.by_desktop_id.get(&lower))
        {
            return Some(hit);
        }

        // Alias habituales en Linux (ej. firefox-bin -> firefox, chromium-browser -> chromium)
        for suffix in ["-bin", "-wayland", "-x11", "-browser", "-esr", ".bin"] {
            if let Some(stripped) = lower.strip_suffix(suffix) {
                if !stripped.is_empty() && !is_blocked_process_name(stripped) {
                    if let Some(hit) = self
                        .by_exec_bin
                        .get(stripped)
                        .or_else(|| self.by_wm_class.get(stripped))
                        .or_else(|| self.by_desktop_id.get(stripped))
                    {
                        return Some(hit);
                    }
                }
            }
        }
        None
    }
}

#[derive(Debug, Clone)]
pub(crate) struct RawProcessSample {
    pub pid: u32,
    pub ppid: u32,
    pub comm: String,
    pub exe_name: Option<String>,
    pub cmdline: Vec<String>,
    pub cgroup: Option<String>,
    pub rss_bytes: u64,
    pub cpu_ticks: u64,
}

struct RunningAppsTracker {
    index: DesktopAppIndex,
    index_loaded_at: Option<Instant>,
    icon_themes: Vec<String>,
    icon_roots: Vec<PathBuf>,
    icon_cache: HashMap<String, Option<String>>,
    prev_total_ticks: u64,
    prev_proc_ticks: HashMap<u32, u64>,
    page_size: u64,
}

impl RunningAppsTracker {
    fn new() -> Self {
        Self {
            index: DesktopAppIndex::default(),
            index_loaded_at: None,
            icon_themes: Vec::new(),
            icon_roots: Vec::new(),
            icon_cache: HashMap::new(),
            prev_total_ticks: 0,
            prev_proc_ticks: HashMap::new(),
            page_size: read_page_size(),
        }
    }

    fn ensure_index_fresh(&mut self) {
        let needs_refresh = self
            .index_loaded_at
            .map(|ts| ts.elapsed() >= DESKTOP_INDEX_TTL)
            .unwrap_or(true);
        if needs_refresh {
            self.index = build_desktop_app_index();
            self.icon_roots = collect_icon_search_roots();
            self.icon_themes = build_icon_theme_search_order_with_roots(
                read_active_kde_icon_theme(),
                &self.icon_roots,
            );
            self.icon_cache.clear();
            self.index_loaded_at = Some(Instant::now());
        }
    }

    fn resolve_icon_cached(&mut self, icon_key: Option<&str>) -> Option<String> {
        let raw_key = icon_key?.trim();
        if raw_key.is_empty() {
            return None;
        }
        if let Some(cached) = self.icon_cache.get(raw_key) {
            return cached.clone();
        }
        let resolved = find_icon_file(raw_key, &self.icon_themes, &self.icon_roots)
            .and_then(|p| render_icon_to_png_data_url(&p));
        self.icon_cache.insert(raw_key.to_string(), resolved.clone());
        resolved
    }

    fn resolve_icon_with_fallbacks_cached(
        &mut self,
        primary: Option<&str>,
        fallbacks: &[String],
    ) -> Option<String> {
        if let Some(found) = self.resolve_icon_cached(primary) {
            return Some(found);
        }
        for fb in fallbacks {
            if let Some(found) = self.resolve_icon_cached(Some(fb.as_str())) {
                return Some(found);
            }
        }
        None
    }
}

pub struct RunningAppsState {
    tracker: Arc<Mutex<RunningAppsTracker>>,
}

impl RunningAppsState {
    pub fn new() -> Self {
        Self {
            tracker: Arc::new(Mutex::new(RunningAppsTracker::new())),
        }
    }

    pub fn collect_lightweight_candidates(&self) -> Vec<crate::app_rules::RunningAppCandidate> {
        #[cfg(target_os = "linux")]
        {
            collect_running_apps_lightweight_blocking(&self.tracker)
        }
        #[cfg(not(target_os = "linux"))]
        {
            Vec::new()
        }
    }
}

fn contains_excluded_app_name(lower: &str) -> bool {
    lower.contains("klementine")
        || lower.contains("nitrocontrol")
        || lower.contains("nitro-control")
        || lower.contains("nitro_control")
}

fn is_blocked_process_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    BLOCKED_PROCESS_NAMES.contains(&lower.as_str())
        || contains_excluded_app_name(&lower)
        || lower.starts_with("xdg-desktop-portal")
        || lower.starts_with("plasma-")
        || lower.starts_with("kwin_")
        || lower.starts_with("akonadi_")
        || lower.starts_with("baloo_")
        || lower.starts_with("gvfs")
}

fn is_blocked_desktop_id(id_lower: &str) -> bool {
    BLOCKED_DESKTOP_IDS.contains(&id_lower)
        || contains_excluded_app_name(id_lower)
        || id_lower.starts_with("org.kde.plasma")
        || id_lower.starts_with("org.freedesktop.impl.portal")
}

fn clean_exec_token(raw: &str) -> String {
    raw.trim()
        .trim_matches('"')
        .trim_matches('\'')
        .to_string()
}

fn basename_lower(path_like: &str) -> Option<String> {
    let cleaned = clean_exec_token(path_like);
    if cleaned.is_empty() {
        return None;
    }
    let base = cleaned.rsplit('/').next().unwrap_or(&cleaned).trim();
    if base.is_empty() {
        None
    } else {
        Some(base.to_ascii_lowercase())
    }
}

fn split_exec_tokens(exec_line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escape = false;

    for ch in exec_line.chars() {
        if escape {
            current.push(ch);
            escape = false;
            continue;
        }
        if ch == '\\' && !in_single {
            escape = true;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if ch.is_whitespace() && !in_single && !in_double {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
            continue;
        }
        current.push(ch);
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

struct ExecMetadata {
    exec_bin: Option<String>,
    flatpak_id: Option<String>,
    steam_app_id: Option<String>,
    is_web_shortcut: bool,
    has_extra_exec_args: bool,
}

fn is_url_like_arg(tok: &str) -> bool {
    let lower = tok.trim().to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("www.")
        || lower.starts_with("--app=http")
        || lower.starts_with("--app=https")
        || lower.starts_with("--app=")
        || lower.starts_with("--app-id=")
        || lower.starts_with("--ssb")
        || lower == "-ssb"
        || lower == "--kiosk"
        || lower == "-kiosk"
}

fn is_field_placeholder(tok: &str) -> bool {
    tok.starts_with('%') || tok == "@@" || tok == "@@u"
}

fn analyze_trailing_args(args: &[String]) -> (bool, bool) {
    let mut is_web_shortcut = false;
    let mut has_extra_args = false;
    let mut saw_new_window_flag = false;

    for tok in args {
        let lower = tok.trim().to_ascii_lowercase();
        if lower.is_empty() || is_field_placeholder(&lower) {
            continue;
        }
        if is_url_like_arg(&lower) {
            is_web_shortcut = true;
        }
        if matches!(
            lower.as_str(),
            "--new-window" | "-new-window" | "--new-tab" | "-new-tab" | "-url" | "--url"
        ) {
            saw_new_window_flag = true;
        } else if saw_new_window_flag && lower.contains('.') && !lower.starts_with('-') {
            // Ej: `firefox --new-window tiktok.com`
            is_web_shortcut = true;
        }
        has_extra_args = true;
    }

    (is_web_shortcut, has_extra_args)
}

fn extract_exec_metadata(exec_line: &str) -> ExecMetadata {
    let tokens = split_exec_tokens(exec_line);
    let mut idx = 0;

    // Salta prefijos comunes como `env VAR=val`, `gamemoderun`, `mangohud`, `prime-run`
    while idx < tokens.len() {
        let tok = tokens[idx].as_str();
        let base = basename_lower(tok).unwrap_or_default();
        if base == "env"
            || base == "gamemoderun"
            || base == "mangohud"
            || base == "prime-run"
            || base == "optirun"
            || base == "primusrun"
            || tok.contains('=')
        {
            idx += 1;
            continue;
        }
        break;
    }

    if idx >= tokens.len() {
        return ExecMetadata {
            exec_bin: None,
            flatpak_id: None,
            steam_app_id: None,
            is_web_shortcut: false,
            has_extra_exec_args: false,
        };
    }

    let first_base = basename_lower(&tokens[idx]);
    let trailing = &tokens[idx + 1..];

    // Detecta `flatpak run [flags...] <app-id> [args...]`
    if first_base.as_deref() == Some("flatpak") {
        let mut flatpak_id = None;
        let mut j = idx + 1;
        while j < tokens.len() {
            let t = tokens[j].as_str();
            if t == "run" || t.starts_with('-') || t.starts_with('%') {
                j += 1;
                continue;
            }
            if t.contains('.') {
                flatpak_id = Some(t.to_ascii_lowercase());
                j += 1;
            }
            break;
        }
        let (is_web_shortcut, has_extra_exec_args) = if j < tokens.len() {
            analyze_trailing_args(&tokens[j..])
        } else {
            (false, false)
        };
        return ExecMetadata {
            exec_bin: None,
            flatpak_id,
            steam_app_id: None,
            is_web_shortcut,
            has_extra_exec_args,
        };
    }

    // Detecta accesos directos de juegos de Steam (`steam steam://rungameid/570`)
    if first_base.as_deref() == Some("steam") || first_base.as_deref() == Some("steam-runtime") {
        for tok in trailing {
            if let Some(app_id) = tok
                .strip_prefix("steam://rungameid/")
                .or_else(|| tok.strip_prefix("steam://run/"))
            {
                let clean_id: String = app_id.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !clean_id.is_empty() {
                    return ExecMetadata {
                        exec_bin: None,
                        flatpak_id: None,
                        steam_app_id: Some(clean_id),
                        is_web_shortcut: false,
                        has_extra_exec_args: false,
                    };
                }
            }
        }
    }

    // Detecta `sh -c "..."`
    if matches!(first_base.as_deref(), Some("sh" | "bash" | "zsh")) {
        if let Some(cmd_idx) = trailing.iter().position(|t| t == "-c") {
            if let Some(inner) = trailing.get(cmd_idx + 1) {
                return extract_exec_metadata(inner);
            }
        }
    }

    let (is_web_shortcut, has_extra_exec_args) = analyze_trailing_args(trailing);

    ExecMetadata {
        exec_bin: first_base,
        flatpak_id: None,
        steam_app_id: None,
        is_web_shortcut,
        has_extra_exec_args,
    }
}

pub(crate) fn parse_desktop_file_content(
    desktop_id: &str,
    content: &str,
) -> Option<DesktopAppEntry> {
    let mut in_desktop_entry = false;
    let mut entry_type: Option<String> = None;
    let mut name: Option<String> = None;
    let mut name_es: Option<String> = None;
    let mut icon: Option<String> = None;
    let mut exec_line: Option<String> = None;
    let mut try_exec: Option<String> = None;
    let mut wm_class: Option<String> = None;
    let mut category_web_app = false;
    let mut no_display = false;
    let mut hidden = false;
    let mut terminal = false;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_desktop_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_desktop_entry {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim();

        match key {
            "Type" => entry_type = Some(val.to_string()),
            "Name" => {
                if !val.is_empty() {
                    name = Some(val.to_string());
                }
            }
            "Name[es]" | "Name[es_ES]" => {
                if !val.is_empty() {
                    name_es = Some(val.to_string());
                }
            }
            "Icon" => {
                if !val.is_empty() {
                    icon = Some(val.to_string());
                }
            }
            "Exec" => {
                if !val.is_empty() {
                    exec_line = Some(val.to_string());
                }
            }
            "TryExec" => {
                if !val.is_empty() {
                    try_exec = basename_lower(val);
                }
            }
            "StartupWMClass" => {
                if !val.is_empty() {
                    wm_class = Some(val.to_ascii_lowercase());
                }
            }
            "NoDisplay" => no_display = val.eq_ignore_ascii_case("true"),
            "Hidden" => hidden = val.eq_ignore_ascii_case("true"),
            "Terminal" => terminal = val.eq_ignore_ascii_case("true"),
            "Categories" => {
                if val.contains("Screensaver") {
                    no_display = true;
                }
                if val.contains("WebApp") || val.contains("X-WebApp") {
                    category_web_app = true;
                }
            }
            _ => {}
        }
    }

    if entry_type.as_deref() != Some("Application") || no_display || hidden || terminal {
        return None;
    }

    let display_name = name_es.or(name)?;
    let display_lower = display_name.to_ascii_lowercase();
    if contains_excluded_app_name(&display_lower) {
        return None;
    }

    let id = desktop_id.trim().to_string();
    if id.is_empty() || is_blocked_desktop_id(&id.to_ascii_lowercase()) {
        return None;
    }

    let meta = exec_line
        .as_deref()
        .map(extract_exec_metadata)
        .unwrap_or(ExecMetadata {
            exec_bin: None,
            flatpak_id: None,
            steam_app_id: None,
            is_web_shortcut: false,
            has_extra_exec_args: false,
        });

    if meta.exec_bin.is_none()
        && try_exec.is_none()
        && meta.flatpak_id.is_none()
        && meta.steam_app_id.is_none()
    {
        return None;
    }

    let wm_is_webapp = wm_class.as_deref().is_some_and(|w| {
        w.starts_with("crx_") || w.starts_with("webapp-") || w.starts_with("ffpwa-")
    });
    let is_web_shortcut = meta.is_web_shortcut || category_web_app || wm_is_webapp;

    Some(DesktopAppEntry {
        id,
        name: display_name,
        icon,
        fallback_icons: Vec::new(),
        exec_bin: meta.exec_bin,
        try_exec_bin: try_exec,
        flatpak_id: meta.flatpak_id,
        wm_class,
        steam_app_id: meta.steam_app_id,
        is_web_shortcut,
        has_extra_exec_args: meta.has_extra_exec_args,
    })
}

fn collect_desktop_application_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();

    let mut push_unique = |p: PathBuf| {
        if seen.insert(p.clone()) {
            dirs.push(p);
        }
    };

    if let Ok(home) = std::env::var("HOME") {
        let home_path = PathBuf::from(home);
        push_unique(home_path.join(".local/share/applications"));
        push_unique(home_path.join(".local/share/flatpak/exports/share/applications"));
    }

    if let Ok(xdg_data_dirs) = std::env::var("XDG_DATA_DIRS") {
        for raw in xdg_data_dirs.split(':') {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                push_unique(PathBuf::from(trimmed).join("applications"));
            }
        }
    }

    push_unique(PathBuf::from("/usr/local/share/applications"));
    push_unique(PathBuf::from("/usr/share/applications"));
    push_unique(PathBuf::from("/var/lib/flatpak/exports/share/applications"));

    dirs
}

fn scan_desktop_dir_into(dir: &Path, index: &mut DesktopAppIndex) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("desktop") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        if let Some(parsed) = parse_desktop_file_content(stem, &content) {
            index.insert(parsed);
        }
    }
}

fn build_desktop_app_index() -> DesktopAppIndex {
    let mut index = DesktopAppIndex::default();
    for dir in collect_desktop_application_dirs() {
        if dir.is_dir() {
            scan_desktop_dir_into(&dir, &mut index);
        }
    }
    index
}

pub(crate) fn parse_kde_icon_theme(kdeglobals_content: &str) -> Option<String> {
    let mut in_icons = false;
    for raw_line in kdeglobals_content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_icons = line == "[Icons]";
            continue;
        }
        if !in_icons {
            continue;
        }
        if let Some((key, val)) = line.split_once('=') {
            if key.trim() == "Theme" {
                let theme = val.trim();
                if !theme.is_empty() {
                    return Some(theme.to_string());
                }
            }
        }
    }
    None
}

fn read_active_kde_icon_theme() -> Option<String> {
    let config_dir = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(|h| PathBuf::from(h).join(".config"))
        })?;
    let raw = fs::read_to_string(config_dir.join("kdeglobals")).ok()?;
    parse_kde_icon_theme(&raw)
}

fn parse_icon_theme_inherits(index_theme_content: &str) -> Vec<String> {
    let mut in_icon_theme = false;
    for raw_line in index_theme_content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_icon_theme = line == "[Icon Theme]";
            continue;
        }
        if !in_icon_theme {
            continue;
        }
        if let Some((key, val)) = line.split_once('=') {
            if key.trim() == "Inherits" {
                return val
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect();
            }
        }
    }
    Vec::new()
}

fn read_theme_inherits(theme: &str, icon_roots: &[PathBuf]) -> Vec<String> {
    for root in icon_roots {
        let index_path = root.join(theme).join("index.theme");
        if let Ok(content) = fs::read_to_string(&index_path) {
            let inherits = parse_icon_theme_inherits(&content);
            if !inherits.is_empty() {
                return inherits;
            }
        }
    }
    Vec::new()
}

fn discover_user_icon_themes(icon_roots: &[PathBuf]) -> Vec<String> {
    let home_dir = std::env::var("HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    let mut discovered = Vec::new();
    for root in icon_roots {
        let is_user_root = home_dir
            .as_ref()
            .is_some_and(|h| root.starts_with(h));
        if !is_user_root {
            continue;
        }
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.') || name.eq_ignore_ascii_case("default") {
                continue;
            }
            discovered.push(name.to_string());
        }
    }
    discovered.sort_unstable();
    discovered.dedup();
    discovered
}

#[cfg(test)]
fn build_icon_theme_search_order(active_theme: Option<String>) -> Vec<String> {
    build_icon_theme_search_order_with_roots(active_theme, &[])
}

fn build_icon_theme_search_order_with_roots(
    active_theme: Option<String>,
    icon_roots: &[PathBuf],
) -> Vec<String> {
    let mut themes = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |name: &str| {
        let trimmed = name.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_ascii_lowercase()) {
            themes.push(trimmed.to_string());
        }
    };

    if let Some(ref active) = active_theme {
        push_unique(active);
        for parent in read_theme_inherits(active, icon_roots) {
            push_unique(&parent);
        }
    }
    for user_theme in discover_user_icon_themes(icon_roots) {
        push_unique(&user_theme);
    }
    for fallback in ["breeze-dark", "breeze", "Papirus-Dark", "Papirus", "hicolor"] {
        push_unique(fallback);
    }
    themes
}

fn collect_icon_search_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();

    let mut push_if_dir = |p: PathBuf| {
        if p.is_dir() && seen.insert(p.clone()) {
            roots.push(p);
        }
    };

    if let Ok(home) = std::env::var("HOME") {
        let home_path = PathBuf::from(home);
        push_if_dir(home_path.join(".local/share/icons"));
        push_if_dir(home_path.join(".icons"));
        push_if_dir(home_path.join(".local/share/flatpak/exports/share/icons"));
    }

    if let Ok(xdg_data_dirs) = std::env::var("XDG_DATA_DIRS") {
        for raw in xdg_data_dirs.split(':') {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                push_if_dir(PathBuf::from(trimmed).join("icons"));
            }
        }
    }

    push_if_dir(PathBuf::from("/var/lib/flatpak/exports/share/icons"));
    push_if_dir(PathBuf::from("/usr/local/share/icons"));
    push_if_dir(PathBuf::from("/usr/share/icons"));

    roots
}

fn decode_percent_encoded_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn normalize_icon_reference(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim();
    if let Some(rest) = trimmed
        .strip_prefix("file://localhost")
        .or_else(|| trimmed.strip_prefix("file://"))
    {
        return decode_percent_encoded_path(rest);
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            let home_trimmed = home.trim_end_matches('/');
            if !home_trimmed.is_empty() {
                return format!("{home_trimmed}/{rest}");
            }
        }
    }
    trimmed.to_string()
}

fn strip_known_icon_extension(name: &str) -> &str {
    let lower = name.to_ascii_lowercase();
    for ext in [".png", ".svg", ".webp", ".jpeg", ".jpg", ".xpm"] {
        if lower.ends_with(ext) {
            return &name[..name.len() - ext.len()];
        }
    }
    name
}

fn probe_icon_with_extensions(base_dir: &Path, stem: &str) -> Option<PathBuf> {
    let direct = base_dir.join(stem);
    if direct.is_file() {
        return Some(direct);
    }
    for ext in ["png", "svg", "webp", "jpg", "jpeg", "xpm"] {
        let candidate = base_dir.join(format!("{stem}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn find_icon_file(
    icon_name: &str,
    themes: &[String],
    icon_roots: &[PathBuf],
) -> Option<PathBuf> {
    let normalized = normalize_icon_reference(icon_name);
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 1. Ruta absoluta directa (ej. `/opt/app/icon.png`, `/home/user/icon.webp`)
    if trimmed.starts_with('/') {
        let direct = PathBuf::from(trimmed);
        if direct.is_file() {
            return Some(direct);
        }
        if let (Some(parent), Some(stem)) =
            (direct.parent(), direct.file_name().and_then(|s| s.to_str()))
        {
            if let Some(found) = probe_icon_with_extensions(parent, stem) {
                return Some(found);
            }
        }
        return None;
    }

    // Evita path traversal en nombres relativos
    if trimmed.contains('/') || trimmed.contains("..") {
        return None;
    }

    // Recorta extensión si algún .desktop escribió `firefox.png` en lugar de `firefox`
    let stem = strip_known_icon_extension(trimmed);

    const SIZE_FIRST_DIRS: &[&str] = &[
        "48x48", "64x64", "128x128", "scalable", "96x96", "256x256", "32x32", "512x512", "24x24",
    ];
    const BREEZE_SIZES: &[&str] = &[
        "48", "64", "scalable", "128", "96", "256", "32", "24", "22", "16",
    ];
    const CONTEXTS: &[&str] = &["apps", "categories", "devices", "places", "preferences", "status"];

    // 2. Temas de iconos ordenados por prioridad (KDE activo -> heredados -> usuario -> breeze -> Papirus -> hicolor)
    for theme in themes {
        for root in icon_roots {
            let theme_dir = root.join(theme);
            if !theme_dir.is_dir() {
                continue;
            }

            // Prioriza contexto `apps` en ambos layouts (size-first y Breeze/custom context-first)
            for size in SIZE_FIRST_DIRS {
                let candidate_dir = theme_dir.join(size).join("apps");
                if candidate_dir.is_dir() {
                    if let Some(found) = probe_icon_with_extensions(&candidate_dir, stem) {
                        return Some(found);
                    }
                }
            }
            let apps_ctx_dir = theme_dir.join("apps");
            if apps_ctx_dir.is_dir() {
                for size in BREEZE_SIZES {
                    let candidate_dir = apps_ctx_dir.join(size);
                    if candidate_dir.is_dir() {
                        if let Some(found) = probe_icon_with_extensions(&candidate_dir, stem) {
                            return Some(found);
                        }
                    }
                }
                if let Some(found) = probe_icon_with_extensions(&apps_ctx_dir, stem) {
                    return Some(found);
                }
            }

            // Otros contextos secundarios solo si no apareció en `apps`
            for ctx in &CONTEXTS[1..] {
                for size in ["48x48", "64x64", "scalable", "32x32"] {
                    let candidate_dir = theme_dir.join(size).join(ctx);
                    if candidate_dir.is_dir() {
                        if let Some(found) = probe_icon_with_extensions(&candidate_dir, stem) {
                            return Some(found);
                        }
                    }
                }
                let ctx_dir = theme_dir.join(ctx);
                if ctx_dir.is_dir() {
                    for size in ["48", "64", "scalable", "32"] {
                        let candidate_dir = ctx_dir.join(size);
                        if candidate_dir.is_dir() {
                            if let Some(found) = probe_icon_with_extensions(&candidate_dir, stem) {
                                return Some(found);
                            }
                        }
                    }
                    if let Some(found) = probe_icon_with_extensions(&ctx_dir, stem) {
                        return Some(found);
                    }
                }
            }
        }
    }

    // 3. Fallback en pixmaps y raíz de directorios de iconos
    let mut extra_dirs = vec![PathBuf::from("/usr/share/pixmaps")];
    if let Ok(home) = std::env::var("HOME") {
        extra_dirs.push(PathBuf::from(home).join(".local/share/pixmaps"));
    }
    for root in icon_roots {
        extra_dirs.push(root.clone());
    }
    for dir in extra_dirs {
        if dir.is_dir() {
            if let Some(found) = probe_icon_with_extensions(&dir, stem) {
                return Some(found);
            }
        }
    }

    None
}

#[cfg(test)]
pub(crate) fn find_icon_file_with_fallbacks(
    primary: Option<&str>,
    fallbacks: &[String],
    themes: &[String],
    icon_roots: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(icon) = primary {
        if let Some(found) = find_icon_file(icon, themes, icon_roots) {
            return Some(found);
        }
    }
    for fb in fallbacks {
        if let Some(found) = find_icon_file(fb, themes, icon_roots) {
            return Some(found);
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn render_icon_to_png_data_url(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_ICON_FILE_BYTES {
        return None;
    }
    if let Ok(pixbuf) = gtk::gdk_pixbuf::Pixbuf::from_file_at_scale(
        path,
        ICON_RENDER_PX,
        ICON_RENDER_PX,
        true,
    ) {
        if let Ok(bytes) = pixbuf.save_to_bufferv("png", &[]) {
            if !bytes.is_empty() {
                return Some(format!(
                    "data:image/png;base64,{}",
                    crate::wallpapers::encode_base64(&bytes)
                ));
            }
        }
    }

    // Fallback directo para formatos nativos de WebKitGTK (ej. .webp/.jpg/.svg sin loader gdk-pixbuf)
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    let mime = match ext.as_str() {
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        _ => return None,
    };
    let raw = fs::read(path).ok()?;
    if raw.is_empty() {
        return None;
    }
    Some(format!(
        "data:{mime};base64,{}",
        crate::wallpapers::encode_base64(&raw)
    ))
}

#[cfg(not(target_os = "linux"))]
fn render_icon_to_png_data_url(_path: &Path) -> Option<String> {
    None
}

fn extract_cgroup_app_candidate(cgroup_raw: &str) -> Option<String> {
    for segment in cgroup_raw.trim().split('/') {
        let Some(rest) = segment.strip_prefix("app-") else {
            continue;
        };
        let cleaned = rest
            .strip_suffix(".scope")
            .or_else(|| rest.strip_suffix(".service"))
            .unwrap_or(rest);
        let without_instance = cleaned.split('@').next().unwrap_or(cleaned);

        if let Some(fp_rest) = without_instance.strip_prefix("flatpak-") {
            if let Some((app_id, _tail)) = fp_rest.rsplit_once('-') {
                if !app_id.is_empty() {
                    return Some(unescape_systemd_unit(app_id));
                }
            }
            return Some(unescape_systemd_unit(fp_rest));
        }

        let candidate = if let Some((prefix, tail)) = without_instance.rsplit_once('-') {
            if tail.chars().all(|c| c.is_ascii_hexdigit()) && !prefix.is_empty() {
                prefix
            } else {
                without_instance
            }
        } else {
            without_instance
        };

        let unescaped = unescape_systemd_unit(candidate);
        if !unescaped.is_empty() {
            return Some(unescaped);
        }
    }
    None
}

fn unescape_systemd_unit(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() && bytes[i + 1] == b'x' {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 2..i + 4]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 4;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn extract_steam_appid_from_cmdline(cmdline: &[String]) -> Option<String> {
    for arg in cmdline {
        if let Some(rest) = arg.strip_prefix("AppId=") {
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() {
                return Some(digits);
            }
        }
    }
    None
}

fn is_excluded_root_process(proc: &RawProcessSample, self_pid: u32) -> bool {
    if proc.pid == self_pid {
        return true;
    }
    let comm_l = proc.comm.to_ascii_lowercase();
    if contains_excluded_app_name(&comm_l) {
        return true;
    }
    if let Some(ref exe) = proc.exe_name {
        if contains_excluded_app_name(&exe.to_ascii_lowercase()) {
            return true;
        }
    }
    if let Some(arg0) = proc.cmdline.first() {
        if contains_excluded_app_name(&arg0.to_ascii_lowercase()) {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone)]
struct MatchedDesktopInfo {
    id: String,
    name: String,
    icon: Option<String>,
    fallback_icons: Vec<String>,
}

impl MatchedDesktopInfo {
    fn from_entry(entry: &DesktopAppEntry) -> Self {
        Self {
            id: entry.id.clone(),
            name: entry.name.clone(),
            icon: entry.icon.clone(),
            fallback_icons: entry.fallback_icons.clone(),
        }
    }
}

fn direct_match_app(
    proc: &RawProcessSample,
    index: &DesktopAppIndex,
) -> Option<MatchedDesktopInfo> {
    // 1. Juegos de Steam (ej. `reaper SteamLaunch AppId=570 -- ...`)
    if let Some(steam_id) = extract_steam_appid_from_cmdline(&proc.cmdline) {
        if let Some(entry) = index.by_steam_app_id.get(&steam_id) {
            return Some(MatchedDesktopInfo::from_entry(entry));
        }
    }

    // 2. Binario real (/proc/<pid>/exe)
    if let Some(ref exe) = proc.exe_name {
        if let Some(entry) = index.lookup_by_token(exe) {
            return Some(MatchedDesktopInfo::from_entry(entry));
        }
    }

    // 3. Primer argumento de cmdline (útil para wrappers/Electron/Flatpak)
    if let Some(arg0) = proc.cmdline.first() {
        if let Some(base) = basename_lower(arg0) {
            if let Some(entry) = index.lookup_by_token(&base) {
                return Some(MatchedDesktopInfo::from_entry(entry));
            }
        }
    }

    // 4. Nombre corto del kernel (/proc/<pid>/stat comm)
    if let Some(entry) = index.lookup_by_token(&proc.comm) {
        return Some(MatchedDesktopInfo::from_entry(entry));
    }

    // 5. Scope systemd/KDE Plasma (`app-<desktop_id>-*.scope`)
    if let Some(ref cg) = proc.cgroup {
        if let Some(app_cand) = extract_cgroup_app_candidate(cg) {
            if let Some(entry) = index.lookup_by_token(&app_cand) {
                return Some(MatchedDesktopInfo::from_entry(entry));
            }
        }
    }

    None
}

#[derive(Debug, Clone)]
pub(crate) struct AggregatedAppRaw {
    pub id: String,
    pub name: String,
    pub icon_key: Option<String>,
    pub fallback_icon_keys: Vec<String>,
    pub process_count: u32,
    pub ram_mb: f32,
    pub cpu_percent: f32,
    pub pids: Vec<u32>,
}

fn aggregate_running_apps_with_icons(
    processes: &[RawProcessSample],
    index: &DesktopAppIndex,
    prev_proc_ticks: &HashMap<u32, u64>,
    delta_total_ticks: u64,
    self_pid: u32,
    limit: usize,
) -> Vec<AggregatedAppRaw> {
    let mut by_pid: HashMap<u32, &RawProcessSample> = HashMap::with_capacity(processes.len());
    for p in processes {
        by_pid.insert(p.pid, p);
    }

    let mut excluded_pids: HashSet<u32> = HashSet::new();
    let mut direct_matches: HashMap<u32, MatchedDesktopInfo> = HashMap::new();

    for p in processes {
        if is_excluded_root_process(p, self_pid) {
            excluded_pids.insert(p.pid);
            continue;
        }
        if let Some(matched) = direct_match_app(p, index) {
            direct_matches.insert(p.pid, matched);
        }
    }

    struct AppAccum {
        name: String,
        icon_key: Option<String>,
        fallback_icon_keys: Vec<String>,
        process_count: u32,
        rss_bytes: u64,
        cpu_percent: f64,
        pids: Vec<u32>,
    }

    let mut grouped: HashMap<String, AppAccum> = HashMap::new();
    let mut visited: Vec<u32> = Vec::with_capacity(16);

    for p in processes {
        if excluded_pids.contains(&p.pid) {
            continue;
        }

        // Comprueba si algún ancestro es Klementine o NitroControl (excluye sus WebKitWebProcess)
        let mut cursor = p.ppid;
        let mut hops = 0usize;
        let mut belongs_to_excluded = false;
        let mut ancestor_match: Option<&MatchedDesktopInfo> = None;
        visited.clear();
        visited.push(p.pid);

        while cursor > 1 && hops < 16 && !visited.contains(&cursor) {
            visited.push(cursor);
            if excluded_pids.contains(&cursor) {
                belongs_to_excluded = true;
                break;
            }
            if ancestor_match.is_none() {
                if let Some(m) = direct_matches.get(&cursor) {
                    ancestor_match = Some(m);
                }
            }
            if let Some(parent) = by_pid.get(&cursor) {
                cursor = parent.ppid;
            } else {
                break;
            }
            hops += 1;
        }

        if belongs_to_excluded {
            continue;
        }

        let resolved = direct_matches.get(&p.pid).or(ancestor_match);
        let Some(matched) = resolved else {
            continue;
        };

        let cpu_pct = if delta_total_ticks > 0 {
            if let Some(&prev) = prev_proc_ticks.get(&p.pid) {
                let delta_p = p.cpu_ticks.saturating_sub(prev);
                ((delta_p as f64 / delta_total_ticks as f64) * 100.0).clamp(0.0, 100.0)
            } else {
                0.0
            }
        } else {
            0.0
        };

        let entry = grouped.entry(matched.id.clone()).or_insert_with(|| AppAccum {
            name: matched.name.clone(),
            icon_key: matched.icon.clone(),
            fallback_icon_keys: matched.fallback_icons.clone(),
            process_count: 0,
            rss_bytes: 0,
            cpu_percent: 0.0,
            pids: Vec::new(),
        });
        entry.process_count += 1;
        entry.rss_bytes = entry.rss_bytes.saturating_add(p.rss_bytes);
        entry.cpu_percent += cpu_pct;
        entry.pids.push(p.pid);
    }

    let mut result: Vec<AggregatedAppRaw> = grouped
        .into_iter()
        .filter(|(_, acc)| acc.rss_bytes > 0)
        .map(|(id, mut acc)| {
            let ram_mb = ((acc.rss_bytes as f64 / 1_048_576.0) * 10.0).round() / 10.0;
            let cpu_percent = (acc.cpu_percent.clamp(0.0, 100.0) * 10.0).round() / 10.0;
            acc.pids.sort_unstable();
            acc.pids.dedup();
            AggregatedAppRaw {
                id,
                name: acc.name,
                icon_key: acc.icon_key,
                fallback_icon_keys: acc.fallback_icon_keys,
                process_count: acc.process_count,
                ram_mb: ram_mb as f32,
                cpu_percent: cpu_percent as f32,
                pids: acc.pids,
            }
        })
        .collect();

    result.sort_by(|a, b| {
        b.ram_mb
            .total_cmp(&a.ram_mb)
            .then_with(|| b.cpu_percent.total_cmp(&a.cpu_percent))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    result.truncate(limit);
    result
}

#[cfg(test)]
pub(crate) fn aggregate_running_apps(
    processes: &[RawProcessSample],
    index: &DesktopAppIndex,
    prev_proc_ticks: &HashMap<u32, u64>,
    delta_total_ticks: u64,
    self_pid: u32,
    limit: usize,
) -> Vec<RunningAppItem> {
    aggregate_running_apps_with_icons(
        processes,
        index,
        prev_proc_ticks,
        delta_total_ticks,
        self_pid,
        limit,
    )
    .into_iter()
    .map(|item| RunningAppItem {
        id: item.id,
        name: item.name,
        process_count: item.process_count,
        ram_mb: item.ram_mb,
        cpu_percent: item.cpu_percent,
        icon_data_url: None,
        pids: item.pids,
    })
    .collect()
}

fn read_page_size() -> u64 {
    4096
}

fn read_current_uid() -> Option<u32> {
    #[cfg(unix)]
    {
        if let Ok(meta) = fs::metadata("/proc/self") {
            return Some(meta.uid());
        }
    }
    let status = fs::read_to_string("/proc/self/status").ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("Uid:") {
            return rest.split_whitespace().next()?.parse::<u32>().ok();
        }
    }
    None
}

fn parse_proc_stat_total_ticks(stat_raw: &str) -> Option<u64> {
    let first = stat_raw.lines().next()?;
    let mut parts = first.split_whitespace();
    if parts.next()? != "cpu" {
        return None;
    }
    let mut sum = 0u64;
    for val in parts {
        if let Ok(n) = val.parse::<u64>() {
            sum = sum.saturating_add(n);
        }
    }
    Some(sum)
}

fn parse_pid_stat(raw: &str) -> Option<(String, u32, u64, u64)> {
    let open = raw.find('(')?;
    let close = raw.rfind(')')?;
    if close <= open || close + 2 >= raw.len() {
        return None;
    }
    let comm = raw[open + 1..close].to_string();
    let mut fields = raw[close + 2..].split_whitespace();
    // 0: state, 1: ppid, 11: utime, 12: stime, 21: rss (pages)
    let _state = fields.next()?;
    let ppid = fields.next()?.parse::<u32>().ok()?;
    let utime = fields.nth(9)?.parse::<u64>().ok()?;
    let stime = fields.next()?.parse::<u64>().ok()?;
    let rss_pages = fields.nth(8)?.parse::<i64>().ok()?.max(0) as u64;
    Some((comm, ppid, utime.saturating_add(stime), rss_pages))
}

fn scan_user_processes(target_uid: u32, page_size: u64) -> Vec<RawProcessSample> {
    let Ok(entries) = fs::read_dir("/proc") else {
        return Vec::new();
    };

    let mut samples = Vec::with_capacity(128);

    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid_str) = name.to_str() else {
            continue;
        };
        if pid_str.is_empty() || !pid_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };

        // Descarte temprano por UID con una sola llamada `stat()` antes de abrir ningún archivo
        #[cfg(unix)]
        {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.uid() != target_uid {
                continue;
            }
        }

        let proc_dir = entry.path();

        let Ok(stat_raw) = fs::read_to_string(proc_dir.join("stat")) else {
            continue;
        };
        let Some((comm, ppid, cpu_ticks, rss_pages)) = parse_pid_stat(&stat_raw) else {
            continue;
        };
        let rss_bytes = rss_pages.saturating_mul(page_size);

        let exe_name = fs::read_link(proc_dir.join("exe"))
            .ok()
            .and_then(|p| p.file_name().map(|s| s.to_string_lossy().into_owned()))
            .map(|s| s.trim_end_matches(" (deleted)").to_string());

        let (cmdline, cgroup) = if rss_bytes > 0 {
            let cmd = fs::read(proc_dir.join("cmdline"))
                .ok()
                .map(|bytes| {
                    bytes
                        .split(|&b| b == 0)
                        .filter(|seg| !seg.is_empty())
                        .take(8)
                        .map(|seg| String::from_utf8_lossy(seg).into_owned())
                        .collect::<Vec<String>>()
                })
                .unwrap_or_default();
            let cg = fs::read_to_string(proc_dir.join("cgroup")).ok();
            (cmd, cg)
        } else {
            (Vec::new(), None)
        };

        samples.push(RawProcessSample {
            pid,
            ppid,
            comm,
            exe_name,
            cmdline,
            cgroup,
            rss_bytes,
            cpu_ticks,
        });
    }

    samples
}

fn collect_running_apps_blocking(state: &Arc<Mutex<RunningAppsTracker>>) -> Vec<RunningAppItem> {
    let Some(uid) = read_current_uid() else {
        return Vec::new();
    };
    let self_pid = std::process::id();

    let cur_total_ticks = fs::read_to_string("/proc/stat")
        .ok()
        .and_then(|raw| parse_proc_stat_total_ticks(&raw))
        .unwrap_or(0);

    let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
    guard.ensure_index_fresh();
    let page_size = guard.page_size;

    let samples = scan_user_processes(uid, page_size);
    let delta_total = cur_total_ticks.saturating_sub(guard.prev_total_ticks);

    let raw_apps = aggregate_running_apps_with_icons(
        &samples,
        &guard.index,
        &guard.prev_proc_ticks,
        delta_total,
        self_pid,
        MAX_RUNNING_APPS,
    );

    guard.prev_proc_ticks.clear();
    guard.prev_proc_ticks.reserve(samples.len());
    for s in &samples {
        guard.prev_proc_ticks.insert(s.pid, s.cpu_ticks);
    }
    guard.prev_total_ticks = cur_total_ticks;

    raw_apps
        .into_iter()
        .map(|app| {
            let icon_data_url = guard.resolve_icon_with_fallbacks_cached(
                app.icon_key.as_deref(),
                &app.fallback_icon_keys,
            );
            RunningAppItem {
                id: app.id,
                name: app.name,
                process_count: app.process_count,
                ram_mb: app.ram_mb,
                cpu_percent: app.cpu_percent,
                icon_data_url,
                pids: app.pids,
            }
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn collect_running_apps_lightweight_blocking(
    state: &Arc<Mutex<RunningAppsTracker>>,
) -> Vec<crate::app_rules::RunningAppCandidate> {
    let Some(uid) = read_current_uid() else {
        return Vec::new();
    };
    let self_pid = std::process::id();
    let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
    guard.ensure_index_fresh();
    let page_size = guard.page_size;
    let samples = scan_user_processes(uid, page_size);
    let raw_apps = aggregate_running_apps_with_icons(
        &samples,
        &guard.index,
        &guard.prev_proc_ticks,
        0,
        self_pid,
        32,
    );
    raw_apps
        .into_iter()
        .map(|a| crate::app_rules::RunningAppCandidate {
            id: a.id,
            name: a.name,
        })
        .collect()
}

const CRITICAL_CLOSE_BLOCKLIST: &[&str] = &[
    "init",
    "systemd",
    "klementine",
    "nitrocontrol",
    "nitro-control",
    "nitro_control",
    "kwin",
    "kwin_wayland",
    "kwin_x11",
    "kwin_wayland_wrapper",
    "plasmashell",
    "plasma-desktop",
    "startplasma-wayland",
    "startplasma-x11",
    "kded5",
    "kded6",
    "ksmserver",
    "kscreenlocker",
    "kscreenlocker_greet",
    "dbus",
    "dbus-daemon",
    "dbus-broker",
    "dbus-broker-launch",
    "pipewire",
    "pipewire-pulse",
    "wireplumber",
    "pulseaudio",
    "xdg-desktop-portal",
    "xdg-desktop-portal-kde",
    "xdg-desktop-portal-gtk",
    "xdg-desktop-portal-gnome",
    "xdg-desktop-portal-hyprland",
    "xdg-desktop-portal-wlr",
    "xdg-document-portal",
    "xdg-permission-store",
    "xwayland",
    "gnome-shell",
    "hyprland",
    "sway",
    "sddm",
    "gdm",
    "lightdm",
];

fn is_critical_process_token(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    CRITICAL_CLOSE_BLOCKLIST.contains(&lower.as_str())
        || contains_excluded_app_name(&lower)
        || lower.starts_with("kwin")
        || lower.starts_with("plasma")
        || lower.starts_with("systemd")
        || lower.starts_with("dbus")
        || lower.starts_with("pipewire")
        || lower.starts_with("wireplumber")
        || lower.starts_with("xdg-desktop-portal")
        || lower.starts_with("polkit-")
}

/// Verifica de forma estricta que un PID pueda recibir SIGTERM de forma segura:
/// - Nunca PID 0/1 ni el propio Klementine
/// - Debe pertenecer exactamente al UID del usuario actual
/// - Nunca procesos críticos de escritorio/sesión ni hijos WebKit de Klementine
pub fn is_pid_safe_to_close(
    pid: u32,
    self_pid: u32,
    proc_uid: u32,
    current_uid: u32,
    comm: &str,
    exe_name: Option<&str>,
    cmdline: &[String],
    ancestor_pids: &[u32],
    ancestor_comms: &[String],
) -> bool {
    if pid <= 1 || pid == self_pid || proc_uid != current_uid {
        return false;
    }

    if ancestor_pids.contains(&self_pid) {
        return false;
    }

    if is_critical_process_token(comm) {
        return false;
    }

    if let Some(exe) = exe_name {
        if is_critical_process_token(exe) {
            return false;
        }
    }

    if let Some(arg0) = cmdline.first() {
        if let Some(base) = basename_lower(arg0) {
            if is_critical_process_token(&base) {
                return false;
            }
        }
    }

    // Bloquea WebKitWebProcess / hijos pertenecientes a Klementine
    let comm_l = comm.to_ascii_lowercase();
    let exe_l = exe_name.unwrap_or_default().to_ascii_lowercase();
    let is_webkit = comm_l.contains("webkit") || exe_l.contains("webkit");
    for anc in ancestor_comms {
        let anc_l = anc.to_ascii_lowercase();
        if contains_excluded_app_name(&anc_l) {
            return false;
        }
        if is_webkit && contains_excluded_app_name(&anc_l) {
            return false;
        }
    }

    true
}

#[cfg(target_os = "linux")]
fn verify_live_pid_safe_to_close(pid: u32, current_uid: u32, self_pid: u32) -> bool {
    if pid <= 1 || pid == self_pid {
        return false;
    }
    let proc_dir = PathBuf::from(format!("/proc/{pid}"));
    let Ok(meta) = fs::metadata(&proc_dir) else {
        return false;
    };
    let proc_uid = meta.uid();
    if proc_uid != current_uid {
        return false;
    }

    let Ok(stat_raw) = fs::read_to_string(proc_dir.join("stat")) else {
        return false;
    };
    let Some((comm, mut cursor_ppid, _, _)) = parse_pid_stat(&stat_raw) else {
        return false;
    };

    let exe_name = fs::read_link(proc_dir.join("exe"))
        .ok()
        .and_then(|p| p.file_name().map(|s| s.to_string_lossy().into_owned()))
        .map(|s| s.trim_end_matches(" (deleted)").to_string());

    let cmdline = fs::read(proc_dir.join("cmdline"))
        .ok()
        .map(|bytes| {
            bytes
                .split(|&b| b == 0)
                .filter(|seg| !seg.is_empty())
                .take(4)
                .map(|seg| String::from_utf8_lossy(seg).into_owned())
                .collect::<Vec<String>>()
        })
        .unwrap_or_default();

    let mut ancestor_pids = Vec::new();
    let mut ancestor_comms = Vec::new();
    let mut hops = 0usize;
    while cursor_ppid > 1 && hops < 16 {
        ancestor_pids.push(cursor_ppid);
        let parent_stat_path = format!("/proc/{cursor_ppid}/stat");
        if let Ok(p_raw) = fs::read_to_string(parent_stat_path) {
            if let Some((p_comm, next_ppid, _, _)) = parse_pid_stat(&p_raw) {
                ancestor_comms.push(p_comm);
                if next_ppid == cursor_ppid {
                    break;
                }
                cursor_ppid = next_ppid;
            } else {
                break;
            }
        } else {
            break;
        }
        hops += 1;
    }

    is_pid_safe_to_close(
        pid,
        self_pid,
        proc_uid,
        current_uid,
        &comm,
        exe_name.as_deref(),
        &cmdline,
        &ancestor_pids,
        &ancestor_comms,
    )
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn close_running_app(app_key: String, pids: Vec<u32>) -> Result<u32, String> {
    let key_lower = app_key.trim().to_ascii_lowercase();
    if key_lower.is_empty()
        || is_blocked_desktop_id(&key_lower)
        || is_blocked_process_name(&key_lower)
        || is_critical_process_token(&key_lower)
    {
        return Err("Esta aplicación del sistema está protegida y no se puede cerrar desde aquí.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let current_uid = read_current_uid()
            .ok_or_else(|| "No se pudo verificar el usuario actual.".to_string())?;
        let self_pid = std::process::id();

        let mut safe_pids: Vec<u32> = Vec::new();
        for pid in pids {
            if !safe_pids.contains(&pid) && verify_live_pid_safe_to_close(pid, current_uid, self_pid) {
                safe_pids.push(pid);
            }
        }

        if safe_pids.is_empty() {
            return Err("No se encontraron procesos cerrables para esta aplicación.".to_string());
        }

        let mut args = Vec::with_capacity(safe_pids.len() + 1);
        args.push("-TERM".to_string());
        for pid in &safe_pids {
            args.push(pid.to_string());
        }

        let _ = Command::new("kill")
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("No se pudo cerrar la aplicación: {e}"))?;

        Ok(safe_pids.len() as u32)
    })
    .await
    .map_err(|e| format!("Error cerrando aplicación: {e}"))?
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn close_running_app(_app_key: String, _pids: Vec<u32>) -> Result<u32, String> {
    Err("Cierre de aplicaciones disponible solo en Linux.".to_string())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn get_running_apps(
    state: State<'_, RunningAppsState>,
) -> Result<Vec<RunningAppItem>, String> {
    let tracker = Arc::clone(&state.tracker);
    tauri::async_runtime::spawn_blocking(move || collect_running_apps_blocking(&tracker))
        .await
        .map_err(|e| format!("Error leyendo aplicaciones abiertas: {e}"))
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn get_running_apps(
    _state: State<'_, RunningAppsState>,
) -> Result<Vec<RunningAppItem>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_desktop_index() -> DesktopAppIndex {
        let mut idx = DesktopAppIndex::default();

        let firefox = parse_desktop_file_content(
            "firefox",
            "[Desktop Entry]\nType=Application\nName=Firefox\nIcon=firefox\nExec=/usr/lib/firefox/firefox %u\nStartupWMClass=firefox\n",
        )
        .expect("firefox entry");
        idx.insert(firefox);

        let konsole = parse_desktop_file_content(
            "org.kde.konsole",
            "[Desktop Entry]\nType=Application\nName=Konsole\nIcon=utilities-terminal\nExec=konsole\nTerminal=false\n",
        )
        .expect("konsole entry");
        idx.insert(konsole);

        let spotify = parse_desktop_file_content(
            "com.spotify.Client",
            "[Desktop Entry]\nType=Application\nName=Spotify\nIcon=com.spotify.Client\nExec=/usr/bin/flatpak run --branch=stable com.spotify.Client @@u %U @@\nStartupWMClass=Spotify\n",
        )
        .expect("spotify entry");
        idx.insert(spotify);

        let steam = parse_desktop_file_content(
            "steam",
            "[Desktop Entry]\nType=Application\nName=Steam\nIcon=steam\nExec=/usr/bin/steam %U\n",
        )
        .expect("steam entry");
        idx.insert(steam);

        let dota2 = parse_desktop_file_content(
            "Dota 2",
            "[Desktop Entry]\nType=Application\nName=Dota 2\nIcon=steam_icon_570\nExec=steam steam://rungameid/570\n",
        )
        .expect("dota2 entry");
        idx.insert(dota2);

        let vscode = parse_desktop_file_content(
            "code",
            "[Desktop Entry]\nType=Application\nName=Visual Studio Code\nIcon=visual-studio-code\nExec=env ELECTRON_OZONE_PLATFORM_HINT=auto /usr/share/code/code %F\nStartupWMClass=Code\n",
        )
        .expect("vscode entry");
        idx.insert(vscode);

        idx
    }

    #[test]
    fn skips_nodisplay_hidden_terminal_klementine_and_nitrocontrol() {
        let hidden = parse_desktop_file_content(
            "foo",
            "[Desktop Entry]\nType=Application\nName=Foo\nExec=foo\nNoDisplay=true\n",
        );
        assert_eq!(hidden, None);

        let cli = parse_desktop_file_content(
            "htop",
            "[Desktop Entry]\nType=Application\nName=htop\nExec=htop\nTerminal=true\n",
        );
        assert_eq!(cli, None);

        let self_app = parse_desktop_file_content(
            "klementine",
            "[Desktop Entry]\nType=Application\nName=Klementine\nExec=klementine\n",
        );
        assert_eq!(self_app, None);

        let nitro_desktop = parse_desktop_file_content(
            "nitrocontrol",
            "[Desktop Entry]\nType=Application\nName=NitroControl\nExec=/usr/bin/nitrocontrol\n",
        );
        assert_eq!(nitro_desktop, None);

        let nitro_dashed = parse_desktop_file_content(
            "com.example.Nitro-Control",
            "[Desktop Entry]\nType=Application\nName=Nitro Control\nExec=nitro-control\n",
        );
        assert_eq!(nitro_dashed, None);
    }

    #[test]
    fn canonical_browser_beats_web_url_shortcuts_regardless_of_scan_order() {
        // Caso real de Pass 2: un acceso directo local `tiktok.desktop` aparece ANTES
        // que `/usr/share/applications/firefox.desktop` y usa `firefox --new-window https://...`.
        let mut idx = DesktopAppIndex::default();

        let tiktok = parse_desktop_file_content(
            "tiktok",
            "[Desktop Entry]\nType=Application\nName=Tik Tok\nIcon=tiktok\nExec=/usr/lib/firefox/firefox --new-window https://www.tiktok.com\nStartupWMClass=firefox\n",
        )
        .expect("tiktok entry");
        assert!(tiktok.is_web_shortcut);
        idx.insert(tiktok);

        let chrome_webapp = parse_desktop_file_content(
            "whatsapp-web",
            "[Desktop Entry]\nType=Application\nName=WhatsApp Web\nExec=chromium --app=https://web.whatsapp.com\n",
        )
        .expect("whatsapp web shortcut");
        assert!(chrome_webapp.is_web_shortcut);
        idx.insert(chrome_webapp);

        let firefox = parse_desktop_file_content(
            "firefox",
            "[Desktop Entry]\nType=Application\nName=Firefox\nIcon=firefox\nExec=/usr/lib/firefox/firefox %u\nStartupWMClass=firefox\n",
        )
        .expect("canonical firefox");
        assert!(!firefox.is_web_shortcut);
        idx.insert(firefox);

        let chromium = parse_desktop_file_content(
            "chromium",
            "[Desktop Entry]\nType=Application\nName=Chromium\nIcon=chromium\nExec=/usr/bin/chromium %U\n",
        )
        .expect("canonical chromium");
        idx.insert(chromium);

        let resolved_ff = idx.lookup_by_token("firefox").expect("firefox match");
        assert_eq!(resolved_ff.name, "Firefox");
        assert_eq!(resolved_ff.icon.as_deref(), Some("firefox"));

        let resolved_cr = idx.lookup_by_token("chromium").expect("chromium match");
        assert_eq!(resolved_cr.name, "Chromium");
    }

    #[test]
    fn web_shortcut_alone_cannot_hijack_browser_binary() {
        let mut idx = DesktopAppIndex::default();
        let tiktok = parse_desktop_file_content(
            "tiktok",
            "[Desktop Entry]\nType=Application\nName=Tik Tok\nExec=firefox https://www.tiktok.com\nStartupWMClass=firefox\n",
        )
        .expect("tiktok shortcut");
        idx.insert(tiktok);

        assert!(idx.lookup_by_token("firefox").is_none());
    }

    #[test]
    fn excludes_nitrocontrol_and_its_child_processes() {
        let idx = sample_desktop_index();
        let mb = 1_048_576u64;

        let procs = vec![
            RawProcessSample {
                pid: 700,
                ppid: 1,
                comm: "nitrocontrol".into(),
                exe_name: Some("NitroControl".into()),
                cmdline: vec!["/usr/bin/nitrocontrol".into()],
                cgroup: None,
                rss_bytes: 160 * mb,
                cpu_ticks: 40,
            },
            RawProcessSample {
                pid: 701,
                ppid: 700,
                comm: "WebKitWebProces".into(),
                exe_name: Some("WebKitWebProcess".into()),
                cmdline: vec!["WebKitWebProcess".into()],
                cgroup: None,
                rss_bytes: 140 * mb,
                cpu_ticks: 20,
            },
            RawProcessSample {
                pid: 800,
                ppid: 1,
                comm: "firefox".into(),
                exe_name: Some("firefox".into()),
                cmdline: vec!["/usr/lib/firefox/firefox".into()],
                cgroup: None,
                rss_bytes: 400 * mb,
                cpu_ticks: 90,
            },
        ];

        let apps = aggregate_running_apps(&procs, &idx, &HashMap::new(), 0, 999, 7);
        let names: Vec<&str> = apps.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, vec!["Firefox"]);
    }

    #[test]
    fn groups_browser_tabs_filters_daemons_and_excludes_klementine_children() {
        let idx = sample_desktop_index();
        let mb = 1_048_576u64;

        let procs = vec![
            RawProcessSample {
                pid: 100,
                ppid: 1,
                comm: "plasmashell".into(),
                exe_name: Some("plasmashell".into()),
                cmdline: vec!["/usr/bin/plasmashell".into()],
                cgroup: None,
                rss_bytes: 512 * mb,
                cpu_ticks: 100,
            },
            RawProcessSample {
                pid: 101,
                ppid: 1,
                comm: "pipewire".into(),
                exe_name: Some("pipewire".into()),
                cmdline: vec!["/usr/bin/pipewire".into()],
                cgroup: None,
                rss_bytes: 40 * mb,
                cpu_ticks: 20,
            },
            RawProcessSample {
                pid: 102,
                ppid: 1,
                comm: "xdg-desktop-por".into(),
                exe_name: Some("xdg-desktop-portal-kde".into()),
                cmdline: vec!["/usr/lib/xdg-desktop-portal-kde".into()],
                cgroup: None,
                rss_bytes: 60 * mb,
                cpu_ticks: 10,
            },
            RawProcessSample {
                pid: 200,
                ppid: 1,
                comm: "klementine".into(),
                exe_name: Some("klementine".into()),
                cmdline: vec!["/usr/bin/klementine".into()],
                cgroup: None,
                rss_bytes: 180 * mb,
                cpu_ticks: 50,
            },
            RawProcessSample {
                pid: 201,
                ppid: 200,
                comm: "WebKitWebProces".into(),
                exe_name: Some("WebKitWebProcess".into()),
                cmdline: vec!["WebKitWebProcess".into()],
                cgroup: None,
                rss_bytes: 210 * mb,
                cpu_ticks: 60,
            },
            RawProcessSample {
                pid: 300,
                ppid: 1,
                comm: "firefox".into(),
                exe_name: Some("firefox".into()),
                cmdline: vec!["/usr/lib/firefox/firefox".into()],
                cgroup: Some("0::/user.slice/app.slice/app-firefox-300.scope".into()),
                rss_bytes: 420 * mb,
                cpu_ticks: 250,
            },
            RawProcessSample {
                pid: 301,
                ppid: 300,
                comm: "Isolated Web Co".into(),
                exe_name: Some("firefox-bin".into()),
                cmdline: vec!["/usr/lib/firefox/firefox".into(), "-contentproc".into()],
                cgroup: Some("0::/user.slice/app.slice/app-firefox-300.scope".into()),
                rss_bytes: 310 * mb,
                cpu_ticks: 180,
            },
            RawProcessSample {
                pid: 302,
                ppid: 300,
                comm: "WebExtensions".into(),
                exe_name: None,
                cmdline: vec!["/usr/lib/firefox/firefox".into(), "-contentproc".into()],
                cgroup: None,
                rss_bytes: 170 * mb,
                cpu_ticks: 70,
            },
            RawProcessSample {
                pid: 400,
                ppid: 1,
                comm: "konsole".into(),
                exe_name: Some("konsole".into()),
                cmdline: vec!["/usr/bin/konsole".into()],
                cgroup: None,
                rss_bytes: 95 * mb,
                cpu_ticks: 25,
            },
            RawProcessSample {
                pid: 401,
                ppid: 400,
                comm: "zsh".into(),
                exe_name: Some("zsh".into()),
                cmdline: vec!["-zsh".into()],
                cgroup: None,
                rss_bytes: 15 * mb,
                cpu_ticks: 5,
            },
            RawProcessSample {
                pid: 500,
                ppid: 1,
                comm: "steam".into(),
                exe_name: Some("steam".into()),
                cmdline: vec!["/usr/bin/steam".into()],
                cgroup: None,
                rss_bytes: 280 * mb,
                cpu_ticks: 40,
            },
            RawProcessSample {
                pid: 501,
                ppid: 500,
                comm: "steamwebhelper".into(),
                exe_name: Some("steamwebhelper".into()),
                cmdline: vec!["steamwebhelper".into()],
                cgroup: None,
                rss_bytes: 220 * mb,
                cpu_ticks: 30,
            },
            RawProcessSample {
                pid: 510,
                ppid: 500,
                comm: "reaper".into(),
                exe_name: Some("reaper".into()),
                cmdline: vec!["reaper".into(), "SteamLaunch".into(), "AppId=570".into()],
                cgroup: None,
                rss_bytes: 10 * mb,
                cpu_ticks: 10,
            },
            RawProcessSample {
                pid: 511,
                ppid: 510,
                comm: "dota2".into(),
                exe_name: Some("dota2".into()),
                cmdline: vec!["/games/dota2".into()],
                cgroup: None,
                rss_bytes: 2400 * mb,
                cpu_ticks: 520,
            },
        ];

        let mut prev_ticks = HashMap::new();
        prev_ticks.insert(300, 200);
        prev_ticks.insert(301, 130);
        prev_ticks.insert(302, 70);
        prev_ticks.insert(511, 220);

        let apps = aggregate_running_apps(&procs, &idx, &prev_ticks, 1000, 200, 7);

        let names: Vec<&str> = apps.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, vec!["Dota 2", "Firefox", "Steam", "Konsole"]);

        assert_eq!(apps[0].process_count, 2);
        assert!((apps[0].ram_mb - 2410.0).abs() < 0.2);
        assert!((apps[0].cpu_percent - 30.0).abs() < 0.2);

        assert_eq!(apps[1].process_count, 3);
        assert!((apps[1].ram_mb - 900.0).abs() < 0.2);
        assert!((apps[1].cpu_percent - 10.0).abs() < 0.2);

        assert_eq!(apps[2].process_count, 2);
        assert!((apps[2].ram_mb - 500.0).abs() < 0.2);

        assert_eq!(apps[3].process_count, 2);
        assert!((apps[3].ram_mb - 110.0).abs() < 0.2);
    }

    #[test]
    fn keeps_gui_app_launched_from_terminal_separate() {
        let idx = sample_desktop_index();
        let mb = 1_048_576u64;

        let procs = vec![
            RawProcessSample {
                pid: 400,
                ppid: 1,
                comm: "konsole".into(),
                exe_name: Some("konsole".into()),
                cmdline: vec!["/usr/bin/konsole".into()],
                cgroup: None,
                rss_bytes: 80 * mb,
                cpu_ticks: 0,
            },
            RawProcessSample {
                pid: 401,
                ppid: 400,
                comm: "zsh".into(),
                exe_name: Some("zsh".into()),
                cmdline: vec!["zsh".into()],
                cgroup: None,
                rss_bytes: 12 * mb,
                cpu_ticks: 0,
            },
            RawProcessSample {
                pid: 402,
                ppid: 401,
                comm: "code".into(),
                exe_name: Some("code".into()),
                cmdline: vec!["/usr/share/code/code".into()],
                cgroup: None,
                rss_bytes: 450 * mb,
                cpu_ticks: 0,
            },
        ];

        let apps = aggregate_running_apps(&procs, &idx, &HashMap::new(), 0, 999, 7);
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].name, "Visual Studio Code");
        assert_eq!(apps[0].process_count, 1);
        assert_eq!(apps[1].name, "Konsole");
        assert_eq!(apps[1].process_count, 2);
    }

    #[test]
    fn parses_systemd_cgroup_app_names_including_flatpak() {
        assert_eq!(
            extract_cgroup_app_candidate(
                "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-firefox-1a2b3c.scope"
            ),
            Some("firefox".to_string())
        );
        assert_eq!(
            extract_cgroup_app_candidate(
                "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-flatpak-com.spotify.Client-9988.scope"
            ),
            Some("com.spotify.Client".to_string())
        );
        assert_eq!(
            extract_cgroup_app_candidate(
                "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.kde.konsole@123.service"
            ),
            Some("org.kde.konsole".to_string())
        );
    }

    #[test]
    fn parses_kde_icon_theme_and_resolves_breeze_and_hicolor_layouts() {
        let kde = "[General]\nColorScheme=BreezeDark\n\n[Icons]\nTheme=Papirus-Dark\n";
        assert_eq!(parse_kde_icon_theme(kde).as_deref(), Some("Papirus-Dark"));

        let base = std::env::temp_dir().join(format!(
            "klementine-icon-resolver-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);

        let breeze_icon = base.join("breeze/apps/48/firefox.svg");
        let hicolor_icon = base.join("hicolor/48x48/apps/steam.png");
        fs::create_dir_all(breeze_icon.parent().unwrap()).unwrap();
        fs::create_dir_all(hicolor_icon.parent().unwrap()).unwrap();
        fs::write(&breeze_icon, b"<svg/>").unwrap();
        fs::write(&hicolor_icon, b"png").unwrap();

        let themes = build_icon_theme_search_order(Some("breeze".to_string()));
        let roots = vec![base.clone()];

        assert_eq!(
            find_icon_file("firefox", &themes, &roots),
            Some(breeze_icon)
        );
        assert_eq!(
            find_icon_file("steam", &themes, &roots),
            Some(hicolor_icon)
        );
        assert_eq!(find_icon_file("../etc/passwd", &themes, &roots), None);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn parses_proc_pid_stat_without_vec_allocation() {
        let raw = "1234 (Isolated Web Co) S 300 300 300 0 -1 4194304 100 0 0 0 150 45 0 0 20 0 12 0 5000 1000000 2048 18446744073709551615";
        let (comm, ppid, ticks, rss_pages) = parse_pid_stat(raw).expect("stat parsed");
        assert_eq!(comm, "Isolated Web Co");
        assert_eq!(ppid, 300);
        assert_eq!(ticks, 195);
        assert_eq!(rss_pages, 2048);
    }

    #[test]
    fn close_running_app_blocklist_protects_critical_and_foreign_processes() {
        let self_pid = 4242;
        let my_uid = 1000;

        // PID 1 (init / systemd)
        assert!(!is_pid_safe_to_close(
            1,
            self_pid,
            my_uid,
            my_uid,
            "systemd",
            Some("systemd"),
            &["/sbin/init".to_string()],
            &[],
            &[],
        ));

        // Propio Klementine
        assert!(!is_pid_safe_to_close(
            self_pid,
            self_pid,
            my_uid,
            my_uid,
            "klementine",
            Some("klementine"),
            &["/usr/bin/klementine".to_string()],
            &[],
            &[],
        ));

        // WebKitWebProcess hijo de Klementine
        assert!(!is_pid_safe_to_close(
            5500,
            self_pid,
            my_uid,
            my_uid,
            "WebKitWebProces",
            Some("WebKitWebProcess"),
            &["/usr/lib/webkit2gtk-4.1/WebKitWebProcess".to_string()],
            &[self_pid],
            &["klementine".to_string()],
        ));

        // Procesos críticos de escritorio KDE / Linux
        for crit in [
            "kwin_wayland",
            "plasmashell",
            "systemd",
            "dbus-broker",
            "pipewire",
            "wireplumber",
            "xdg-desktop-portal-kde",
        ] {
            assert!(
                !is_pid_safe_to_close(
                    7001,
                    self_pid,
                    my_uid,
                    my_uid,
                    crit,
                    Some(crit),
                    &[format!("/usr/bin/{crit}")],
                    &[],
                    &[],
                ),
                "debe bloquear {crit}"
            );
        }

        // Proceso de otro UID (ej. root = 0)
        assert!(!is_pid_safe_to_close(
            8100,
            self_pid,
            0,
            my_uid,
            "firefox",
            Some("firefox"),
            &["/usr/bin/firefox".to_string()],
            &[],
            &[],
        ));

        // App normal del usuario actual -> permitido
        assert!(is_pid_safe_to_close(
            9200,
            self_pid,
            my_uid,
            my_uid,
            "firefox",
            Some("firefox"),
            &["/usr/lib/firefox/firefox".to_string()],
            &[1500],
            &["systemd".to_string()],
        ));
    }

    #[test]
    fn resolves_custom_kde_absolute_paths_and_user_icon_themes() {
        let base = std::env::temp_dir().join(format!(
            "klementine-kde-custom-icons-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);

        // 1. Rutas absolutas .png / .svg / .webp / .jpg (incluyendo comillas y file://)
        let custom_dir = base.join("custom pics");
        fs::create_dir_all(&custom_dir).unwrap();
        let webp_icon = custom_dir.join("my-firefox.webp");
        let jpg_icon = custom_dir.join("my-app.jpg");
        fs::write(&webp_icon, b"RIFF").unwrap();
        fs::write(&jpg_icon, b"\xFF\xD8\xFF").unwrap();

        let icon_root = base.join("icons");
        let user_theme_icon = icon_root.join("MyKdeTheme/apps/scalable/custom-browser.svg");
        let inherited_icon = icon_root.join("ParentTheme/64x64/apps/inherited-app.png");
        fs::create_dir_all(user_theme_icon.parent().unwrap()).unwrap();
        fs::create_dir_all(inherited_icon.parent().unwrap()).unwrap();
        fs::write(&user_theme_icon, b"<svg/>").unwrap();
        fs::write(&inherited_icon, b"png").unwrap();
        fs::write(
            icon_root.join("MyKdeTheme/index.theme"),
            "[Icon Theme]\nName=MyKdeTheme\nInherits=ParentTheme,hicolor\n",
        )
        .unwrap();

        let roots = vec![icon_root.clone()];
        let themes = build_icon_theme_search_order_with_roots(
            Some("MyKdeTheme".to_string()),
            &roots,
        );

        assert_eq!(
            find_icon_file(&webp_icon.to_string_lossy(), &themes, &roots),
            Some(webp_icon.clone())
        );
        assert_eq!(
            find_icon_file(
                &format!("\"{}\"", jpg_icon.to_string_lossy()),
                &themes,
                &roots
            ),
            Some(jpg_icon.clone())
        );
        assert_eq!(
            find_icon_file(
                &format!(
                    "file://{}",
                    webp_icon.to_string_lossy().replace(' ', "%20")
                ),
                &themes,
                &roots
            ),
            Some(webp_icon)
        );
        assert_eq!(
            find_icon_file("custom-browser", &themes, &roots),
            Some(user_theme_icon)
        );
        assert_eq!(
            find_icon_file("inherited-app", &themes, &roots),
            Some(inherited_icon)
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn user_desktop_override_falls_back_to_system_desktop_icon_when_unresolved() {
        let base = std::env::temp_dir().join(format!(
            "klementine-desktop-fallback-icon-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);

        let system_ff_icon = base.join("icons/breeze/apps/48/firefox.svg");
        fs::create_dir_all(system_ff_icon.parent().unwrap()).unwrap();
        fs::write(&system_ff_icon, b"<svg/>").unwrap();

        let mut idx = DesktopAppIndex::default();

        // Primero se escanea ~/.local/share/applications/firefox.desktop con un icono roto
        let user_override = parse_desktop_file_content(
            "firefox",
            "[Desktop Entry]\nType=Application\nName=Firefox\nIcon=/nonexistent/deleted-custom-icon.png\nExec=/usr/lib/firefox/firefox %u\nStartupWMClass=firefox\n",
        )
        .expect("user override");
        idx.insert(user_override);

        // Luego se escanea /usr/share/applications/firefox.desktop con Icon=firefox
        let system_entry = parse_desktop_file_content(
            "firefox",
            "[Desktop Entry]\nType=Application\nName=Firefox\nIcon=firefox\nExec=/usr/lib/firefox/firefox %u\nStartupWMClass=firefox\n",
        )
        .expect("system firefox");
        idx.insert(system_entry);

        let resolved = idx.lookup_by_token("firefox").expect("firefox entry");
        assert_eq!(
            resolved.icon.as_deref(),
            Some("/nonexistent/deleted-custom-icon.png")
        );
        assert_eq!(resolved.fallback_icons, vec!["firefox".to_string()]);

        let roots = vec![base.join("icons")];
        let themes = build_icon_theme_search_order_with_roots(Some("breeze".to_string()), &roots);
        assert_eq!(
            find_icon_file_with_fallbacks(
                resolved.icon.as_deref(),
                &resolved.fallback_icons,
                &themes,
                &roots
            ),
            Some(system_ff_icon)
        );

        let _ = fs::remove_dir_all(&base);
    }
}
