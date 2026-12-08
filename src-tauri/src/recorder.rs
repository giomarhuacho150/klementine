use crate::components::command_exists;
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
use std::time::{Duration, SystemTime, UNIX_EPOCH};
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
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn format_timestamp_filename() -> String {
    if let Ok(out) = Command::new("date").arg("+%Y%m%d_%H-%M-%S").output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                return s;
            }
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
    Command::new("flatpak")
        .args(["info", GSR_FLATPAK_ID])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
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
    if let Ok(out) = Command::new("xdg-user-dir")
        .arg("VIDEOS")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !raw.is_empty() {
                let base = PathBuf::from(&raw);
                if base.is_dir() {
                    return base.join("Klementine");
                }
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

fn build_status_payload(session: &ActiveSession) -> RecorderStatusPayload {
    let recordings_dir = resolve_recordings_dir();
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
        recordings_dir: recordings_dir.to_string_lossy().into_owned(),
        gsr_backend: detect_gsr_backend(),
        has_ffmpeg: command_exists("ffmpeg"),
        has_spectacle: command_exists("spectacle"),
    }
}

fn emit_state(app: &AppHandle, inner: &Arc<Mutex<ActiveSession>>) {
    if let Ok(guard) = inner.lock() {
        let payload = build_status_payload(&guard);
        let _ = app.emit(RECORDER_STATE_EVENT, payload);
    }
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
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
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
    Command::new("kill")
        .args([&format!("-{sig_name}"), &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn convert_mp4_to_gif(src_mp4: &Path, dst_gif: &Path) -> Result<(), String> {
    let filter = "fps=24,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5";
    let output = Command::new("ffmpeg")
        .args(["-y", "-v", "error", "-i"])
        .arg(src_mp4)
        .args(["-vf", filter])
        .arg(dst_gif)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("No se pudo ejecutar ffmpeg: {e}"))?;

    if output.status.success() && dst_gif.is_file() {
        let _ = fs::remove_file(src_mp4);
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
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
pub fn get_recorder_status(state: State<'_, RecorderState>) -> RecorderStatusPayload {
    let guard = state.inner.lock().expect("recorder mutex poisoned");
    build_status_payload(&guard)
}

#[tauri::command]
pub fn get_recorder_capabilities() -> RecorderCapabilities {
    RecorderCapabilities {
        gsr_backend: detect_gsr_backend(),
        has_ffmpeg: command_exists("ffmpeg"),
        has_spectacle: command_exists("spectacle"),
        recordings_dir: resolve_recordings_dir().to_string_lossy().into_owned(),
    }
}

#[tauri::command]
pub fn start_screen_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
    mode: RecordingMode,
) -> Result<RecorderStatusPayload, String> {
    let backend = detect_gsr_backend().ok_or_else(|| {
        "MISSING_COMPONENT:Falta gpu-screen-recorder para grabar pantalla. Instálalo en 1 clic desde Ajustes → Componentes."
            .to_string()
    })?;

    if mode == RecordingMode::Gif && !command_exists("ffmpeg") {
        return Err(
            "MISSING_COMPONENT:Falta ffmpeg para convertir grabaciones a GIF. Instálalo en 1 clic desde Ajustes → Componentes."
                .to_string(),
        );
    }

    let recordings_dir = resolve_recordings_dir();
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
        let sock = resolve_runtime_dir().join(format!("klementine-gsr-{}.sock", std::process::id()));
        let _ = fs::remove_file(&sock);
        Some(sock)
    } else {
        None
    };

    let gsr_args = build_gsr_args(mode, &output_path, ipc_socket.as_deref());

    {
        let guard = state.inner.lock().map_err(|_| "Estado del grabador bloqueado.".to_string())?;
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
        .map_err(|e| format!("No se pudo iniciar gpu-screen-recorder: {e}"))?;

    let child_pid = child.id();

    let payload = {
        let mut guard = state.inner.lock().map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        guard.phase = RecordingPhase::Selecting;
        guard.mode = Some(mode);
        guard.pid = Some(child_pid);
        guard.backend = Some(backend);
        guard.ipc_socket = ipc_socket.clone();
        guard.output_path = Some(output_path.clone());
        guard.started_at_ms = None;
        guard.accumulated_ms = 0;
        build_status_payload(&guard)
    };

    let _ = app.emit(RECORDER_STATE_EVENT, payload.clone());

    let inner_ref = Arc::clone(&state.inner);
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
            if let Ok(mut guard) = inner_ref.lock() {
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
            }
            emit_state(&app_clone, &inner_ref);
            return;
        }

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
                    notice_msg = format!(
                        "GIF guardado: {}",
                        final_path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("Klementine.gif")
                    );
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
            notice_msg = format!(
                "Vídeo guardado: {}",
                final_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("Klementine.mp4")
            );
        }

        if let Ok(mut guard) = inner_ref.lock() {
            guard.phase = RecordingPhase::Idle;
            guard.mode = None;
            guard.pid = None;
            guard.backend = None;
            guard.ipc_socket = None;
            guard.output_path = None;
            guard.started_at_ms = None;
            guard.accumulated_ms = 0;
            guard.last_saved_path = Some(final_path.clone());
        }

        emit_state(&app_clone, &inner_ref);
        send_desktop_notification("Grabación guardada · Klementine", &notice_msg);

        let _ = app_clone.emit(
            RECORDER_FINISHED_EVENT,
            RecorderFinishedEvent {
                path: final_path.to_string_lossy().into_owned(),
                dir: rec_dir_clone.to_string_lossy().into_owned(),
                is_gif: finished_is_gif,
                message: notice_msg,
            },
        );
    });

    Ok(payload)
}

