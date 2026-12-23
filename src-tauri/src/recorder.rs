use crate::components::command_exists;
pub use crate::ui_state::sanitize_replay_duration_secs;
use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

const GSR_FLATPAK_ID: &str = "com.dec05eba.gpu_screen_recorder";
const RECORDER_STATE_EVENT: &str = "klementine://recorder-state";
const RECORDER_FINISHED_EVENT: &str = "klementine://recorder-finished";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordingMode {
    Video,
    Sound,
    Mic,
    SoundMic,
    Gif,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordingPhase {
    Idle,
    Selecting,
    Recording,
    Paused,
    Converting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GsrBackend {
    Native,
    Flatpak,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderCapabilities {
    pub gsr_backend: Option<GsrBackend>,
    pub has_ffmpeg: bool,
    pub has_spectacle: bool,
    pub recordings_dir: String,
}

pub fn format_replay_duration_label(secs: u32) -> &'static str {
    match sanitize_replay_duration_secs(secs) {
        300 => "5 min",
        180 => "3 min",
        _ => "30 s",
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderStatusPayload {
    pub phase: RecordingPhase,
    pub mode: Option<RecordingMode>,
    pub elapsed_secs: u64,
    pub output_path: Option<String>,
    pub last_saved_path: Option<String>,
    pub recordings_dir: String,
    pub gsr_backend: Option<GsrBackend>,
    pub has_ffmpeg: bool,
    pub has_spectacle: bool,
    pub replay_active: bool,
    pub replay_saving: bool,
    pub replay_duration_secs: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderFinishedEvent {
    pub path: String,
    pub dir: String,
    pub is_gif: bool,
    pub message: String,
}

#[derive(Debug)]
struct ActiveSession {
    phase: RecordingPhase,
    mode: Option<RecordingMode>,
    pid: Option<u32>,
    backend: Option<GsrBackend>,
    ipc_socket: Option<PathBuf>,
    output_path: Option<PathBuf>,
    started_at_ms: Option<u64>,
    accumulated_ms: u64,
    last_saved_path: Option<PathBuf>,
    cached_caps: Option<RecorderCapabilities>,
    replay_enabled_pref: bool,
    replay_duration_secs: u32,
    replay_active: bool,
    replay_saving: bool,
    replay_pid: Option<u32>,
    replay_backend: Option<GsrBackend>,
    replay_dir: Option<PathBuf>,
}

impl Default for ActiveSession {
    fn default() -> Self {
        Self {
            phase: RecordingPhase::Idle,
            mode: None,
            pid: None,
            backend: None,
            ipc_socket: None,
            output_path: None,
            started_at_ms: None,
            accumulated_ms: 0,
            last_saved_path: None,
            cached_caps: None,
            replay_enabled_pref: false,
            replay_duration_secs: 30,
            replay_active: false,
            replay_saving: false,
            replay_pid: None,
            replay_backend: None,
            replay_dir: None,
        }
    }
}

pub struct RecorderState {
    inner: Arc<Mutex<ActiveSession>>,
}

impl RecorderState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(ActiveSession::default())),
        }
    }

    pub fn is_recording_or_paused(&self) -> bool {
        self.inner
            .lock()
            .ok()
            .is_some_and(|g| matches!(g.phase, RecordingPhase::Recording | RecordingPhase::Paused))
    }

    /// Inicia silenciosamente el buffer pasivo de repetición al arrancar si está activado en preferencias.
    pub fn start_passive_replay_on_startup(
        &self,
        app: &AppHandle,
        enabled: bool,
        duration_secs: u32,
    ) {
        let dur = sanitize_replay_duration_secs(duration_secs);
        if let Ok(mut guard) = self.inner.lock() {
            guard.replay_enabled_pref = enabled;
            guard.replay_duration_secs = dur;
        }
        if enabled {
            let _ = start_replay_buffer_blocking(app, &self.inner, dur);
        } else {
            emit_state(app, &self.inner);
        }
    }

    /// Detiene limpiamente grabación y buffer de repetición al salir de Klementine,
    /// acotando la espera de `Mutex` y procesos hijos para evitar bloqueos en el cierre.
    pub fn shutdown_for_exit_bounded(&self, timeout: Duration) {
        let start = Instant::now();
        let lock_deadline = start + Duration::from_millis(120).min(timeout);
        let session_guard = loop {
            match self.inner.try_lock() {
                Ok(guard) => break Some(guard),
                Err(std::sync::TryLockError::Poisoned(e)) => break Some(e.into_inner()),
                Err(std::sync::TryLockError::WouldBlock) => {
                    if Instant::now() >= lock_deadline {
                        break None;
                    }
                    thread::sleep(Duration::from_millis(8));
                }
            }
        };

        let Some(mut guard) = session_guard else {
            return;
        };

        let rec_pid = guard.pid.take();
        let rec_backend = guard.backend;
        let rep_pid = guard.replay_pid.take();
        let rep_backend = guard.replay_backend;
        if rec_pid.is_some() {
            guard.phase = RecordingPhase::Idle;
        }
        if rep_pid.is_some() {
            guard.replay_active = false;
            guard.replay_saving = false;
        }
        drop(guard);

        let mut need_flatpak_pkill = false;
        if let Some(pid) = rec_pid {
            let _ = send_signal(pid, "INT");
            if rec_backend == Some(GsrBackend::Flatpak) {
                need_flatpak_pkill = true;
            }
        }
        if let Some(pid) = rep_pid {
            let _ = send_signal(pid, "INT");
            if rep_backend == Some(GsrBackend::Flatpak) {
                need_flatpak_pkill = true;
            }
        }

        if need_flatpak_pkill {
            let remaining = timeout
                .saturating_sub(start.elapsed())
                .min(Duration::from_millis(800));
            if !remaining.is_zero() {
                let _ = run_status_with_timeout(
                    "pkill",
                    &["-INT", "-f", "gpu-screen-recorder"],
                    remaining,
                );
            }
        }
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn run_stdout_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout_pipe = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        buf
    });

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = reader.join().ok()?;
                return status
                    .success()
                    .then(|| String::from_utf8_lossy(&bytes).into_owned());
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return None;
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
        }
    }
}

