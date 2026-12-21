use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const DESKTOP_FILENAME: &str = "klementine.desktop";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutostartStatus {
    pub enabled: bool,
    pub start_minimized: bool,
    pub desktop_file_path: String,
}

fn resolve_config_dir() -> Result<PathBuf, String> {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    let home = std::env::var("HOME")
        .map_err(|_| "No se pudo determinar el directorio HOME del usuario.".to_string())?;
    let trimmed = home.trim();
    if trimmed.is_empty() {
        return Err("Variable HOME vacía.".to_string());
    }
    Ok(PathBuf::from(trimmed).join(".config"))
}

fn autostart_file_path() -> Result<PathBuf, String> {
    Ok(resolve_config_dir()?
        .join("autostart")
        .join(DESKTOP_FILENAME))
}

fn is_ephemeral_appimage_mount(path_str: &str) -> bool {
    path_str.starts_with("/tmp/.mount_") || path_str.contains("/.mount_Klemen")
}

/// Resuelve la ruta del ejecutable real: prioriza `APPIMAGE` si está definida y no vacía,
/// evita rutas efímeras de montaje FUSE (`/tmp/.mount_*`) y en caso contrario usa `current_exe`.
pub fn resolve_executable_path(
    appimage_env: Option<&str>,
    current_exe: Option<&Path>,
) -> Result<String, String> {
    if let Some(raw) = appimage_env {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !is_ephemeral_appimage_mount(trimmed) {
            return Ok(trimmed.to_string());
        }
    }

    if let Some(exe) = current_exe {
        let raw = exe.to_string_lossy();
        let cleaned = raw.strip_suffix(" (deleted)").unwrap_or(&raw).trim();
        if !cleaned.is_empty() && !is_ephemeral_appimage_mount(cleaned) {
            return Ok(cleaned.to_string());
        }
    }

    if let Ok(argv0) = std::env::var("ARGV0") {
        let trimmed = argv0.trim();
        if !trimmed.is_empty() && !is_ephemeral_appimage_mount(trimmed) {
            let p = Path::new(trimmed);
            if p.is_absolute() && p.is_file() {
                return Ok(trimmed.to_string());
            }
            if let Ok(owd) = std::env::var("OWD") {
                let candidate = Path::new(owd.trim()).join(p);
                if candidate.is_file() {
                    return Ok(candidate.to_string_lossy().to_string());
                }
            }
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let local_ai = Path::new(home.trim()).join(".local/bin/Klementine.AppImage");
        if local_ai.is_file() {
            return Ok(local_ai.to_string_lossy().to_string());
        }
    }

    Err("No se pudo determinar una ruta permanente del ejecutable de Klementine.".to_string())
}

fn format_exec_line(exec_path: &str, start_minimized: bool) -> String {
    let escaped = if exec_path.chars().any(char::is_whitespace) {
        format!("\"{}\"", exec_path.replace('"', "\\\""))
    } else {
        exec_path.to_string()
    };

    if start_minimized {
        format!("{escaped} --minimized")
    } else {
        escaped
    }
}

pub fn build_desktop_entry(exec_path: &str, start_minimized: bool) -> String {
    let exec_line = format_exec_line(exec_path, start_minimized);
    format!(
        "[Desktop Entry]\n\
Type=Application\n\
Version=1.0\n\
Name=Klementine\n\
Comment=Monitor y control de hardware para Linux\n\
Exec={exec_line}\n\
Icon=klementine\n\
Terminal=false\n\
Categories=Utility;System;\n\
StartupWMClass=klementine\n\
X-GNOME-Autostart-enabled=true\n\
X-KDE-autostart-phase=2\n\
StartupNotify=false\n"
    )
}

fn extract_exec_binary(exec_val: &str) -> Option<String> {
    let trimmed = exec_val.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(next_c) = chars.next() {
                    out.push(next_c);
                }
            } else if c == '"' {
                return Some(out);
            } else {
                out.push(c);
            }
        }
        return Some(out);
    }
    trimmed
        .split_whitespace()
        .next()
        .map(str::to_string)
        .filter(|s| !s.is_empty())
}

