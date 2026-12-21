use crate::app_rules::{AppProfileRule, PersistedUserPreset};
use crate::fan_arbiter::FanCurveConfig;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

const UI_STATE_DIR: &str = "klementine";
const UI_STATE_FILENAME: &str = "ui-state.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWidgetPlacement {
    pub visible: bool,
    pub x_pct: f64,
    pub y_pct: f64,
    pub scale: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPortadaLayout {
    pub customized: bool,
    pub snap_sound_enabled: bool,
    pub order: Vec<String>,
    pub widgets: HashMap<String, PersistedWidgetPlacement>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWallpaperState {
    /// `"default"` para el fondo integrado o ruta exacta del archivo de imagen elegido.
    pub selected: String,
    #[serde(default)]
    pub selected_name: Option<String>,
    #[serde(default)]
    pub folder_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedAppearanceState {
    #[serde(default = "default_appearance_mode")]
    pub appearance_mode: String,
    #[serde(default = "default_adaptive_color_intensity")]
    pub adaptive_color_intensity: String,
    #[serde(default = "default_window_transparency")]
    pub window_transparency: String,
    #[serde(default)]
    pub minimize_to_tray_on_close: bool,
    #[serde(default)]
    pub surface_style: Option<String>,
    #[serde(default)]
    pub glass_opacity: Option<u8>,
    #[serde(default)]
    pub ambient_tint: Option<u8>,
    #[serde(default)]
    pub border_glow: Option<bool>,
    #[serde(default = "default_wallpaper_position_y")]
    pub wallpaper_position_y: u8,
    #[serde(default = "default_pill_pinned")]
    pub pill_pinned: bool,
}

fn default_wallpaper_position_y() -> u8 {
    28
}

fn default_pill_pinned() -> bool {
    true
}

fn default_appearance_mode() -> String {
    "adaptive".to_string()
}

fn default_adaptive_color_intensity() -> String {
    "vivid".to_string()
}

fn default_window_transparency() -> String {
    "ambient".to_string()
}

fn default_replay_duration_secs() -> u32 {
    30
}

fn default_language() -> String {
    "auto".to_string()
}

pub fn sanitize_replay_duration_secs(secs: u32) -> u32 {
    match secs {
        30 | 180 | 300 => secs,
        0..=105 => 30,
        106..=240 => 180,
        _ => 300,
    }
}

pub fn sanitize_language_pref(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "es" => "es".to_string(),
        "en" => "en".to_string(),
        _ => "auto".to_string(),
    }
}

fn deserialize_replay_duration_secs<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Option::<u32>::deserialize(deserializer)?;
    Ok(raw
        .map(sanitize_replay_duration_secs)
        .unwrap_or_else(default_replay_duration_secs))
}

fn deserialize_language<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Option::<String>::deserialize(deserializer)?;
    Ok(raw
        .as_deref()
        .map(sanitize_language_pref)
        .unwrap_or_else(default_language))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    #[serde(default = "default_version")]
    pub version: u32,
    pub wallpaper: PersistedWallpaperState,
    pub appearance: PersistedAppearanceState,
    pub portada_layout: PersistedPortadaLayout,
    #[serde(default)]
    pub fan_curve: Option<FanCurveConfig>,
    #[serde(default)]
    pub auto_battery_saver: bool,
    #[serde(default)]
    pub app_profile_rules: Vec<AppProfileRule>,
    #[serde(default)]
    pub user_presets: Vec<PersistedUserPreset>,
    #[serde(default)]
    pub replay_enabled: bool,
    #[serde(
        default = "default_replay_duration_secs",
        deserialize_with = "deserialize_replay_duration_secs"
    )]
    pub replay_duration_secs: u32,
    #[serde(default = "default_language", deserialize_with = "deserialize_language")]
    pub language: String,
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            version: default_version(),
            wallpaper: PersistedWallpaperState {
                selected: "default".to_string(),
                selected_name: None,
                folder_path: None,
            },
            appearance: PersistedAppearanceState {
                appearance_mode: default_appearance_mode(),
                adaptive_color_intensity: default_adaptive_color_intensity(),
                window_transparency: default_window_transparency(),
                minimize_to_tray_on_close: false,
                surface_style: None,
                glass_opacity: None,
                ambient_tint: None,
                border_glow: None,
                wallpaper_position_y: default_wallpaper_position_y(),
                pill_pinned: default_pill_pinned(),
            },
            portada_layout: PersistedPortadaLayout {
                customized: false,
                snap_sound_enabled: true,
                order: Vec::new(),
                widgets: HashMap::new(),
            },
            fan_curve: None,
            auto_battery_saver: false,
            app_profile_rules: Vec::new(),
            user_presets: Vec::new(),
            replay_enabled: false,
            replay_duration_secs: default_replay_duration_secs(),
            language: default_language(),
        }
    }
}