fn run_status_with_timeout(program: &str, args: &[&str], timeout: Duration) -> bool {
    let Ok(mut child) = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn format_timestamp_filename() -> String {
    if let Some(raw) =
        run_stdout_with_timeout("date", &["+%Y%m%d_%H-%M-%S"], Duration::from_secs(2))
    {
        let s = raw.trim().to_string();
        if !s.is_empty() {
            return s;
        }
    }
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

fn flatpak_gsr_installed() -> bool {
    if !command_exists("flatpak") {
        return false;
    }
    run_status_with_timeout("flatpak", &["info", GSR_FLATPAK_ID], Duration::from_secs(3))
}

pub fn detect_gsr_backend() -> Option<GsrBackend> {
    if command_exists("gpu-screen-recorder") {
        Some(GsrBackend::Native)
    } else if flatpak_gsr_installed() {
        Some(GsrBackend::Flatpak)
    } else {
        None
    }
}

pub fn resolve_recordings_dir() -> PathBuf {
    if let Some(raw) =
        run_stdout_with_timeout("xdg-user-dir", &["VIDEOS"], Duration::from_secs(2))
    {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let base = PathBuf::from(trimmed);
            if base.is_dir() {
                return base.join("Klementine");
            }
        }
    }

    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/tmp"));

    let es_videos = home.join("Vídeos");
    if es_videos.is_dir() {
        return es_videos.join("Klementine");
    }

    home.join("Videos").join("Klementine")
}

fn probe_recorder_capabilities() -> RecorderCapabilities {
    RecorderCapabilities {
        gsr_backend: detect_gsr_backend(),
        has_ffmpeg: command_exists("ffmpeg"),
        has_spectacle: command_exists("spectacle"),
        recordings_dir: resolve_recordings_dir().to_string_lossy().into_owned(),
    }
}

fn resolve_runtime_dir() -> PathBuf {
    if let Ok(dir) = env::var("XDG_RUNTIME_DIR") {
        let p = PathBuf::from(dir.trim());
        if p.is_dir() {
            return p;
        }
    }
    PathBuf::from("/tmp")
}

fn open_path_with_system(path: &Path) -> Result<(), String> {
    let candidates: &[(&str, &[&str])] = &[
        ("xdg-open", &[]),
        ("kde-open", &[]),
        ("gio", &["open"]),
    ];
    for (bin, prefix) in candidates {
        if Command::new(bin)
            .args(*prefix)
            .arg(path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
    }
    Err("No se encontró un lanzador del sistema (xdg-open / kde-open) para abrir la ruta.".to_string())
}

fn build_status_payload_with_caps(
    session: &ActiveSession,
    caps: &RecorderCapabilities,
) -> RecorderStatusPayload {
    let elapsed_ms = match (session.phase, session.started_at_ms) {
        (RecordingPhase::Recording, Some(start)) => {
            session.accumulated_ms.saturating_add(now_epoch_ms().saturating_sub(start))
        }
        (RecordingPhase::Paused | RecordingPhase::Converting, _) => session.accumulated_ms,
        _ => 0,
    };

    RecorderStatusPayload {
        phase: session.phase,
        mode: session.mode,
        elapsed_secs: elapsed_ms / 1000,
        output_path: session
            .output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        last_saved_path: session
            .last_saved_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        recordings_dir: caps.recordings_dir.clone(),
        gsr_backend: caps.gsr_backend,
        has_ffmpeg: caps.has_ffmpeg,
        has_spectacle: caps.has_spectacle,
        replay_active: session.replay_active,
        replay_saving: session.replay_saving,
        replay_duration_secs: sanitize_replay_duration_secs(session.replay_duration_secs),
    }
}

fn emit_state(app: &AppHandle, inner: &Arc<Mutex<ActiveSession>>) {
    let cached = inner
        .lock()
        .ok()
        .and_then(|g| g.cached_caps.clone());
    let caps = cached.unwrap_or_else(probe_recorder_capabilities);

    let payload_opt = if let Ok(mut guard) = inner.lock() {
        if guard.cached_caps.is_none() {
            guard.cached_caps = Some(caps.clone());
        }
        Some(build_status_payload_with_caps(&guard, &caps))
    } else {
        None
    };

    if let Some(payload) = payload_opt {
        let is_rec = matches!(
            payload.phase,
            RecordingPhase::Recording | RecordingPhase::Paused | RecordingPhase::Selecting
        );
        crate::sync_tray_recorder_state(
            app,
            is_rec,
            payload.replay_active,
            payload.replay_duration_secs,
        );
        let _ = app.emit(RECORDER_STATE_EVENT, payload);
    }
}

/// Argumentos para modo Repetición en segundo plano (30 s / 3 min / 5 min en RAM, guardado con SIGUSR1).
/// Usa `-restore-portal-session yes` para recordar el permiso del portal Wayland tras la primera aprobación.
pub fn build_gsr_replay_args(recordings_dir: &Path, duration_secs: u32) -> Vec<String> {
    let clamped = sanitize_replay_duration_secs(duration_secs);
    vec![
        "-w".to_string(),
        "portal".to_string(),
        "-restore-portal-session".to_string(),
        "yes".to_string(),
        "-f".to_string(),
        "60".to_string(),
        "-c".to_string(),
        "mp4".to_string(),
        "-k".to_string(),
        "h264".to_string(),
        "-pixfmt".to_string(),
        "yuv420".to_string(),
        "-cr".to_string(),
        "limited".to_string(),
        "-q".to_string(),
        "high".to_string(),
        "-fallback-cpu-encoding".to_string(),
        "yes".to_string(),
        "-ac".to_string(),
        "aac".to_string(),
        "-a".to_string(),
        "default_output".to_string(),
        "-r".to_string(),
        clamped.to_string(),
        "-o".to_string(),
        recordings_dir.to_string_lossy().into_owned(),
    ]
}

/// Construye argumentos universales compatibles con cualquier reproductor/web:
/// MP4 + H.264 (High) + yuv420p + rango limitado (-cr limited) + AAC + portal Wayland.
pub fn build_gsr_args(
    mode: RecordingMode,
    output_path: &Path,
    ipc_socket: Option<&Path>,
) -> Vec<String> {
    let mut args = vec![
        "-w".to_string(),
        "portal".to_string(),
        "-f".to_string(),
        "60".to_string(),
        "-c".to_string(),
        "mp4".to_string(),
        "-k".to_string(),
        "h264".to_string(),
        "-pixfmt".to_string(),
        "yuv420".to_string(),
        "-cr".to_string(),
        "limited".to_string(),
        "-q".to_string(),
        "high".to_string(),
        "-fallback-cpu-encoding".to_string(),
        "yes".to_string(),
    ];

    match mode {
        RecordingMode::Sound => {
            args.extend([
                "-ac".to_string(),
                "aac".to_string(),
                "-a".to_string(),
                "default_output".to_string(),
            ]);
        }
        RecordingMode::Mic => {
            args.extend([
                "-ac".to_string(),
                "aac".to_string(),
                "-a".to_string(),
                "default_input".to_string(),
            ]);
        }
        RecordingMode::SoundMic => {
            args.extend([
                "-ac".to_string(),
                "aac".to_string(),
                "-a".to_string(),
                "default_output|default_input".to_string(),
            ]);
        }
        RecordingMode::Video | RecordingMode::Gif => {}
    }

    if let Some(sock) = ipc_socket {
        args.push("-ipc".to_string());
        args.push(sock.to_string_lossy().into_owned());
    }

    args.push("-o".to_string());
    args.push(output_path.to_string_lossy().into_owned());
    args
}

#[cfg(unix)]
fn send_ipc_toggle_pause(sock_path: &Path) -> bool {
    let Ok(mut stream) = UnixStream::connect(sock_path) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(350)));
    if stream
        .write_all(b"{\"id\":1,\"name\":\"toggle-pause\"}\n")
        .is_err()
    {
        return false;
    }
    let mut buf = [0u8; 256];
    let n = stream.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return true;
    }
    let reply = String::from_utf8_lossy(&buf[..n]);
    reply.contains("\"ok\"")
}