/// Analiza el contenido de un archivo `.desktop` devolviendo `(enabled, start_minimized)`.
pub fn parse_desktop_entry(content: &str) -> (bool, bool) {
    let mut enabled = true;
    let mut start_minimized = false;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(val) = line.strip_prefix("Hidden=") {
            if val.trim().eq_ignore_ascii_case("true") {
                enabled = false;
            }
        } else if let Some(val) = line.strip_prefix("X-GNOME-Autostart-enabled=") {
            if val.trim().eq_ignore_ascii_case("false") {
                enabled = false;
            }
        } else if let Some(val) = line.strip_prefix("Exec=") {
            if val
                .split_whitespace()
                .any(|token| token == "--minimized" || token == "--tray")
            {
                start_minimized = true;
            }
        }
    }

    (enabled, start_minimized)
}

fn parse_exec_binary_from_desktop(content: &str) -> Option<String> {
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if let Some(val) = line.strip_prefix("Exec=") {
            return extract_exec_binary(val);
        }
    }
    None
}

fn read_status_from_path(path: &Path) -> AutostartStatus {
    let path_str = path.to_string_lossy().to_string();
    match fs::read_to_string(path) {
        Ok(content) => {
            let (enabled, start_minimized) = parse_desktop_entry(&content);
            AutostartStatus {
                enabled,
                start_minimized: enabled && start_minimized,
                desktop_file_path: path_str,
            }
        }
        Err(_) => AutostartStatus {
            enabled: false,
            start_minimized: false,
            desktop_file_path: path_str,
        },
    }
}

fn write_autostart_at_path(
    path: &Path,
    exec_path: &str,
    enabled: bool,
    start_minimized: bool,
) -> Result<AutostartStatus, String> {
    if enabled {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("No se pudo crear la carpeta autostart: {e}"))?;
        }
        let content = build_desktop_entry(exec_path, start_minimized);
        fs::write(path, content)
            .map_err(|e| format!("No se pudo escribir {}: {e}", path.display()))?;
    } else if path.exists() {
        fs::remove_file(path)
            .map_err(|e| format!("No se pudo eliminar {}: {e}", path.display()))?;
    }

    Ok(read_status_from_path(path))
}

/// Si el inicio automático ya estaba habilitado pero el usuario movió o actualizó el `.AppImage`
/// (o tenía una ruta efímera `/tmp/.mount_*`), repara `Exec=` conservando `start_minimized`.
pub fn heal_autostart_at_path(path: &Path, current_real_exec: &str) -> bool {
    if current_real_exec.trim().is_empty() || is_ephemeral_appimage_mount(current_real_exec) {
        return false;
    }
    let Ok(content) = fs::read_to_string(path) else {
        return false;
    };
    let (enabled, start_minimized) = parse_desktop_entry(&content);
    if !enabled {
        return false;
    }
    let stored_bin = parse_exec_binary_from_desktop(&content).unwrap_or_default();
    let needs_heal = stored_bin.is_empty()
        || is_ephemeral_appimage_mount(&stored_bin)
        || (stored_bin != current_real_exec && !Path::new(&stored_bin).is_file())
        || !content.contains("X-KDE-autostart-phase=2");

    if needs_heal {
        return write_autostart_at_path(path, current_real_exec, true, start_minimized).is_ok();
    }
    false
}

pub fn sync_autostart_on_startup() {
    let Ok(path) = autostart_file_path() else {
        return;
    };
    if !path.is_file() {
        return;
    }
    let appimage_env = std::env::var("APPIMAGE").ok();
    let current_exe = std::env::current_exe().ok();
    if let Ok(exec_path) = resolve_executable_path(appimage_env.as_deref(), current_exe.as_deref())
    {
        let _ = heal_autostart_at_path(&path, &exec_path);
    }
}

#[tauri::command]
pub async fn get_autostart_status() -> Result<AutostartStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = autostart_file_path()?;
        Ok(read_status_from_path(&path))
    })
    .await
    .map_err(|e| format!("Error leyendo estado de inicio automático: {e}"))?
}