fn default_version() -> u32 {
    1
}

fn io_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn tmp_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    SEQ.fetch_add(1, Ordering::Relaxed)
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

pub fn resolve_ui_state_path() -> Result<PathBuf, String> {
    Ok(resolve_config_dir()?
        .join(UI_STATE_DIR)
        .join(UI_STATE_FILENAME))
}

pub fn read_ui_state_from_path(path: &Path) -> Result<Option<UiState>, String> {
    if !path.is_file() {
        return Ok(None);
    }

    let raw = fs::read_to_string(path)
        .map_err(|e| format!("No se pudo leer {}: {e}", path.display()))?;
    if raw.trim().is_empty() {
        return Ok(None);
    }

    match serde_json::from_str::<UiState>(&raw) {
        Ok(state) => Ok(Some(state)),
        Err(_) => Ok(None),
    }
}

pub fn write_ui_state_atomic(path: &Path, state: &UiState) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Ruta de configuración sin directorio padre.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("No se pudo crear la carpeta de configuración: {e}"))?;

    let serialized = serde_json::to_vec_pretty(state)
        .map_err(|e| format!("No se pudo serializar el estado de interfaz: {e}"))?;

    let tmp_name = format!(
        ".{}.tmp.{}.{}",
        UI_STATE_FILENAME,
        std::process::id(),
        tmp_seq()
    );
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> Result<(), String> {
        let mut file = fs::File::create(&tmp_path)
            .map_err(|e| format!("No se pudo crear archivo temporal de estado: {e}"))?;
        file.write_all(&serialized)
            .map_err(|e| format!("No se pudo escribir archivo temporal de estado: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("No se pudo sincronizar archivo temporal de estado: {e}"))?;
        drop(file);
        fs::rename(&tmp_path, path)
            .map_err(|e| format!("No se pudo guardar {} de forma atómica: {e}", path.display()))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }

    write_res
}

pub fn load_ui_state_sync() -> Option<UiState> {
    let _guard = io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_ui_state_path().ok()?;
    read_ui_state_from_path(&path).ok().flatten()
}

pub fn load_persisted_fan_curve_config() -> Option<FanCurveConfig> {
    let _guard = io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_ui_state_path().ok()?;
    read_ui_state_from_path(&path)
        .ok()
        .flatten()
        .and_then(|s| s.fan_curve)
}

pub fn persist_fan_curve_config(config: &FanCurveConfig) -> Result<(), String> {
    let _guard = io_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_ui_state_path()?;
    let mut current = read_ui_state_from_path(&path)?.unwrap_or_default();
    current.fan_curve = Some(config.clone());
    write_ui_state_atomic(&path, &current)
}

#[tauri::command]
pub async fn load_ui_state() -> Result<Option<UiState>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _guard = io_lock().lock().unwrap_or_else(|e| e.into_inner());
        let path = resolve_ui_state_path()?;
        read_ui_state_from_path(&path)
    })
    .await
    .map_err(|e| format!("Error leyendo estado de interfaz: {e}"))?
}