#[cfg(not(unix))]
fn send_ipc_toggle_pause(_sock_path: &Path) -> bool {
    false
}

fn send_signal(pid: u32, sig_name: &str) -> bool {
    let sig_arg = format!("-{sig_name}");
    let pid_arg = pid.to_string();
    run_status_with_timeout("kill", &[&sig_arg, &pid_arg], Duration::from_secs(2))
}

fn convert_mp4_to_gif(src_mp4: &Path, dst_gif: &Path) -> Result<(), String> {
    let filter = "fps=24,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5";
    let mut child = Command::new("ffmpeg")
        .args(["-y", "-v", "error", "-i"])
        .arg(src_mp4)
        .args(["-vf", filter])
        .arg(dst_gif)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar ffmpeg: {e}"))?;

    let stderr_pipe = child.stderr.take();
    let stderr_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let timeout = Duration::from_secs(120);
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stderr_reader.join();
                    return Err("La conversión a GIF superó el tiempo máximo; se conservó el MP4.".to_string());
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_reader.join();
                return Err(format!("Error ejecutando ffmpeg: {e}"));
            }
        }
    };

    let stderr_bytes = stderr_reader.join().unwrap_or_default();

    if status.success() && dst_gif.is_file() {
        let _ = fs::remove_file(src_mp4);
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        Err(if err.is_empty() {
            "No se pudo convertir la grabación a GIF; se conservó el MP4.".to_string()
        } else {
            format!("Error convirtiendo a GIF: {err}")
        })
    }
}