#[tauri::command]
pub fn toggle_pause_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let payload = {
        let mut guard = state.inner.lock().map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        if !matches!(guard.phase, RecordingPhase::Recording | RecordingPhase::Paused) {
            return Err("No hay ninguna grabación activa para pausar.".to_string());
        }

        let toggled = if let Some(ref sock) = guard.ipc_socket {
            send_ipc_toggle_pause(sock)
        } else {
            false
        };

        if !toggled {
            if let Some(pid) = guard.pid {
                // En gpu-screen-recorder: SIGUSR2 alterna pausa/reanudación en grabación normal
                if !send_signal(pid, "USR2") {
                    let _ = send_signal(pid, "USR1");
                }
            }
        }

        let now = now_epoch_ms();
        if guard.phase == RecordingPhase::Recording {
            if let Some(start) = guard.started_at_ms.take() {
                guard.accumulated_ms = guard.accumulated_ms.saturating_add(now.saturating_sub(start));
            }
            guard.phase = RecordingPhase::Paused;
        } else {
            guard.started_at_ms = Some(now);
            guard.phase = RecordingPhase::Recording;
        }

        build_status_payload(&guard)
    };

    let _ = app.emit(RECORDER_STATE_EVENT, payload.clone());
    Ok(payload)
}

#[tauri::command]
pub async fn stop_screen_recording(
    state: State<'_, RecorderState>,
) -> Result<RecorderStatusPayload, String> {
    let (pid_opt, backend_opt) = {
        let guard = state.inner.lock().map_err(|_| "Estado del grabador bloqueado.".to_string())?;
        (guard.pid, guard.backend)
    };

    if let Some(pid) = pid_opt {
        let inner = Arc::clone(&state.inner);
        tauri::async_runtime::spawn_blocking(move || {
            // SIGINT para cierre limpio del contenedor MP4 (atom moov)
            let _ = send_signal(pid, "INT");

            if backend_opt == Some(GsrBackend::Flatpak) {
                let _ = Command::new("pkill")
                    .args(["-INT", "-f", "gpu-screen-recorder"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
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
        })
        .await
        .map_err(|_| "Error esperando el cierre limpio de la grabación.".to_string())?;
    }

    let guard = state.inner.lock().map_err(|_| "Estado del grabador bloqueado.".to_string())?;
    Ok(build_status_payload(&guard))
}

#[tauri::command]
pub fn launch_spectacle() -> Result<(), String> {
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
}

#[tauri::command]
pub fn open_recordings_folder() -> Result<(), String> {
    let dir = resolve_recordings_dir();
    fs::create_dir_all(&dir)
        .map_err(|e| format!("No se pudo preparar la carpeta de grabaciones: {e}"))?;
    open_path_with_system(&dir)
}

#[tauri::command]
pub fn open_recording_file(path: String) -> Result<(), String> {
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
}