#[tauri::command]
pub async fn save_ui_state(app: tauri::AppHandle, mut state: UiState) -> Result<(), String> {
    state.replay_duration_secs = sanitize_replay_duration_secs(state.replay_duration_secs);
    state.language = sanitize_language_pref(&state.language);
    let state_for_runtime = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = io_lock().lock().unwrap_or_else(|e| e.into_inner());
        let path = resolve_ui_state_path()?;
        if state.fan_curve.is_none() {
            if let Ok(Some(existing)) = read_ui_state_from_path(&path) {
                state.fan_curve = existing.fan_curve;
            }
        }
        write_ui_state_atomic(&path, &state)
    })
    .await
    .map_err(|e| format!("Error guardando estado de interfaz: {e}"))??;

    crate::sync_runtime_from_ui_state(&app, &state_for_runtime);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_state(selected: &str) -> UiState {
        let mut widgets = HashMap::new();
        widgets.insert(
            "cpu".to_string(),
            PersistedWidgetPlacement {
                visible: true,
                x_pct: 1.0,
                y_pct: 0.14,
                scale: 1.05,
            },
        );
        widgets.insert(
            "clock".to_string(),
            PersistedWidgetPlacement {
                visible: true,
                x_pct: 0.0,
                y_pct: 0.03,
                scale: 1.0,
            },
        );

        UiState {
            version: 1,
            wallpaper: PersistedWallpaperState {
                selected: selected.to_string(),
                selected_name: Some("sunset.jpg".to_string()),
                folder_path: Some("/home/user/Wallpapers".to_string()),
            },
            appearance: PersistedAppearanceState {
                appearance_mode: "adaptive".to_string(),
                adaptive_color_intensity: "vivid".to_string(),
                window_transparency: "solid".to_string(),
                minimize_to_tray_on_close: true,
                surface_style: Some("smoked".to_string()),
                glass_opacity: Some(54),
                ambient_tint: Some(65),
                border_glow: Some(true),
                wallpaper_position_y: 28,
                pill_pinned: true,
            },
            portada_layout: PersistedPortadaLayout {
                customized: true,
                snap_sound_enabled: false,
                order: vec![
                    "cpu".to_string(),
                    "gpu".to_string(),
                    "fans".to_string(),
                    "system".to_string(),
                    "clock".to_string(),
                ],
                widgets,
            },
            fan_curve: None,
            auto_battery_saver: false,
            app_profile_rules: Vec::new(),
            user_presets: Vec::new(),
            replay_enabled: true,
            replay_duration_secs: 180,
            language: "en".to_string(),
        }
    }

    #[test]
    fn writes_and_reads_ui_state_atomically_without_leaving_temp_files() {
        let dir = std::env::temp_dir().join(format!(
            "klementine-ui-state-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let target = dir.join(UI_STATE_FILENAME);

        assert_eq!(read_ui_state_from_path(&target).unwrap(), None);

        let first = sample_state("/home/user/Wallpapers/sunset.jpg");
        write_ui_state_atomic(&target, &first).expect("write first state");
        assert_eq!(read_ui_state_from_path(&target).unwrap(), Some(first));

        let second = sample_state("default");
        write_ui_state_atomic(&target, &second).expect("overwrite atomically");
        assert_eq!(read_ui_state_from_path(&target).unwrap(), Some(second));

        let remaining_entries: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(remaining_entries, vec![UI_STATE_FILENAME.to_string()]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tolerates_corrupt_or_empty_ui_state_file() {
        let dir = std::env::temp_dir().join(format!(
            "klementine-ui-state-corrupt-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join(UI_STATE_FILENAME);

        fs::write(&target, "{ not valid json").unwrap();
        assert_eq!(read_ui_state_from_path(&target).unwrap(), None);

        fs::write(&target, "   \n").unwrap();
        assert_eq!(read_ui_state_from_path(&target).unwrap(), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn loads_legacy_pass2_ui_state_without_new_glass_fields() {
        let dir = std::env::temp_dir().join(format!(
            "klementine-ui-state-legacy-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join(UI_STATE_FILENAME);

        let legacy_json = r#"{
            "version": 1,
            "wallpaper": {
                "selected": "default",
                "selectedName": null,
                "folderPath": null
            },
            "appearance": {
                "appearanceMode": "adaptive",
                "adaptiveColorIntensity": "subtle",
                "windowTransparency": "solid",
                "minimizeToTrayOnClose": true
            },
            "portadaLayout": {
                "customized": false,
                "snapSoundEnabled": true,
                "order": ["cpu", "gpu", "fans", "system", "clock"],
                "widgets": {
                    "cpu": { "visible": true, "xPct": 1.0, "yPct": 0.04, "scale": 1.0 }
                }
            }
        }"#;

        fs::write(&target, legacy_json).unwrap();
        let loaded = read_ui_state_from_path(&target)
            .expect("read legacy")
            .expect("parsed legacy ui state");

        assert_eq!(loaded.appearance.appearance_mode, "adaptive");
        assert_eq!(loaded.appearance.adaptive_color_intensity, "subtle");
        assert_eq!(loaded.appearance.window_transparency, "solid");
        assert!(loaded.appearance.minimize_to_tray_on_close);
        assert_eq!(loaded.appearance.surface_style, None);
        assert_eq!(loaded.appearance.glass_opacity, None);
        assert_eq!(loaded.appearance.ambient_tint, None);
        assert_eq!(loaded.appearance.border_glow, None);
        assert_eq!(loaded.appearance.wallpaper_position_y, 28);
        assert!(loaded.appearance.pill_pinned);
        assert!(!loaded.auto_battery_saver);
        assert!(loaded.app_profile_rules.is_empty());
        assert!(loaded.user_presets.is_empty());
        assert!(!loaded.replay_enabled);
        assert_eq!(loaded.replay_duration_secs, 30);
        assert_eq!(loaded.language, "auto");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deserializes_and_clamps_replay_and_language_fields() {
        let json_valid = r#"{
            "version": 1,
            "wallpaper": { "selected": "default", "selectedName": null, "folderPath": null },
            "appearance": { "appearanceMode": "dark" },
            "portadaLayout": { "customized": false, "snapSoundEnabled": true, "order": [], "widgets": {} },
            "replayEnabled": true,
            "replayDurationSecs": 300,
            "language": "en"
        }"#;
        let parsed: UiState = serde_json::from_str(json_valid).expect("valid v1.3 ui state");
        assert!(parsed.replay_enabled);
        assert_eq!(parsed.replay_duration_secs, 300);
        assert_eq!(parsed.language, "en");

        let json_invalid = r#"{
            "version": 1,
            "wallpaper": { "selected": "default", "selectedName": null, "folderPath": null },
            "appearance": { "appearanceMode": "dark" },
            "portadaLayout": { "customized": false, "snapSoundEnabled": true, "order": [], "widgets": {} },
            "replayEnabled": true,
            "replayDurationSecs": 999,
            "language": "fr"
        }"#;
        let clamped: UiState = serde_json::from_str(json_invalid).expect("clamped ui state");
        assert!(clamped.replay_enabled);
        assert_eq!(clamped.replay_duration_secs, 300);
        assert_eq!(clamped.language, "auto");

        assert_eq!(sanitize_replay_duration_secs(0), 30);
        assert_eq!(sanitize_replay_duration_secs(30), 30);
        assert_eq!(sanitize_replay_duration_secs(120), 180);
        assert_eq!(sanitize_replay_duration_secs(180), 180);
        assert_eq!(sanitize_replay_duration_secs(280), 300);
        assert_eq!(sanitize_replay_duration_secs(300), 300);
    }
}