fn send_desktop_notification(summary: &str, body: &str) {
    let _ = Command::new("notify-send")
        .args([
            "--app-name=Klementine",
            "--icon=klementine",
            "--expire-time=4500",
            summary,
            body,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

#[tauri::command]
pub async fn get_recorder_status(
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    tauri::async_runtime::spawn_blocking(move || {
        let caps = probe_recorder_capabilities();
        let mut guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        guard.cached_caps = Some(caps.clone());
        Ok(build_status_payload_with_caps(&guard, &caps))
    })
    .await
    .map_err(|e| format!("Error leyendo estado del grabador: {e}"))?
}

#[tauri::command]
pub async fn get_recorder_capabilities() -> Result<RecorderCapabilities, String> {
    tauri::async_runtime::spawn_blocking(probe_recorder_capabilities)
        .await
        .map_err(|e| format!("Error comprobando capacidades de grabación: {e}"))
}

fn stop_replay_buffer_blocking(
    app: &AppHandle,
    inner: &Arc<Mutex<ActiveSession>>,
) -> Result<RecorderStatusPayload, String> {
    let (pid_opt, backend_opt, cached_caps) = {
        let guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        (
            guard.replay_pid,
            guard.replay_backend,
            guard.cached_caps.clone(),
        )
    };

    if let Some(pid) = pid_opt {
        let _ = send_signal(pid, "INT");
        if backend_opt == Some(GsrBackend::Flatpak) {
            let _ = run_status_with_timeout(
                "pkill",
                &["-INT", "-f", "gpu-screen-recorder"],
                Duration::from_secs(2),
            );
        }

        for _ in 0..30 {
            let still_running = inner
                .lock()
                .map(|g| g.replay_pid == Some(pid))
                .unwrap_or(false);
            if !still_running {
                break;
            }
            thread::sleep(Duration::from_millis(80));
        }
    }

    let caps = cached_caps.unwrap_or_else(probe_recorder_capabilities);
    let payload = {
        let mut guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        guard.replay_active = false;
        guard.replay_saving = false;
        guard.replay_pid = None;
        guard.replay_backend = None;
        guard.replay_dir = None;
        guard.cached_caps = Some(caps.clone());
        build_status_payload_with_caps(&guard, &caps)
    };
    emit_state(app, inner);
    Ok(payload)
}

fn snapshot_mp4_entries(dir: &Path) -> std::collections::HashMap<PathBuf, (u64, SystemTime)> {
    let mut map = std::collections::HashMap::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return map;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("mp4") {
            if let Ok(meta) = entry.metadata() {
                let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
                map.insert(path, (meta.len(), mtime));
            }
        }
    }
    map
}

fn find_new_replay_clip(
    dir: &Path,
    before: &std::collections::HashMap<PathBuf, (u64, SystemTime)>,
) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut best: Option<(SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("mp4") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() == 0 {
            continue;
        }
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        let is_new = match before.get(&path) {
            None => true,
            Some(&(prev_len, prev_mtime)) => meta.len() != prev_len || mtime > prev_mtime,
        };
        if is_new {
            if best.as_ref().is_none_or(|(bt, _)| mtime > *bt) {
                best = Some((mtime, path));
            }
        }
    }
    best.map(|(_, p)| p)
}

fn start_recording_internal(
    app: AppHandle,
    inner: Arc<Mutex<ActiveSession>>,
    mode: RecordingMode,
) -> Result<RecorderStatusPayload, String> {
    // Exclusión mutua limpia: si la repetición 30 s está activa, se detiene antes de grabar completo
    let replay_was_active = inner.lock().ok().is_some_and(|g| g.replay_active);
    if replay_was_active {
        let _ = stop_replay_buffer_blocking(&app, &inner);
    }

    let caps = probe_recorder_capabilities();
    let backend = caps.gsr_backend.ok_or_else(|| {
        "MISSING_COMPONENT:Falta el grabador de pantalla. Instálalo en 1 clic desde Ajustes → Mi equipo."
            .to_string()
    })?;

    if mode == RecordingMode::Gif && !caps.has_ffmpeg {
        return Err(
            "MISSING_COMPONENT:Falta el conversor de vídeo para crear clips GIF. Instálalo en 1 clic desde Ajustes → Mi equipo."
                .to_string(),
        );
    }

    let recordings_dir = PathBuf::from(&caps.recordings_dir);
    fs::create_dir_all(&recordings_dir)
        .map_err(|e| format!("No se pudo crear la carpeta de grabaciones: {e}"))?;

    let stamp = format_timestamp_filename();
    let is_gif = mode == RecordingMode::Gif;
    let output_path = if is_gif {
        recordings_dir.join(format!(".klementine_tmp_{stamp}.mp4"))
    } else {
        recordings_dir.join(format!("Klementine_{stamp}.mp4"))
    };
    let final_gif_path = recordings_dir.join(format!("Klementine_{stamp}.gif"));

    let ipc_socket = if backend == GsrBackend::Native {
        let sock =
            resolve_runtime_dir().join(format!("klementine-gsr-{}.sock", std::process::id()));
        let _ = fs::remove_file(&sock);
        Some(sock)
    } else {
        None
    };

    let gsr_args = build_gsr_args(mode, &output_path, ipc_socket.as_deref());

    {
        let guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        if guard.phase != RecordingPhase::Idle {
            return Err("Ya hay una grabación en curso.".to_string());
        }
    }

    let mut cmd = match backend {
        GsrBackend::Native => {
            let mut c = Command::new("gpu-screen-recorder");
            c.args(&gsr_args);
            c
        }
        GsrBackend::Flatpak => {
            let mut c = Command::new("flatpak");
            c.args([
                "run",
                "--command=gpu-screen-recorder",
                &format!("--filesystem={}:rw", recordings_dir.to_string_lossy()),
                GSR_FLATPAK_ID,
            ]);
            c.args(&gsr_args);
            c
        }
    };

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("No se pudo iniciar la grabación: {e}"))?;

    let child_pid = child.id();

    let payload = {
        let mut guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        guard.phase = RecordingPhase::Selecting;
        guard.mode = Some(mode);
        guard.pid = Some(child_pid);
        guard.backend = Some(backend);
        guard.ipc_socket = ipc_socket.clone();
        guard.output_path = Some(output_path.clone());
        guard.started_at_ms = None;
        guard.accumulated_ms = 0;
        guard.cached_caps = Some(caps.clone());
        build_status_payload_with_caps(&guard, &caps)
    };

    crate::sync_tray_recorder_state(
        &app,
        true,
        payload.replay_active,
        payload.replay_duration_secs,
    );
    let _ = app.emit(RECORDER_STATE_EVENT, payload.clone());

    let inner_ref = Arc::clone(&inner);
    let app_clone = app.clone();
    let rec_dir_clone = recordings_dir.clone();

    thread::spawn(move || {
        let mut recording_started = false;

        // Esperar a que el usuario acepte el portal (se crea el archivo) o cancele (el proceso termina sin archivo)
        loop {
            match child.try_wait() {
                Ok(Some(_status)) => break,
                Ok(None) => {
                    if !recording_started && output_path.is_file() {
                        recording_started = true;
                        if let Ok(mut guard) = inner_ref.lock() {
                            if guard.pid == Some(child_pid) {
                                guard.phase = RecordingPhase::Recording;
                                guard.started_at_ms = Some(now_epoch_ms());
                            }
                        }
                        emit_state(&app_clone, &inner_ref);
                    }
                    thread::sleep(Duration::from_millis(120));
                }
                Err(_) => break,
            }
        }

        if let Some(ref sock) = ipc_socket {
            let _ = fs::remove_file(sock);
        }

        let file_size = fs::metadata(&output_path).map(|m| m.len()).unwrap_or(0);

        if file_size == 0 {
            // El usuario canceló el diálogo del portal sin generar vídeo: volver a inactivo en silencio
            let _ = fs::remove_file(&output_path);
            let resume_replay = if let Ok(mut guard) = inner_ref.lock() {
                if guard.pid == Some(child_pid) {
                    guard.phase = RecordingPhase::Idle;
                    guard.mode = None;
                    guard.pid = None;
                    guard.backend = None;
                    guard.ipc_socket = None;
                    guard.output_path = None;
                    guard.started_at_ms = None;
                    guard.accumulated_ms = 0;
                }
                (guard.replay_enabled_pref && !guard.replay_active, guard.replay_duration_secs)
            } else {
                (false, 30)
            };
            emit_state(&app_clone, &inner_ref);
            if resume_replay.0 {
                thread::sleep(Duration::from_millis(250));
                let _ = start_replay_buffer_blocking(&app_clone, &inner_ref, resume_replay.1);
            }
            return;
        }

        let en = crate::is_english_lang(&app_clone);
        let final_path: PathBuf;
        let finished_is_gif: bool;
        let notice_msg: String;

        if is_gif {
            if let Ok(mut guard) = inner_ref.lock() {
                if guard.pid == Some(child_pid) {
                    guard.phase = RecordingPhase::Converting;
                    guard.pid = None;
                }
            }
            emit_state(&app_clone, &inner_ref);

            match convert_mp4_to_gif(&output_path, &final_gif_path) {
                Ok(()) => {
                    final_path = final_gif_path.clone();
                    finished_is_gif = true;
                    let fname = final_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("Klementine.gif");
                    notice_msg = if en {
                        format!("GIF saved: {fname}")
                    } else {
                        format!("GIF guardado: {fname}")
                    };
                }
                Err(err) => {
                    // Conservar MP4 si falló la conversión
                    let fallback_mp4 = rec_dir_clone.join(format!("Klementine_{stamp}.mp4"));
                    let _ = fs::rename(&output_path, &fallback_mp4);
                    final_path = if fallback_mp4.is_file() {
                        fallback_mp4
                    } else {
                        output_path.clone()
                    };
                    finished_is_gif = false;
                    notice_msg = err;
                }
            }
        } else {
            final_path = output_path.clone();
            finished_is_gif = false;
            let fname = final_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Klementine.mp4");
            notice_msg = if en {
                format!("Video saved: {fname}")
            } else {
                format!("Vídeo guardado: {fname}")
            };
        }

        let resume_replay = if let Ok(mut guard) = inner_ref.lock() {
            guard.phase = RecordingPhase::Idle;
            guard.mode = None;
            guard.pid = None;
            guard.backend = None;
            guard.ipc_socket = None;
            guard.output_path = None;
            guard.started_at_ms = None;
            guard.accumulated_ms = 0;
            guard.last_saved_path = Some(final_path.clone());
            (guard.replay_enabled_pref && !guard.replay_active, guard.replay_duration_secs)
        } else {
            (false, 30)
        };

        emit_state(&app_clone, &inner_ref);
        send_desktop_notification(
            if en {
                "Recording saved · Klementine"
            } else {
                "Grabación guardada · Klementine"
            },
            &notice_msg,
        );

        let _ = app_clone.emit(
            RECORDER_FINISHED_EVENT,
            RecorderFinishedEvent {
                path: final_path.to_string_lossy().into_owned(),
                dir: rec_dir_clone.to_string_lossy().into_owned(),
                is_gif: finished_is_gif,
                message: notice_msg,
            },
        );

        // Reanuda automáticamente el buffer pasivo de repetición al finalizar la grabación manual
        if resume_replay.0 {
            thread::sleep(Duration::from_millis(280));
            let _ = start_replay_buffer_blocking(&app_clone, &inner_ref, resume_replay.1);
        }
    });

    Ok(payload)
}