#[tauri::command]
pub async fn set_autostart(enabled: bool, start_minimized: bool) -> Result<AutostartStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = autostart_file_path()?;
        let appimage_env = std::env::var("APPIMAGE").ok();
        let current_exe = std::env::current_exe().ok();
        let exec_path = if enabled {
            resolve_executable_path(appimage_env.as_deref(), current_exe.as_deref())?
        } else {
            String::new()
        };

        write_autostart_at_path(&path, &exec_path, enabled, start_minimized)
    })
    .await
    .map_err(|e| format!("Error actualizando inicio automático: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_desktop_entry_without_minimized() {
        let entry = build_desktop_entry("/usr/bin/klementine", false);
        assert!(entry.contains("[Desktop Entry]"));
        assert!(entry.contains("Name=Klementine"));
        assert!(entry.contains("Exec=/usr/bin/klementine\n"));
        assert!(!entry.contains("--minimized"));
        assert!(entry.contains("X-GNOME-Autostart-enabled=true"));
        assert!(entry.contains("X-KDE-autostart-phase=2"));

        let (enabled, minimized) = parse_desktop_entry(&entry);
        assert!(enabled);
        assert!(!minimized);
    }

    #[test]
    fn generates_and_parses_desktop_entry_with_minimized_or_tray_flag() {
        let entry = build_desktop_entry("/opt/Klementine/klementine", true);
        assert!(entry.contains("Exec=/opt/Klementine/klementine --minimized\n"));

        let (enabled, minimized) = parse_desktop_entry(&entry);
        assert!(enabled);
        assert!(minimized);

        let tray_entry = "[Desktop Entry]\nType=Application\nExec=/usr/bin/klementine --tray\n";
        let (tray_enabled, tray_min) = parse_desktop_entry(tray_entry);
        assert!(tray_enabled);
        assert!(tray_min);
    }

    #[test]
    fn prioritizes_appimage_and_rejects_ephemeral_fuse_mount() {
        let current = Path::new("/tmp/.mount_KlemXYZ/usr/bin/klementine");
        let resolved = resolve_executable_path(
            Some("/opt/apps/Klementine-1.3.0.AppImage"),
            Some(current),
        )
        .expect("should resolve APPIMAGE path");

        assert_eq!(resolved, "/opt/apps/Klementine-1.3.0.AppImage");

        let entry = build_desktop_entry(&resolved, true);
        assert!(entry.contains("Exec=/opt/apps/Klementine-1.3.0.AppImage --minimized\n"));
    }

    #[test]
    fn falls_back_to_current_exe_when_appimage_missing_or_empty() {
        let current = Path::new("/usr/local/bin/klementine");
        let from_none = resolve_executable_path(None, Some(current)).unwrap();
        let from_empty = resolve_executable_path(Some("   "), Some(current)).unwrap();

        assert_eq!(from_none, "/usr/local/bin/klementine");
        assert_eq!(from_empty, "/usr/local/bin/klementine");
    }

    #[test]
    fn quotes_exec_path_containing_spaces_and_heals_broken_paths() {
        let entry = build_desktop_entry("/opt/My Apps/Klementine.AppImage", true);
        assert!(entry.contains("Exec=\"/opt/My Apps/Klementine.AppImage\" --minimized\n"));
        let (enabled, minimized) = parse_desktop_entry(&entry);
        assert!(enabled);
        assert!(minimized);

        let tmp_dir = std::env::temp_dir().join(format!(
            "klementine-autostart-heal-test-{}",
            std::process::id()
        ));
        let desktop_path = tmp_dir.join("autostart").join(DESKTOP_FILENAME);
        let _ = write_autostart_at_path(
            &desktop_path,
            "/tmp/.mount_KlemenOLD/usr/bin/klementine",
            true,
            true,
        )
        .unwrap();

        assert!(heal_autostart_at_path(
            &desktop_path,
            "/home/user/Applications/Klementine.AppImage"
        ));
        let healed_content = fs::read_to_string(&desktop_path).unwrap();
        assert!(
            healed_content
                .contains("Exec=/home/user/Applications/Klementine.AppImage --minimized\n")
        );
        let (_, still_min) = parse_desktop_entry(&healed_content);
        assert!(still_min);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn writes_updates_and_removes_desktop_file() {
        let tmp_dir =
            std::env::temp_dir().join(format!("klementine-autostart-test-{}", std::process::id()));
        let desktop_path = tmp_dir.join("autostart").join(DESKTOP_FILENAME);

        let initial = read_status_from_path(&desktop_path);
        assert!(!initial.enabled);
        assert!(!initial.start_minimized);

        let created =
            write_autostart_at_path(&desktop_path, "/opt/apps/Klementine.AppImage", true, false)
                .unwrap();
        assert!(created.enabled);
        assert!(!created.start_minimized);
        assert!(desktop_path.is_file());

        let updated =
            write_autostart_at_path(&desktop_path, "/opt/apps/Klementine.AppImage", true, true)
                .unwrap();
        assert!(updated.enabled);
        assert!(updated.start_minimized);

        let disabled = write_autostart_at_path(&desktop_path, "", false, false).unwrap();
        assert!(!disabled.enabled);
        assert!(!disabled.start_minimized);
        assert!(!desktop_path.exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