#[tauri::command]
pub async fn start_screen_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
    mode: RecordingMode,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    let app_for_task = app.clone();

    tauri::async_runtime::spawn_blocking(move || start_recording_internal(app_for_task, inner, mode))
        .await
        .map_err(|e| format!("Error iniciando la grabación: {e}"))?
}

pub fn start_recording_from_tray(
    app: AppHandle,
    state: &RecorderState,
    mode: RecordingMode,
) -> Result<RecorderStatusPayload, String> {
    start_recording_internal(app, Arc::clone(&state.inner), mode)
}

pub fn stop_recording_from_tray(state: &RecorderState) -> Result<RecorderStatusPayload, String> {
    stop_recording_blocking(&state.inner)
}

pub fn save_replay_clip_from_tray(
    app: AppHandle,
    state: &RecorderState,
) -> Result<RecorderStatusPayload, String> {
    save_replay_clip_blocking(&app, &state.inner)
}

fn start_replay_buffer_blocking(
    app: &AppHandle,
    inner: &Arc<Mutex<ActiveSession>>,
    duration_secs: u32,
) -> Result<RecorderStatusPayload, String> {
    let dur = sanitize_replay_duration_secs(duration_secs);
    let en = crate::is_english_lang(app);
    let caps = probe_recorder_capabilities();
    let backend = caps.gsr_backend.ok_or_else(|| {
        if en {
            "MISSING_COMPONENT:Install screen recording in Settings → My device to enable background replay."
                .to_string()
        } else {
            "MISSING_COMPONENT:Instala el grabador de pantalla en Ajustes → Mi equipo para activar la repetición en segundo plano."
                .to_string()
        }
    })?;

    let needs_restart = {
        let guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        if guard.phase != RecordingPhase::Idle {
            return Err(if en {
                "Stop the active recording before starting background replay.".to_string()
            } else {
                "Detén la grabación en curso antes de activar la repetición en segundo plano."
                    .to_string()
            });
        }
        if guard.replay_active {
            if sanitize_replay_duration_secs(guard.replay_duration_secs) == dur {
                return Ok(build_status_payload_with_caps(&guard, &caps));
            }
            true
        } else {
            false
        }
    };

    if needs_restart {
        let _ = stop_replay_buffer_blocking(app, inner);
        thread::sleep(Duration::from_millis(160));
    }

    let recordings_dir = PathBuf::from(&caps.recordings_dir);
    fs::create_dir_all(&recordings_dir)
        .map_err(|e| format!("No se pudo crear la carpeta de grabaciones: {e}"))?;

    // Garantiza que el directorio del token de sesión del portal exista para gpu-screen-recorder nativo
    if backend == GsrBackend::Native {
        let config_root = env::var("XDG_CONFIG_HOME")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| env::var("HOME").ok().map(|h| PathBuf::from(h).join(".config")));
        if let Some(cfg) = config_root {
            let _ = fs::create_dir_all(cfg.join("gpu-screen-recorder"));
        }
    }

    let gsr_args = build_gsr_replay_args(&recordings_dir, dur);
    let mut cmd = match backend {
        GsrBackend::Native => {
            let mut c = Command::new("gpu-screen-recorder");
            c.args(&gsr_args);
            c
        }
        GsrBackend::Flatpak => {
            let mut c = Command::new("flatpak");
            c.args([
                "run",
                "--command=gpu-screen-recorder",
                &format!("--filesystem={}:rw", recordings_dir.to_string_lossy()),
                GSR_FLATPAK_ID,
            ]);
            c.args(&gsr_args);
            c
        }
    };

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| {
            if en {
                format!("Could not start background replay: {e}")
            } else {
                format!("No se pudo iniciar la repetición en segundo plano: {e}")
            }
        })?;

    let child_pid = child.id();

    let payload = {
        let mut guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        guard.replay_active = true;
        guard.replay_saving = false;
        guard.replay_duration_secs = dur;
        guard.replay_pid = Some(child_pid);
        guard.replay_backend = Some(backend);
        guard.replay_dir = Some(recordings_dir.clone());
        guard.cached_caps = Some(caps.clone());
        build_status_payload_with_caps(&guard, &caps)
    };

    crate::sync_tray_recorder_state(app, false, true, dur);
    let _ = app.emit(RECORDER_STATE_EVENT, payload.clone());

    let inner_ref = Arc::clone(inner);
    let app_clone = app.clone();
    thread::spawn(move || {
        let _ = child.wait();
        if let Ok(mut guard) = inner_ref.lock() {
            if guard.replay_pid == Some(child_pid) {
                guard.replay_active = false;
                guard.replay_saving = false;
                guard.replay_pid = None;
                guard.replay_backend = None;
                guard.replay_dir = None;
            }
        }
        emit_state(&app_clone, &inner_ref);
    });

    Ok(payload)
}

#[tauri::command]
pub async fn set_passive_replay_config(
    app: AppHandle,
    state: State<'_, RecorderState>,
    enabled: bool,
    duration_secs: u32,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    let app_for_task = app.clone();
    let dur = sanitize_replay_duration_secs(duration_secs);

    tauri::async_runtime::spawn_blocking(move || {
        let phase = {
            let mut guard = inner
                .lock()
                .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
            guard.replay_enabled_pref = enabled;
            guard.replay_duration_secs = dur;
            guard.phase
        };

        if !enabled {
            return stop_replay_buffer_blocking(&app_for_task, &inner);
        }

        if phase != RecordingPhase::Idle {
            // Si hay grabación manual en curso, guardamos la preferencia y se reanudará sola al terminar
            emit_state(&app_for_task, &inner);
            let caps = probe_recorder_capabilities();
            let guard = inner
                .lock()
                .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
            return Ok(build_status_payload_with_caps(&guard, &caps));
        }

        start_replay_buffer_blocking(&app_for_task, &inner, dur)
    })
    .await
    .map_err(|e| format!("Error configurando la repetición en segundo plano: {e}"))?
}

#[tauri::command]
pub async fn start_replay_buffer(
    app: AppHandle,
    state: State<'_, RecorderState>,
    duration_secs: Option<u32>,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    let app_for_task = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let dur = {
            let mut guard = inner
                .lock()
                .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
            let resolved = sanitize_replay_duration_secs(
                duration_secs.unwrap_or(guard.replay_duration_secs),
            );
            guard.replay_enabled_pref = true;
            guard.replay_duration_secs = resolved;
            resolved
        };
        start_replay_buffer_blocking(&app_for_task, &inner, dur)
    })
    .await
    .map_err(|e| format!("Error iniciando repetición en segundo plano: {e}"))?
}

fn save_replay_clip_blocking(
    app: &AppHandle,
    inner: &Arc<Mutex<ActiveSession>>,
) -> Result<RecorderStatusPayload, String> {
    let en = crate::is_english_lang(app);
    let (pid, backend, rec_dir, cached_caps, replay_dur) = {
        let mut guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        if !guard.replay_active {
            return Err(if en {
                "Background replay is not active.".to_string()
            } else {
                "La repetición en segundo plano no está activa.".to_string()
            });
        }
        let pid = guard.replay_pid.ok_or_else(|| {
            if en {
                "The background replay process is no longer active.".to_string()
            } else {
                "El proceso de repetición ya no está activo.".to_string()
            }
        })?;
        let backend = guard.replay_backend.unwrap_or(GsrBackend::Native);
        let dir = guard
            .replay_dir
            .clone()
            .unwrap_or_else(resolve_recordings_dir);
        guard.replay_saving = true;
        (
            pid,
            backend,
            dir,
            guard.cached_caps.clone(),
            sanitize_replay_duration_secs(guard.replay_duration_secs),
        )
    };

    emit_state(app, inner);

    let before_files = snapshot_mp4_entries(&rec_dir);

    let signaled = if backend == GsrBackend::Flatpak {
        run_status_with_timeout(
            "pkill",
            &["-USR1", "-f", "gpu-screen-recorder"],
            Duration::from_secs(2),
        ) || send_signal(pid, "USR1")
    } else {
        send_signal(pid, "USR1")
    };

    let dur_label = format_replay_duration_label(replay_dur);

    if !signaled {
        if let Ok(mut guard) = inner.lock() {
            guard.replay_saving = false;
        }
        emit_state(app, inner);
        return Err(if en {
            format!("Could not save the {dur_label} clip.")
        } else {
            format!("No se pudo guardar el clip de {dur_label}.")
        });
    }

    // Espera breve hasta que el nuevo MP4 se escriba y estabilice en disco (máx ~4 s)
    let mut saved_clip: Option<PathBuf> = None;
    let mut last_candidate: Option<(PathBuf, u64)> = None;
    for _ in 0..32 {
        thread::sleep(Duration::from_millis(125));
        if let Some(found) = find_new_replay_clip(&rec_dir, &before_files) {
            let len = fs::metadata(&found).map(|m| m.len()).unwrap_or(0);
            if let Some((ref prev_path, prev_len)) = last_candidate {
                if *prev_path == found && len > 0 && len == prev_len {
                    saved_clip = Some(found);
                    break;
                }
            }
            last_candidate = Some((found, len));
        }
    }
    if saved_clip.is_none() {
        saved_clip = last_candidate.map(|(p, _)| p);
    }

    let caps = cached_caps.unwrap_or_else(probe_recorder_capabilities);
    let payload = {
        let mut guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        guard.replay_saving = false;
        if let Some(ref clip) = saved_clip {
            guard.last_saved_path = Some(clip.clone());
        }
        guard.cached_caps = Some(caps.clone());
        build_status_payload_with_caps(&guard, &caps)
    };

    emit_state(app, inner);

    if let Some(clip) = saved_clip {
        let file_name = clip
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("clip.mp4");
        let notice = if en {
            format!("Clip ({dur_label}) saved: {file_name}")
        } else {
            format!("Clip ({dur_label}) guardado: {file_name}")
        };
        send_desktop_notification(
            if en {
                "Clip saved · Klementine"
            } else {
                "Clip guardado · Klementine"
            },
            &notice,
        );
        let _ = app.emit(
            RECORDER_FINISHED_EVENT,
            RecorderFinishedEvent {
                path: clip.to_string_lossy().into_owned(),
                dir: rec_dir.to_string_lossy().into_owned(),
                is_gif: false,
                message: notice,
            },
        );
    }

    Ok(payload)
}

#[tauri::command]
pub async fn save_replay_clip(
    app: AppHandle,
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || save_replay_clip_blocking(&app_clone, &inner))
        .await
        .map_err(|e| format!("Error guardando clip: {e}"))?
}

#[tauri::command]
pub async fn stop_replay_buffer(
    app: AppHandle,
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(mut guard) = inner.lock() {
            guard.replay_enabled_pref = false;
        }
        stop_replay_buffer_blocking(&app_clone, &inner)
    })
    .await
    .map_err(|e| format!("Error deteniendo la repetición en segundo plano: {e}"))?
}

#[tauri::command]
pub async fn toggle_pause_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    let app_clone = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        // Leer socket/pid bajo lock breve y hacer el IPC/señal FUERA del mutex
        let (phase_before, sock_opt, pid_opt, cached_caps) = {
            let guard = inner
                .lock()
                .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
            if !matches!(guard.phase, RecordingPhase::Recording | RecordingPhase::Paused) {
                return Err("No hay ninguna grabación activa para pausar.".to_string());
            }
            (
                guard.phase,
                guard.ipc_socket.clone(),
                guard.pid,
                guard.cached_caps.clone(),
            )
        };

        let toggled = sock_opt
            .as_deref()
            .is_some_and(send_ipc_toggle_pause);

        if !toggled {
            if let Some(pid) = pid_opt {
                if !send_signal(pid, "USR2") {
                    let _ = send_signal(pid, "USR1");
                }
            }
        }

        let caps = cached_caps.unwrap_or_else(probe_recorder_capabilities);

        let payload = {
            let mut guard = inner
                .lock()
                .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
            let now = now_epoch_ms();
            if phase_before == RecordingPhase::Recording && guard.phase == RecordingPhase::Recording {
                if let Some(start) = guard.started_at_ms.take() {
                    guard.accumulated_ms =
                        guard.accumulated_ms.saturating_add(now.saturating_sub(start));
                }
                guard.phase = RecordingPhase::Paused;
            } else if phase_before == RecordingPhase::Paused && guard.phase == RecordingPhase::Paused {
                guard.started_at_ms = Some(now);
                guard.phase = RecordingPhase::Recording;
            }
            guard.cached_caps = Some(caps.clone());
            build_status_payload_with_caps(&guard, &caps)
        };

        let _ = app_clone.emit(RECORDER_STATE_EVENT, payload.clone());
        Ok(payload)
    })
    .await
    .map_err(|e| format!("Error al pausar o reanudar la grabación: {e}"))?
}

fn stop_recording_blocking(
    inner: &Arc<Mutex<ActiveSession>>,
) -> Result<RecorderStatusPayload, String> {
    let (pid_opt, backend_opt, cached_caps) = {
        let guard = inner
            .lock()
            .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        (guard.pid, guard.backend, guard.cached_caps.clone())
    };

    if let Some(pid) = pid_opt {
        // SIGINT para cierre limpio del contenedor MP4 (atom moov)
        let _ = send_signal(pid, "INT");

        if backend_opt == Some(GsrBackend::Flatpak) {
            let _ = run_status_with_timeout(
                "pkill",
                &["-INT", "-f", "gpu-screen-recorder"],
                Duration::from_secs(2),
            );
        }

        for _ in 0..60 {
            let is_still_running = inner
                .lock()
                .map(|g| g.pid == Some(pid))
                .unwrap_or(false);
            if !is_still_running {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    let caps = cached_caps.unwrap_or_else(probe_recorder_capabilities);
    let guard = inner
        .lock()
        .map_err(|_| "Estado del grabador bloqueado.".to_string())?;
    Ok(build_status_payload_with_caps(&guard, &caps))
}

#[tauri::command]
pub async fn stop_screen_recording(
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let inner = Arc::clone(&state.inner);
    tauri::async_runtime::spawn_blocking(move || stop_recording_blocking(&inner))
        .await
        .map_err(|_| "Error esperando el cierre limpio de la grabación.".to_string())?
}

#[tauri::command]
pub async fn launch_spectacle() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        if !command_exists("spectacle") {
            return Err("Spectacle no está instalado en este sistema.".to_string());
        }
        Command::new("spectacle")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("No se pudo abrir Spectacle: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("Error abriendo Spectacle: {e}"))?
}

#[tauri::command]
pub async fn open_recordings_folder() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = resolve_recordings_dir();
        fs::create_dir_all(&dir)
            .map_err(|e| format!("No se pudo preparar la carpeta de grabaciones: {e}"))?;
        open_path_with_system(&dir)
    })
    .await
    .map_err(|e| format!("Error abriendo carpeta de grabaciones: {e}"))?
}

#[tauri::command]
pub async fn open_recording_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let candidate = PathBuf::from(path.trim());
        if !candidate.is_file() {
            return Err("El archivo de grabación ya no existe en disco.".to_string());
        }
        let rec_dir = resolve_recordings_dir();
        let canon_dir = fs::canonicalize(&rec_dir).unwrap_or(rec_dir);
        let canon_file = fs::canonicalize(&candidate)
            .map_err(|_| "No se pudo verificar la ruta del archivo.".to_string())?;
        if !canon_file.starts_with(&canon_dir) {
            return Err("Por seguridad, solo se pueden abrir archivos de la carpeta de grabaciones de Klementine.".to_string());
        }
        open_path_with_system(&canon_file)
    })
    .await
    .map_err(|e| format!("Error abriendo el archivo de grabación: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_universal_mp4_h264_yuv420_limited_args() {
        let out = Path::new("/tmp/test.mp4");
        let args = build_gsr_args(RecordingMode::SoundMic, out, None);
        assert!(args.windows(2).any(|w| w == ["-w", "portal"]));
        assert!(args.windows(2).any(|w| w == ["-c", "mp4"]));
        assert!(args.windows(2).any(|w| w == ["-k", "h264"]));
        assert!(args.windows(2).any(|w| w == ["-pixfmt", "yuv420"]));
        assert!(args.windows(2).any(|w| w == ["-cr", "limited"]));
        assert!(args.windows(2).any(|w| w == ["-ac", "aac"]));
        assert!(args
            .windows(2)
            .any(|w| w == ["-a", "default_output|default_input"]));

        let video_only = build_gsr_args(RecordingMode::Video, out, None);
        assert!(!video_only.iter().any(|a| a == "-a"));
    }

    #[test]
    fn resolves_klementine_recordings_directory() {
        let dir = resolve_recordings_dir();
        assert_eq!(dir.file_name().and_then(|n| n.to_str()), Some("Klementine"));
    }

    #[test]
    fn builds_replay_buffer_args_for_all_supported_durations() {
        let dir = Path::new("/tmp/Klementine");
        for (input, expected_str, label) in [
            (30, "30", "30 s"),
            (180, "180", "3 min"),
            (300, "300", "5 min"),
            (0, "30", "30 s"),
            (15, "30", "30 s"),
            (150, "180", "3 min"),
            (600, "300", "5 min"),
        ] {
            let args = build_gsr_replay_args(dir, input);
            assert!(args.windows(2).any(|w| w == ["-w", "portal"]));
            assert!(args
                .windows(2)
                .any(|w| w == ["-restore-portal-session", "yes"]));
            assert!(
                args.windows(2).any(|w| w == ["-r", expected_str]),
                "expected -r {expected_str} for input {input}"
            );
            assert!(args.windows(2).any(|w| w == ["-o", "/tmp/Klementine"]));
            assert!(args.windows(2).any(|w| w == ["-c", "mp4"]));
            assert!(args.windows(2).any(|w| w == ["-k", "h264"]));
            assert_eq!(format_replay_duration_label(input), label);
        }
    }
}
