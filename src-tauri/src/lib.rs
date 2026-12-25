mod app_rules;
mod audio;
mod autostart;
mod components;
mod diagnostics;
mod fan_arbiter;
mod feedback;
mod hardware;
mod media;
mod metrics;
mod profile;
mod recorder;
mod running_apps;
mod ui_state;
mod updater;
mod wallpapers;

use app_rules::{
    resolve_preset_by_id, AppProfileEngine, AppProfileRule, AppRuleAction, AppRuleChangedEvent,
    PersistedUserPreset, SavedPreRuleState,
};
use audio::{get_audio_status, set_audio_volume, set_default_audio_sink, toggle_audio_mute};
use autostart::{get_autostart_status, set_autostart, sync_autostart_on_startup};
use components::{
    get_components_status, install_hardware_helper, install_linuwu_sense,
    install_screen_recorder_stack, install_system_curl,
};
use diagnostics::run_deep_diagnostic;
use fan_arbiter::{
    apply_arbiter_mode_blocking, cancel_fan_preview, emit_fan_arbiter_update,
    get_fan_arbiter_state, is_arbiter_in_curve_mode, is_fan_shutdown_requested, preview_fan_speed,
    request_fan_shutdown, save_fan_curve_config, set_fan_arbiter_mode, step_user_curve_blocking,
    teardown_fan_control_on_exit_blocking, with_curve_write_gate, FanArbiterMode, ManualFanPreset,
};
use feedback::submit_feedback;
use hardware::{
    apply_cpu_limit_blocking, apply_manual_fans_blocking, apply_power_mode_blocking,
    apply_safe_auto_fans_blocking, apply_watchdog_floor_blocking, can_run_noninteractive_helper,
    detect_ac_online, detect_fan_backend, generate_hardware_support_report, get_hardware_state,
    maybe_step_software_auto_curve_blocking, read_hardware_state, read_quick_cpu_temp_c,
    resolve_acer_sense_dir, set_battery_limiter, set_cpu_limit, set_fan_speeds, set_max_fan,
    set_power_mode, shared_thermal_watchdog, AcPowerAutoSwitcher, AcSwitchAction, FanModeId,
    HardwareState, PowerModeId, SavedFanTarget, WatchdogAction,
};
use media::{get_media_status, media_control, MediaState};
use metrics::{
    get_system_metrics, read_fans_rpm, read_quick_dgpu_temp_if_awake, record_session_temp_sample,
    reset_session_temp_peaks, MetricsState,
};
use profile::{collect_system_profile, get_system_diagnostics, get_system_profile, open_external_url};
use recorder::{
    format_replay_duration_label, get_recorder_capabilities, get_recorder_status, launch_spectacle,
    open_recording_file, open_recordings_folder, sanitize_replay_duration_secs, save_replay_clip,
    save_replay_clip_from_tray, set_passive_replay_config, start_recording_from_tray,
    start_replay_buffer, start_screen_recording, stop_recording_from_tray, stop_replay_buffer,
    stop_screen_recording, toggle_pause_recording, RecorderState, RecordingMode,
};
use running_apps::{close_running_app, get_running_apps, RunningAppsState};
use serde::Serialize;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size, State,
};
use ui_state::{load_ui_state, load_ui_state_sync, save_ui_state, UiState};
use updater::{check_for_updates, install_app_update, restart_application};
use wallpapers::{extract_image_dominant_color, get_wallpaper_thumbnail, list_local_images};

const TRAY_ID: &str = "klementine-tray";
const MINI_PILL_MIN_WIDTH: f64 = 310.0;
const MINI_PILL_MIN_HEIGHT: f64 = 54.0;
const MINI_PILL_WIDTH: f64 = 416.0;
const MINI_PILL_HEIGHT: f64 = 58.0;
const MINI_PILL_MAX_WIDTH: f64 = 560.0;
const MINI_PILL_MAX_HEIGHT: f64 = 480.0;
const NORMAL_MIN_WIDTH: f64 = 980.0;
const NORMAL_MIN_HEIGHT: f64 = 660.0;
const NORMAL_DEFAULT_WIDTH: f64 = 1160.0;
const NORMAL_DEFAULT_HEIGHT: f64 = 680.0;
const SHOW_WINDOW_DEBOUNCE_MS: u64 = 240;
const QUIT_TEARDOWN_TIMEOUT: Duration = Duration::from_millis(1600);
const QUIT_FAN_RESTORE_TIMEOUT: Duration = Duration::from_millis(1200);
const QUIT_RECORDER_TIMEOUT: Duration = Duration::from_millis(1000);
const QUIT_FORCE_EXIT_GRACE_MS: u64 = 900;

/// Determina si `WindowEvent::CloseRequested` debe interceptar el cierre para ocultar a la bandeja.
/// Si `is_quitting` es `true`, jamás intercepta el cierre real ni re-oculta la ventana.
pub fn should_intercept_close_to_tray(minimize_to_tray_on_close: bool, is_quitting: bool) -> bool {
    minimize_to_tray_on_close && !is_quitting
}

/// Marca atómicamente el inicio del apagado de la aplicación. Devuelve `true` únicamente en la
/// primera transición `false -> true`, garantizando idempotencia ante múltiples señales de salida.
pub fn try_mark_quitting(is_quitting: &AtomicBool) -> bool {
    is_quitting
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}

pub fn should_start_minimized_from_args<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|arg| {
        let s = arg.as_ref().trim();
        s == "--minimized" || s == "--tray"
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppLang {
    Es = 0,
    En = 1,
}

impl AppLang {
    pub fn as_code(self) -> &'static str {
        match self {
            Self::Es => "es",
            Self::En => "en",
        }
    }

    fn from_u8(v: u8) -> Self {
        if v == 1 {
            Self::En
        } else {
            Self::Es
        }
    }
}

pub fn resolve_system_lang_from_env(
    lc_all: Option<&str>,
    lc_messages: Option<&str>,
    lang: Option<&str>,
) -> AppLang {
    for candidate in [lc_all, lc_messages, lang].into_iter().flatten() {
        let trimmed = candidate.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("c")
            || trimmed.eq_ignore_ascii_case("posix")
            || trimmed.to_ascii_lowercase().starts_with("c.")
        {
            continue;
        }
        if trimmed.to_ascii_lowercase().starts_with("es") {
            return AppLang::Es;
        }
        return AppLang::En;
    }
    AppLang::En
}

pub fn resolve_system_lang() -> AppLang {
    let lc_all = std::env::var("LC_ALL").ok();
    let lc_messages = std::env::var("LC_MESSAGES").ok();
    let lang = std::env::var("LANG").ok();
    resolve_system_lang_from_env(
        lc_all.as_deref(),
        lc_messages.as_deref(),
        lang.as_deref(),
    )
}

pub fn resolve_app_lang(pref: &str) -> AppLang {
    match pref.trim().to_ascii_lowercase().as_str() {
        "es" => AppLang::Es,
        "en" => AppLang::En,
        _ => resolve_system_lang(),
    }
}

pub(crate) fn is_english_lang(app: &AppHandle) -> bool {
    let state = app.state::<AppRuntimeState>();
    AppLang::from_u8(state.app_lang.load(Ordering::Relaxed)) == AppLang::En
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayStrings {
    pub open_app: &'static str,
    pub hide_to_tray: &'static str,
    pub pill_enter: &'static str,
    pub pill_exit: &'static str,
    pub mode_quiet: &'static str,
    pub mode_balanced: &'static str,
    pub mode_turbo: &'static str,
    pub battery_limit: &'static str,
    pub fan_auto: &'static str,
    pub fan_max: &'static str,
    pub record_start: &'static str,
    pub record_stop: &'static str,
    pub quit: &'static str,
    pub paused: &'static str,
}

pub fn tray_strings(lang: AppLang) -> TrayStrings {
    match lang {
        AppLang::Es => TrayStrings {
            open_app: "Abrir Klementine",
            hide_to_tray: "Ocultar a la bandeja",
            pill_enter: "Modo Píldora",
            pill_exit: "Salir de Modo Píldora",
            mode_quiet: "Silencio",
            mode_balanced: "Equilibrado",
            mode_turbo: "Turbo",
            battery_limit: "Batería 80%",
            fan_auto: "Ventiladores: Auto",
            fan_max: "Max Fan (100%)",
            record_start: "Grabar pantalla",
            record_stop: "Detener grabación",
            quit: "Salir",
            paused: "En pausa",
        },
        AppLang::En => TrayStrings {
            open_app: "Open Klementine",
            hide_to_tray: "Hide to tray",
            pill_enter: "Pill mode",
            pill_exit: "Exit Pill mode",
            mode_quiet: "Quiet",
            mode_balanced: "Balanced",
            mode_turbo: "Turbo",
            battery_limit: "Battery 80%",
            fan_auto: "Fans: Auto",
            fan_max: "Max Fan (100%)",
            record_start: "Record screen",
            record_stop: "Stop recording",
            quit: "Quit",
            paused: "Paused",
        },
    }
}

pub fn power_mode_label(mode: PowerModeId, lang: AppLang) -> &'static str {
    let s = tray_strings(lang);
    match mode {
        PowerModeId::Quiet => s.mode_quiet,
        PowerModeId::Balanced => s.mode_balanced,
        PowerModeId::Turbo => s.mode_turbo,
    }
}

pub fn tray_save_clip_label(lang: AppLang, duration_secs: u32) -> String {
    let dur = format_replay_duration_label(duration_secs);
    match lang {
        AppLang::Es => format!("Guardar clip ({dur})"),
        AppLang::En => format!("Save clip ({dur})"),
    }
}

pub fn tray_show_hide_label_for(window_visible: bool, lang: AppLang) -> &'static str {
    let s = tray_strings(lang);
    if window_visible {
        s.hide_to_tray
    } else {
        s.open_app
    }
}

pub fn tray_show_hide_label(window_visible: bool) -> &'static str {
    tray_show_hide_label_for(window_visible, AppLang::Es)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SavedWindowGeometry {
    maximized: bool,
    size: Option<PhysicalSize<u32>>,
    position: Option<PhysicalPosition<i32>>,
}

#[derive(Debug, Clone, PartialEq)]
enum RestoreGeometryPlan {
    MaximizedDefault { width: f64, height: f64 },
    RestoredPhysical {
        size: PhysicalSize<u32>,
        position: Option<PhysicalPosition<i32>>,
    },
    RestoredDefault {
        width: f64,
        height: f64,
        position: Option<PhysicalPosition<i32>>,
    },
}

fn plan_restore_geometry(saved: Option<SavedWindowGeometry>) -> RestoreGeometryPlan {
    match saved {
        Some(geom) if geom.maximized => RestoreGeometryPlan::MaximizedDefault {
            width: NORMAL_DEFAULT_WIDTH,
            height: NORMAL_DEFAULT_HEIGHT,
        },
        Some(geom) => match geom.size {
            Some(size)
                if size.width >= NORMAL_MIN_WIDTH as u32
                    && size.height >= NORMAL_MIN_HEIGHT as u32 =>
            {
                RestoreGeometryPlan::RestoredPhysical {
                    size,
                    position: geom.position,
                }
            }
            _ => RestoreGeometryPlan::RestoredDefault {
                width: NORMAL_DEFAULT_WIDTH,
                height: NORMAL_DEFAULT_HEIGHT,
                position: geom.position,
            },
        },
        None => RestoreGeometryPlan::RestoredDefault {
            width: NORMAL_DEFAULT_WIDTH,
            height: NORMAL_DEFAULT_HEIGHT,
            position: None,
        },
    }
}

fn format_tray_temp_summary(
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
) -> Option<String> {
    let mut parts = Vec::with_capacity(2);
    if let Some(t) = cpu_temp_c {
        if t.is_finite() && t > 0.0 {
            parts.push(format!("CPU {}°C", t.round() as i32));
        }
    }
    if !dgpu_suspended {
        if let Some(g) = gpu_temp_c {
            if g.is_finite() && g > 0.0 {
                parts.push(format!("GPU {}°C", g.round() as i32));
            }
        }
    }
    (!parts.is_empty()).then(|| parts.join(" · "))
}

fn format_tray_tooltip_for(
    profile_label: &str,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    paused: bool,
    lang: AppLang,
) -> String {
    if let Some(temps) = format_tray_temp_summary(cpu_temp_c, gpu_temp_c, dgpu_suspended) {
        return format!("Klementine · {temps}");
    }

    let strings = tray_strings(lang);
    if paused {
        return format!("Klementine · {}", strings.paused);
    }

    let clean_profile = profile_label.trim();
    let profile_part = if clean_profile.is_empty() {
        strings.mode_balanced
    } else {
        clean_profile
    };

    format!("Klementine · {profile_part}")
}

#[cfg(test)]
fn format_tray_tooltip(
    profile_label: &str,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    paused: bool,
) -> String {
    format_tray_tooltip_for(
        profile_label,
        cpu_temp_c,
        gpu_temp_c,
        dgpu_suspended,
        paused,
        AppLang::Es,
    )
}

fn format_tray_status_header_for(
    profile_label: &str,
    _fan_mode: FanModeId,
    _max_fan: bool,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    _paused: bool,
    lang: AppLang,
) -> String {
    if let Some(temps) = format_tray_temp_summary(cpu_temp_c, gpu_temp_c, dgpu_suspended) {
        return temps;
    }

    let strings = tray_strings(lang);
    let clean_profile = if profile_label.trim().is_empty() {
        strings.mode_balanced
    } else {
        profile_label.trim()
    };
    format!("Klementine · {clean_profile}")
}

#[cfg(test)]
fn format_tray_status_header(
    profile_label: &str,
    fan_mode: FanModeId,
    max_fan: bool,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    paused: bool,
) -> String {
    format_tray_status_header_for(
        profile_label,
        fan_mode,
        max_fan,
        cpu_temp_c,
        gpu_temp_c,
        dgpu_suspended,
        paused,
        AppLang::Es,
    )
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

struct AppRuntimeState {
    is_quitting: AtomicBool,
    teardown_completed: AtomicBool,
    minimize_to_tray_on_close: AtomicBool,
    started_minimized: AtomicBool,
    monitoring_paused: AtomicBool,
    mini_pill_mode: AtomicBool,
    window_visible: AtomicBool,
    window_ever_shown: AtomicBool,
    pill_transitioning: AtomicBool,
    window_transition_seq: AtomicU64,
    last_show_window_ms: AtomicU64,
    last_focus_sync_ms: AtomicU64,
    last_temp_sample_ms: AtomicU64,
    last_dgpu_suspended: AtomicBool,
    last_cpu_temp_c: Mutex<Option<f32>>,
    last_gpu_temp_c: Mutex<Option<f32>>,
    last_rendered_tooltip: Mutex<String>,
    last_rendered_status_line: Mutex<String>,
    last_profile_label: Mutex<String>,
    last_power_mode: Mutex<PowerModeId>,
    last_fan_mode: Mutex<FanModeId>,
    last_max_fan: AtomicBool,
    last_battery_limiter: AtomicBool,
    last_hardware_state: Mutex<HardwareState>,
    app_lang: AtomicU8,
    tray_recording_active: AtomicBool,
    tray_replay_active: AtomicBool,
    tray_replay_duration_secs: AtomicU32,
    tray_replay_item_in_menu: AtomicBool,
    tray_replay_insert_pos: Mutex<usize>,
    auto_battery_saver: AtomicBool,
    ac_switcher: Mutex<AcPowerAutoSwitcher>,
    has_enabled_app_rules: AtomicBool,
    app_rules: Mutex<Vec<AppProfileRule>>,
    user_presets: Mutex<Vec<PersistedUserPreset>>,
    app_rule_engine: Mutex<AppProfileEngine>,
    saved_geometry: Mutex<Option<SavedWindowGeometry>>,
    tray_menu: Mutex<Option<Menu<tauri::Wry>>>,
    show_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    status_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    mini_pill_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    mode_quiet_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    mode_balanced_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    mode_turbo_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    battery_limit_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    fan_auto_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    fan_max_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    record_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    replay_save_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    quit_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

impl AppRuntimeState {
    fn new(
        started_minimized: bool,
        initial_hw: &HardwareState,
        initial_ui: Option<&UiState>,
    ) -> Self {
        let initial_auto_bat = initial_ui.is_some_and(|u| u.auto_battery_saver);
        let initial_rules = initial_ui
            .map(|u| u.app_profile_rules.clone())
            .unwrap_or_default();
        let initial_presets = initial_ui
            .map(|u| u.user_presets.clone())
            .unwrap_or_default();
        let any_rule_enabled = initial_rules.iter().any(|r| r.enabled);
        let initial_minimize_to_tray = initial_ui
            .is_some_and(|u| u.appearance.minimize_to_tray_on_close);
        let initial_lang = resolve_app_lang(
            initial_ui.map(|u| u.language.as_str()).unwrap_or("auto"),
        );
        let initial_replay_dur = sanitize_replay_duration_secs(
            initial_ui.map(|u| u.replay_duration_secs).unwrap_or(30),
        );

        Self {
            is_quitting: AtomicBool::new(false),
            teardown_completed: AtomicBool::new(false),
            minimize_to_tray_on_close: AtomicBool::new(initial_minimize_to_tray),
            started_minimized: AtomicBool::new(started_minimized),
            monitoring_paused: AtomicBool::new(started_minimized),
            mini_pill_mode: AtomicBool::new(false),
            window_visible: AtomicBool::new(!started_minimized),
            window_ever_shown: AtomicBool::new(false),
            pill_transitioning: AtomicBool::new(false),
            window_transition_seq: AtomicU64::new(0),
            last_show_window_ms: AtomicU64::new(0),
            last_focus_sync_ms: AtomicU64::new(0),
            last_temp_sample_ms: AtomicU64::new(0),
            last_dgpu_suspended: AtomicBool::new(true),
            last_cpu_temp_c: Mutex::new(None),
            last_gpu_temp_c: Mutex::new(None),
            last_rendered_tooltip: Mutex::new(String::new()),
            last_rendered_status_line: Mutex::new(String::new()),
            last_profile_label: Mutex::new(
                power_mode_label(initial_hw.power_mode, initial_lang).to_string(),
            ),
            last_power_mode: Mutex::new(initial_hw.power_mode),
            last_fan_mode: Mutex::new(initial_hw.fan_mode),
            last_max_fan: AtomicBool::new(initial_hw.max_fan),
            last_battery_limiter: AtomicBool::new(initial_hw.battery_limiter),
            last_hardware_state: Mutex::new(initial_hw.clone()),
            app_lang: AtomicU8::new(initial_lang as u8),
            tray_recording_active: AtomicBool::new(false),
            tray_replay_active: AtomicBool::new(false),
            tray_replay_duration_secs: AtomicU32::new(initial_replay_dur),
            tray_replay_item_in_menu: AtomicBool::new(false),
            tray_replay_insert_pos: Mutex::new(0),
            auto_battery_saver: AtomicBool::new(initial_auto_bat),
            ac_switcher: Mutex::new(AcPowerAutoSwitcher::new(initial_auto_bat)),
            has_enabled_app_rules: AtomicBool::new(any_rule_enabled),
            app_rules: Mutex::new(initial_rules),
            user_presets: Mutex::new(initial_presets),
            app_rule_engine: Mutex::new(AppProfileEngine::new()),
            saved_geometry: Mutex::new(None),
            tray_menu: Mutex::new(None),
            show_menu_item: Mutex::new(None),
            status_menu_item: Mutex::new(None),
            mini_pill_menu_item: Mutex::new(None),
            mode_quiet_item: Mutex::new(None),
            mode_balanced_item: Mutex::new(None),
            mode_turbo_item: Mutex::new(None),
            battery_limit_item: Mutex::new(None),
            fan_auto_item: Mutex::new(None),
            fan_max_item: Mutex::new(None),
            record_toggle_item: Mutex::new(None),
            replay_save_item: Mutex::new(None),
            quit_menu_item: Mutex::new(None),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupStatePayload {
    started_minimized: bool,
    monitoring_paused: bool,
    mini_pill_mode: bool,
    window_visible: bool,
    resolved_language: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowVisibilityEvent {
    visible: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowRestoredEvent {
    dismiss_splash: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MiniPillEvent {
    enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AcPowerSwitchedEvent {
    on_battery: bool,
    power_mode: PowerModeId,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TrayNoticeEvent {
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ThermalWatchdogEvent {
    active: bool,
    floor_pct: u8,
    message: String,
}

fn update_tray_menu_labels(state: &AppRuntimeState) {
    if state.is_quitting.load(Ordering::SeqCst) {
        return;
    }
    let lang = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
    let strings = tray_strings(lang);

    let visible = state.window_visible.load(Ordering::Relaxed);
    if let Ok(guard) = state.show_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(tray_show_hide_label_for(visible, lang));
        }
    }

    let mini = state.mini_pill_mode.load(Ordering::Relaxed);
    if let Ok(guard) = state.mini_pill_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if mini {
                strings.pill_exit
            } else {
                strings.pill_enter
            };
            let _ = item.set_text(label);
        }
    }

    let paused = state.monitoring_paused.load(Ordering::Relaxed);
    let power_mode = state
        .last_power_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(PowerModeId::Balanced);
    let fan_mode = state
        .last_fan_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(FanModeId::Auto);
    let max_fan = state.last_max_fan.load(Ordering::Relaxed);
    let bat_limit = state.last_battery_limiter.load(Ordering::Relaxed);
    let cpu_temp_c = state.last_cpu_temp_c.lock().ok().and_then(|g| *g);
    let gpu_temp_c = state.last_gpu_temp_c.lock().ok().and_then(|g| *g);
    let dgpu_suspended = state.last_dgpu_suspended.load(Ordering::Relaxed);
    let profile_label = power_mode_label(power_mode, lang);

    let next_status = format_tray_status_header_for(
        profile_label,
        fan_mode,
        max_fan,
        cpu_temp_c,
        gpu_temp_c,
        dgpu_suspended,
        paused,
        lang,
    );
    let status_changed = state
        .last_rendered_status_line
        .lock()
        .ok()
        .is_some_and(|mut prev| {
            if *prev != next_status {
                *prev = next_status.clone();
                true
            } else {
                false
            }
        });
    if status_changed {
        if let Ok(guard) = state.status_menu_item.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_text(&next_status);
            }
        }
    }

    if let Ok(guard) = state.mode_quiet_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.mode_quiet);
            let _ = item.set_checked(power_mode == PowerModeId::Quiet);
        }
    }
    if let Ok(guard) = state.mode_balanced_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.mode_balanced);
            let _ = item.set_checked(power_mode == PowerModeId::Balanced);
        }
    }
    if let Ok(guard) = state.mode_turbo_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.mode_turbo);
            let _ = item.set_checked(power_mode == PowerModeId::Turbo);
        }
    }
    if let Ok(guard) = state.battery_limit_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.battery_limit);
            let _ = item.set_checked(bat_limit);
        }
    }
    if let Ok(guard) = state.fan_auto_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.fan_auto);
            let _ = item.set_checked(fan_mode == FanModeId::Auto && !max_fan);
        }
    }
    if let Ok(guard) = state.fan_max_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.fan_max);
            let _ = item.set_checked(max_fan);
        }
    }

    let is_recording = state.tray_recording_active.load(Ordering::Relaxed);
    if let Ok(guard) = state.record_toggle_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(if is_recording {
                strings.record_stop
            } else {
                strings.record_start
            });
        }
    }

    let replay_dur = state.tray_replay_duration_secs.load(Ordering::Relaxed);
    if let Ok(guard) = state.replay_save_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(tray_save_clip_label(lang, replay_dur));
        }
    }

    if let Ok(guard) = state.quit_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(strings.quit);
        }
    }
}

fn schedule_tray_menu_label_update(app: &AppHandle) {
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntimeState>();
        update_tray_menu_labels(&state);
    });
}

fn refresh_tray_tooltip_from_state(app: &AppHandle) {
    let state = app.state::<AppRuntimeState>();
    if state.is_quitting.load(Ordering::SeqCst) {
        return;
    }
    let lang = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
    let paused = state.monitoring_paused.load(Ordering::Relaxed);
    let cpu_temp_c = state.last_cpu_temp_c.lock().ok().and_then(|g| *g);
    let gpu_temp_c = state.last_gpu_temp_c.lock().ok().and_then(|g| *g);
    let dgpu_suspended = state.last_dgpu_suspended.load(Ordering::Relaxed);
    let power_mode = state
        .last_power_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(PowerModeId::Balanced);
    let profile_label = power_mode_label(power_mode, lang);

    let tooltip = format_tray_tooltip_for(
        profile_label,
        cpu_temp_c,
        gpu_temp_c,
        dgpu_suspended,
        paused,
        lang,
    );

    let changed = state
        .last_rendered_tooltip
        .lock()
        .ok()
        .is_some_and(|mut prev| {
            if *prev != tooltip {
                *prev = tooltip.clone();
                true
            } else {
                false
            }
        });

    if changed {
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip));
        }
    }
}

pub(crate) fn sync_tray_recorder_state(
    app: &AppHandle,
    is_recording: bool,
    replay_active: bool,
    replay_duration_secs: u32,
) {
    let state = app.state::<AppRuntimeState>();
    if state.is_quitting.load(Ordering::SeqCst) {
        return;
    }
    let lang = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
    let strings = tray_strings(lang);
    let dur = sanitize_replay_duration_secs(replay_duration_secs);
    state
        .tray_recording_active
        .store(is_recording, Ordering::Relaxed);
    state
        .tray_replay_active
        .store(replay_active, Ordering::Relaxed);
    state
        .tray_replay_duration_secs
        .store(dur, Ordering::Relaxed);

    if let Ok(guard) = state.record_toggle_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(if is_recording {
                strings.record_stop
            } else {
                strings.record_start
            });
        }
    }

    if let Ok(guard) = state.replay_save_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(tray_save_clip_label(lang, dur));
        }
    }

    let currently_in_menu = state.tray_replay_item_in_menu.load(Ordering::Relaxed);
    if replay_active != currently_in_menu {
        if let (Ok(menu_g), Ok(item_g), Ok(pos_g)) = (
            state.tray_menu.lock(),
            state.replay_save_item.lock(),
            state.tray_replay_insert_pos.lock(),
        ) {
            if let (Some(menu), Some(item)) = (menu_g.as_ref(), item_g.as_ref()) {
                if replay_active {
                    if menu.insert(item, *pos_g).is_ok() {
                        state.tray_replay_item_in_menu.store(true, Ordering::Relaxed);
                    }
                } else if menu.remove(item).is_ok() {
                    state
                        .tray_replay_item_in_menu
                        .store(false, Ordering::Relaxed);
                }
            }
        }
    }
}

pub(crate) fn record_manual_power_mode_change(app: &AppHandle) {
    let state = app.state::<AppRuntimeState>();
    if let Ok(mut sw) = state.ac_switcher.lock() {
        sw.record_manual_override();
    };
}

pub(crate) fn sync_runtime_from_ui_state(app: &AppHandle, ui: &UiState) {
    let state = app.state::<AppRuntimeState>();
    state
        .auto_battery_saver
        .store(ui.auto_battery_saver, Ordering::Relaxed);
    if let Ok(mut sw) = state.ac_switcher.lock() {
        sw.set_enabled(ui.auto_battery_saver);
    }

    let any_enabled = ui.app_profile_rules.iter().any(|r| r.enabled);
    state
        .has_enabled_app_rules
        .store(any_enabled, Ordering::Relaxed);
    if let Ok(mut rules) = state.app_rules.lock() {
        *rules = ui.app_profile_rules.clone();
    }
    if !ui.user_presets.is_empty() {
        if let Ok(mut presets) = state.user_presets.lock() {
            *presets = ui.user_presets.clone();
        }
    }

    let next_lang = resolve_app_lang(&ui.language);
    let prev_lang = AppLang::from_u8(state.app_lang.swap(next_lang as u8, Ordering::Relaxed));
    if prev_lang != next_lang {
        update_tray_menu_labels(&state);
        refresh_tray_tooltip_from_state(app);
    }
}

pub(crate) fn apply_hardware_state_to_runtime(app: &AppHandle, hw: &HardwareState) {
    let state = app.state::<AppRuntimeState>();
    let lang = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
    if let Ok(mut guard) = state.last_profile_label.lock() {
        *guard = power_mode_label(hw.power_mode, lang).to_string();
    }
    if let Ok(mut guard) = state.last_power_mode.lock() {
        *guard = hw.power_mode;
    }
    if let Ok(mut guard) = state.last_fan_mode.lock() {
        *guard = hw.fan_mode;
    }
    state.last_max_fan.store(hw.max_fan, Ordering::Relaxed);
    state
        .last_battery_limiter
        .store(hw.battery_limiter, Ordering::Relaxed);
    if let Ok(mut cached) = state.last_hardware_state.lock() {
        *cached = hw.clone();
    }

    update_tray_menu_labels(&state);
    refresh_tray_tooltip_from_state(app);
}

fn emit_fresh_hardware_state(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(hw) = tauri::async_runtime::spawn_blocking(read_hardware_state).await {
            apply_hardware_state_to_runtime(&app_handle, &hw);
            let _ = app_handle.emit("klementine://hardware-changed", hw);
        }
    });
}

fn is_main_window_effectively_visible(app: &AppHandle) -> bool {
    let state = app.state::<AppRuntimeState>();
    if !state.window_visible.load(Ordering::Relaxed) {
        return false;
    }
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let os_visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    os_visible && !minimized
}

#[cfg(target_os = "linux")]
fn ensure_gtk_children_interactive(widget: &gtk::Widget) {
    use gtk::prelude::{Cast, ContainerExt, WidgetExt};

    widget.set_sensitive(true);
    widget.show();
    widget.queue_resize();
    widget.queue_draw();

    if let Ok(container) = widget.clone().downcast::<gtk::Container>() {
        for child in container.children() {
            ensure_gtk_children_interactive(&child);
        }
    }
}

fn present_window_reliably(
    app: &AppHandle,
    window: &tauri::WebviewWindow,
    first_show: bool,
    transition_seq: u64,
) {
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.set_skip_taskbar(false);
        let _ = window.unminimize();
        let _ = window.show();
        if first_show {
            let _ = window.maximize();
        }
        let _ = window.set_focus();
    }

    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{ContainerExt, GtkWindowExt, WidgetExt};
            let state = app_clone.state::<AppRuntimeState>();
            if state.is_quitting.load(Ordering::SeqCst)
                || state.window_transition_seq.load(Ordering::SeqCst) != transition_seq
            {
                return;
            }
            if let Ok(gtk_win) = win_clone.gtk_window() {
                if !state.mini_pill_mode.load(Ordering::Relaxed) {
                    gtk_win.set_size_request(-1, -1);
                    gtk_win.set_resizable(true);
                }
                gtk_win.set_sensitive(true);
                gtk_win.set_accept_focus(true);
                gtk_win.set_skip_taskbar_hint(false);
                if first_show {
                    gtk_win.set_default_size(
                        NORMAL_DEFAULT_WIDTH as i32,
                        NORMAL_DEFAULT_HEIGHT as i32,
                    );
                }
                if !gtk_win.is_realized() {
                    gtk_win.realize();
                }
                // En Wayland (KDE Plasma 6), restaurar tras hide() requiere reactivar sensibilidad
                // y visibilidad del contenedor interno (WebKitWebView) para recuperar la superficie.
                gtk_win.show();
                for child in gtk_win.children() {
                    ensure_gtk_children_interactive(&child);
                }
                gtk_win.deiconify();
                if first_show {
                    gtk_win.maximize();
                }
                gtk_win.present();
                gtk_win.queue_draw();
            }
        });
    }
}

fn unlock_normal_window_hints(app: &AppHandle, window: &tauri::WebviewWindow) {
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.set_always_on_top(false);
        let _ = window.set_max_size(None::<Size>);
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(
            NORMAL_MIN_WIDTH,
            NORMAL_MIN_HEIGHT,
        ))));
        let _ = window.set_resizable(true);
        let _ = window.set_maximizable(true);
    }

    #[cfg(target_os = "linux")]
    {
        let window_for_hints = window.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let _ = window_for_hints.set_always_on_top(false);
            let _ = window_for_hints.set_max_size(None::<Size>);
            let _ = window_for_hints.set_min_size(Some(Size::Logical(LogicalSize::new(
                NORMAL_MIN_WIDTH,
                NORMAL_MIN_HEIGHT,
            ))));
            let _ = window_for_hints.set_resizable(true);
            let _ = window_for_hints.set_maximizable(true);
        });

        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                gtk_win.set_keep_above(false);
                gtk_win.set_size_request(-1, -1);
                gtk_win.set_resizable(true);
            }
        });
    }
}

/// Punto único y centralizado para salir de Modo Píldora (botón expandir, Esc, bandeja o single-instance).
fn exit_mini_pill_mode(app: &AppHandle, dismiss_splash: bool) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    if state.is_quitting.load(Ordering::SeqCst) {
        return Ok(false);
    }
    if state
        .pill_transitioning
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(state.mini_pill_mode.load(Ordering::Relaxed));
    }

    let window = match app.get_webview_window("main") {
        Some(w) => w,
        None => {
            state.pill_transitioning.store(false, Ordering::SeqCst);
            return Err("Ventana principal no encontrada.".to_string());
        }
    };

    let seq = state.window_transition_seq.fetch_add(1, Ordering::SeqCst) + 1;

    unlock_normal_window_hints(app, &window);

    let first_show = !state.window_ever_shown.swap(true, Ordering::SeqCst);
    let saved = state
        .saved_geometry
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());
    let plan = if first_show && saved.is_none() {
        RestoreGeometryPlan::MaximizedDefault {
            width: NORMAL_DEFAULT_WIDTH,
            height: NORMAL_DEFAULT_HEIGHT,
        }
    } else {
        plan_restore_geometry(saved)
    };

    state.mini_pill_mode.store(false, Ordering::SeqCst);
    state.window_visible.store(true, Ordering::SeqCst);
    state.last_show_window_ms.store(now_epoch_ms(), Ordering::SeqCst);
    update_tray_menu_labels(&state);

    let _ = app.emit(
        "klementine://mini-pill-changed",
        MiniPillEvent { enabled: false },
    );
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: true },
    );
    let _ = app.emit(
        "klementine://window-restored",
        WindowRestoredEvent { dismiss_splash },
    );

    let app_clone = app.clone();
    let win_clone = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(55));
        let st = app_clone.state::<AppRuntimeState>();
        if st.window_transition_seq.load(Ordering::SeqCst) == seq {
            unlock_normal_window_hints(&app_clone, &win_clone);

            match plan {
                RestoreGeometryPlan::MaximizedDefault { width, height } => {
                    let _ = win_clone.set_size(Size::Logical(LogicalSize::new(width, height)));
                    present_window_reliably(&app_clone, &win_clone, true, seq);
                    std::thread::sleep(Duration::from_millis(35));
                    if st.window_transition_seq.load(Ordering::SeqCst) == seq {
                        let _ = win_clone.maximize();
                    }
                }
                RestoreGeometryPlan::RestoredPhysical { size, position } => {
                    let _ = win_clone.set_size(Size::Physical(size));
                    if let Some(pos) = position {
                        let _ = win_clone.set_position(tauri::Position::Physical(pos));
                    }
                    present_window_reliably(&app_clone, &win_clone, false, seq);
                }
                RestoreGeometryPlan::RestoredDefault {
                    width,
                    height,
                    position,
                } => {
                    let _ = win_clone.set_size(Size::Logical(LogicalSize::new(width, height)));
                    if let Some(pos) = position {
                        let _ = win_clone.set_position(tauri::Position::Physical(pos));
                    }
                    present_window_reliably(&app_clone, &win_clone, false, seq);
                }
            }
        }
        st.pill_transitioning.store(false, Ordering::SeqCst);
    });

    emit_fresh_hardware_state(app);
    Ok(false)
}

fn enter_mini_pill_mode(app: &AppHandle) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    if state.is_quitting.load(Ordering::SeqCst) {
        return Ok(false);
    }
    if state
        .pill_transitioning
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(state.mini_pill_mode.load(Ordering::Relaxed));
    }

    let window = match app.get_webview_window("main") {
        Some(w) => w,
        None => {
            state.pill_transitioning.store(false, Ordering::SeqCst);
            return Err("Ventana principal no encontrada.".to_string());
        }
    };

    let seq = state.window_transition_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let was_mini = state.mini_pill_mode.load(Ordering::SeqCst);
    let ever_shown = state.window_ever_shown.swap(true, Ordering::SeqCst);
    let mut was_maximized = false;

    if !was_mini {
        was_maximized = !ever_shown || window.is_maximized().unwrap_or(false);
        let saved = SavedWindowGeometry {
            maximized: was_maximized,
            size: window.inner_size().ok(),
            position: window.outer_position().ok(),
        };
        if let Ok(mut guard) = state.saved_geometry.lock() {
            *guard = Some(saved);
        }
    }

    if was_maximized || window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    state.mini_pill_mode.store(true, Ordering::SeqCst);
    state.window_visible.store(true, Ordering::SeqCst);
    update_tray_menu_labels(&state);

    let _ = window.set_maximizable(false);
    let _ = window.set_resizable(false);
    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(
        MINI_PILL_WIDTH,
        MINI_PILL_HEIGHT,
    ))));
    let _ = window.set_max_size(Some(Size::Logical(LogicalSize::new(
        MINI_PILL_WIDTH,
        MINI_PILL_HEIGHT,
    ))));
    let _ = window.set_size(Size::Logical(LogicalSize::new(
        MINI_PILL_WIDTH,
        MINI_PILL_HEIGHT,
    )));

    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                let w = MINI_PILL_WIDTH as i32;
                let h = MINI_PILL_HEIGHT as i32;
                gtk_win.unmaximize();
                gtk_win.set_size_request(w, h);
                gtk_win.set_default_size(w, h);
                gtk_win.resize(w, h);
                gtk_win.queue_resize();

                let app_later = app_clone.clone();
                let gtk_later = gtk_win.clone();
                gtk::glib::timeout_add_local_once(Duration::from_millis(65), move || {
                    let st = app_later.state::<AppRuntimeState>();
                    if st.window_transition_seq.load(Ordering::SeqCst) != seq
                        || !st.mini_pill_mode.load(Ordering::SeqCst)
                    {
                        return;
                    }
                    gtk_later.queue_resize();
                    gtk_later.queue_draw();
                });
            }
        });
    }

    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    present_window_reliably(app, &window, false, seq);

    let _ = app.emit(
        "klementine://mini-pill-changed",
        MiniPillEvent { enabled: true },
    );
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: true },
    );

    state.pill_transitioning.store(false, Ordering::SeqCst);
    Ok(true)
}

fn apply_mini_pill_mode(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    if enabled {
        enter_mini_pill_mode(app)
    } else {
        exit_mini_pill_mode(app, false)
    }
}

fn show_main_window(app: &AppHandle, dismiss_splash: bool) {
    let state = app.state::<AppRuntimeState>();
    if state.is_quitting.load(Ordering::SeqCst) {
        return;
    }
    let now = now_epoch_ms();
    let prev_show = state.last_show_window_ms.load(Ordering::SeqCst);
    let already_visible = state.window_visible.load(Ordering::SeqCst)
        && !state.mini_pill_mode.load(Ordering::SeqCst);

    // Protege contra clics repetidos o carreras concurrentes desde bandeja / single-instance
    if already_visible && now.saturating_sub(prev_show) < SHOW_WINDOW_DEBOUNCE_MS {
        return;
    }

    if state.mini_pill_mode.load(Ordering::SeqCst) {
        let _ = exit_mini_pill_mode(app, dismiss_splash);
        return;
    }

    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    state.last_show_window_ms.store(now, Ordering::SeqCst);
    let seq = state.window_transition_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let first_show = !state.window_ever_shown.swap(true, Ordering::SeqCst);
    state.window_visible.store(true, Ordering::SeqCst);
    schedule_tray_menu_label_update(app);

    unlock_normal_window_hints(app, &window);
    present_window_reliably(app, &window, first_show, seq);

    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: true },
    );
    let _ = app.emit(
        "klementine://window-restored",
        WindowRestoredEvent { dismiss_splash },
    );

    emit_fresh_hardware_state(app);
}

fn hide_main_window_to_tray(app: &AppHandle) {
    let state = app.state::<AppRuntimeState>();
    if state.is_quitting.load(Ordering::SeqCst) {
        return;
    }
    state.window_transition_seq.fetch_add(1, Ordering::SeqCst);
    state.window_visible.store(false, Ordering::SeqCst);

    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "linux")]
        {
            let win_clone = window.clone();
            let _ = app.run_on_main_thread(move || {
                use gtk::prelude::{GtkWindowExt, WidgetExt};
                if let Ok(gtk_win) = win_clone.gtk_window() {
                    gtk_win.set_skip_taskbar_hint(true);
                    gtk_win.hide();
                } else {
                    let _ = win_clone.hide();
                }
            });
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = window.set_skip_taskbar(true);
            let _ = window.hide();
        }
    }

    schedule_tray_menu_label_update(app);
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: false },
    );
}

fn clear_cached_tray_menu_items(state: &AppRuntimeState) {
    if let Ok(mut g) = state.show_menu_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.status_menu_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.mini_pill_menu_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.mode_quiet_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.mode_balanced_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.mode_turbo_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.battery_limit_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.fan_auto_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.fan_max_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.record_toggle_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.replay_save_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.quit_menu_item.try_lock() {
        let _ = g.take();
    }
    if let Ok(mut g) = state.tray_menu.try_lock() {
        let _ = g.take();
    }
}

pub(crate) fn cleanup_system_tray(app: &AppHandle) {
    let state = app.state::<AppRuntimeState>();
    clear_cached_tray_menu_items(&state);
    if let Some(tray) = app.remove_tray_by_id(TRAY_ID) {
        drop(tray);
    }
}

/// Ejecuta la limpieza bloqueante (parar curva térmica, restaurar `fan-auto` vía helper si aplica
/// y detener grabador/replay) fuera del hilo principal con un presupuesto máximo acotado (`<= 1.6 s`).
fn run_exit_teardown_bounded(app: &AppHandle, max_wait: Duration) {
    request_fan_shutdown();
    let state = app.state::<AppRuntimeState>();
    if state.teardown_completed.swap(true, Ordering::SeqCst) {
        return;
    }

    let app_for_rec = app.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
    let spawned = std::thread::Builder::new()
        .name("km-exit-teardown".to_string())
        .spawn(move || {
            let fan_join = std::thread::Builder::new()
                .name("km-fan-exit".to_string())
                .spawn(|| {
                    teardown_fan_control_on_exit_blocking(QUIT_FAN_RESTORE_TIMEOUT);
                })
                .ok();

            app_for_rec
                .state::<RecorderState>()
                .shutdown_for_exit_bounded(QUIT_RECORDER_TIMEOUT);

            if let Some(h) = fan_join {
                let _ = h.join();
            }
            let _ = tx.send(());
        })
        .is_ok();

    if spawned {
        let _ = rx.recv_timeout(max_wait);
    }
}

/// Inicia el cierre limpio desde la bandeja sin bloquear jamás el callback GTK/D-Bus de `on_menu_event`:
/// 1) Activa `is_quitting` y `FAN_SHUTDOWN_REQUESTED` de inmediato con operaciones atómicas sin `Mutex`.
/// 2) Ejecuta la limpieza térmica y de grabación en un hilo dedicado con timeout corto (`<= 1.6 s`).
/// 3) Despacha al bucle principal GTK libre la destrucción del tray icon, ventana oculta y `app.exit(0)`.
fn initiate_clean_quit(app: &AppHandle) {
    request_fan_shutdown();
    let state = app.state::<AppRuntimeState>();
    if !try_mark_quitting(&state.is_quitting) {
        return;
    }
    state.window_transition_seq.fetch_add(1, Ordering::SeqCst);

    let app_clone = app.clone();
    let spawned = std::thread::Builder::new()
        .name("km-quit-coordinator".to_string())
        .spawn(move || {
            run_exit_teardown_bounded(&app_clone, QUIT_TEARDOWN_TIMEOUT);

            let app_main = app_clone.clone();
            let dispatched = app_clone
                .run_on_main_thread(move || {
                    cleanup_system_tray(&app_main);
                    if let Some(window) = app_main.get_webview_window("main") {
                        let _ = window.destroy();
                    }
                    app_main.exit(0);
                })
                .is_ok();

            if !dispatched {
                cleanup_system_tray(&app_clone);
                app_clone.exit(0);
            }

            // Salvaguarda final si WebKitGTK/Wayland retuviera destructores tras `app.exit(0)`,
            // evitando procesos congelados que bloqueen `tauri-plugin-single-instance` o KWin.
            std::thread::sleep(Duration::from_millis(QUIT_FORCE_EXIT_GRACE_MS));
            std::process::exit(0);
        })
        .is_ok();

    if !spawned {
        cleanup_system_tray(app);
        app.exit(0);
    }
}

fn spawn_desktop_notification(title: &str, body: &str, critical: bool) {
    let title_owned = title.to_string();
    let body_owned = body.to_string();
    let urgency = if critical { "critical" } else { "normal" };
    std::thread::spawn(move || {
        let _ = Command::new("notify-send")
            .args([
                "--app-name=Klementine",
                &format!("--urgency={urgency}"),
                "--icon=klementine",
                "--expire-time=7000",
                &title_owned,
                &body_owned,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    });
}

fn spawn_thermal_safety_watchdog_loop(app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("km-thermal-watchdog".to_string())
        .spawn(move || {
            let boot_instant = Instant::now();
            let cached_profile = collect_system_profile();
            let dedicated_gpu = cached_profile
                .gpus
                .into_iter()
                .find(|g| g.kind == "dedicated");
            let mut tick_idx: u64 = 0;
            let mut last_fan_sample = Instant::now() - Duration::from_secs(5);
            let mut cached_fans_rpm = Vec::new();

            loop {
                std::thread::sleep(Duration::from_secs(2));
                if is_fan_shutdown_requested()
                    || app
                        .state::<AppRuntimeState>()
                        .is_quitting
                        .load(Ordering::SeqCst)
                {
                    break;
                }
                tick_idx = tick_idx.wrapping_add(1);

                if resolve_acer_sense_dir().is_none() || !can_run_noninteractive_helper() {
                    continue;
                }

                let visible = is_main_window_effectively_visible(&app);
                if visible && last_fan_sample.elapsed() >= Duration::from_secs(5) {
                    cached_fans_rpm = read_fans_rpm(true);
                    last_fan_sample = Instant::now();
                    let hardware = read_hardware_state();
                    if let Ok(mut cached) = app
                        .state::<AppRuntimeState>()
                        .last_hardware_state
                        .lock()
                    {
                        *cached = hardware;
                    }
                }
                let hw = app
                    .state::<AppRuntimeState>()
                    .last_hardware_state
                    .lock()
                    .map(|cached| cached.clone())
                    .unwrap_or_else(|poisoned| poisoned.into_inner().clone());
                let fans_rpm = cached_fans_rpm.clone();
                let cpu_temp_c = read_quick_cpu_temp_c();

                let wd_currently_active = shared_thermal_watchdog()
                    .lock()
                    .ok()
                    .is_some_and(|w| w.is_active());
                let any_zero_rpm = !fans_rpm.is_empty() && fans_rpm.contains(&0);

                // Solo lee temperatura de dGPU si algún ventilador marca 0 RPM o el watchdog está activo,
                // respetando siempre D3cold sin despertar jamás la gráfica dedicada.
                let (gpu_temp_c, dgpu_suspended) = if any_zero_rpm || wd_currently_active {
                    read_quick_dgpu_temp_if_awake(dedicated_gpu.as_ref())
                } else {
                    (0.0, true)
                };

                let logical_target = if hw.fan_mode == FanModeId::Auto {
                    SavedFanTarget::Auto
                } else {
                    SavedFanTarget::Manual(hw.fan_speed_pct)
                };

                let now_ms = boot_instant.elapsed().as_millis() as u64;
                let max_temp_c = cpu_temp_c.max(gpu_temp_c);
                let action = shared_thermal_watchdog()
                    .lock()
                    .ok()
                    .and_then(|mut wd| {
                        wd.evaluate(
                            now_ms,
                            cpu_temp_c,
                            gpu_temp_c,
                            dgpu_suspended,
                            &fans_rpm,
                            logical_target,
                        )
                    });
                let write_watchdog_floor = |floor_pct| {
                    if is_arbiter_in_curve_mode() {
                        with_curve_write_gate([floor_pct, floor_pct], max_temp_c, |[cpu, _]| {
                            apply_watchdog_floor_blocking(cpu)
                        })
                        .is_ok_and(|(_, written)| written)
                    } else {
                        apply_watchdog_floor_blocking(floor_pct).is_ok()
                    }
                };

                match action {
                    Some(WatchdogAction::Activate {
                        floor_pct,
                        alert_message,
                    }) => {
                        if write_watchdog_floor(floor_pct) {
                            let updated = read_hardware_state();
                            apply_hardware_state_to_runtime(&app, &updated);
                            let _ = app.emit("klementine://hardware-changed", updated);
                            let _ = app.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: alert_message.to_string(),
                                },
                            );
                            let _ = app.emit(
                                "klementine://thermal-watchdog",
                                ThermalWatchdogEvent {
                                    active: true,
                                    floor_pct,
                                    message: alert_message.to_string(),
                                },
                            );
                            spawn_desktop_notification(
                                "Protección térmica · Klementine",
                                alert_message,
                                false,
                            );
                        }
                    }
                    Some(WatchdogAction::Escalate { floor_pct }) => {
                        if write_watchdog_floor(floor_pct) {
                            let updated = read_hardware_state();
                            apply_hardware_state_to_runtime(&app, &updated);
                            let _ = app.emit("klementine://hardware-changed", updated);
                            let _ = app.emit(
                                "klementine://thermal-watchdog",
                                ThermalWatchdogEvent {
                                    active: true,
                                    floor_pct,
                                    message: format!(
                                        "Protección térmica reforzada al {floor_pct}% por temperatura alta"
                                    ),
                                },
                            );
                        }
                    }
                    Some(WatchdogAction::Release { restore_target }) => {
                        let res = match restore_target {
                            SavedFanTarget::Auto => {
                                let result = apply_safe_auto_fans_blocking("balanced");
                                if result.is_ok() {
                                    fan_arbiter::reset_curve_write_gate();
                                }
                                result
                            }
                            SavedFanTarget::Manual([c, g]) if is_arbiter_in_curve_mode() => {
                                with_curve_write_gate([c, g], max_temp_c, |[cpu, gpu]| {
                                    apply_manual_fans_blocking(cpu, gpu)
                                })
                                .map(|_| ())
                            }
                            SavedFanTarget::Manual([c, g]) => {
                                let result = apply_manual_fans_blocking(c, g);
                                if result.is_ok() {
                                    fan_arbiter::reset_curve_write_gate();
                                }
                                result
                            }
                        };
                        if res.is_ok() {
                            let updated = read_hardware_state();
                            apply_hardware_state_to_runtime(&app, &updated);
                            let _ = app.emit("klementine://hardware-changed", updated);
                            let _ = app.emit(
                                "klementine://thermal-watchdog",
                                ThermalWatchdogEvent {
                                    active: false,
                                    floor_pct: 0,
                                    message: "Temperatura normalizada · Ventilación restaurada"
                                        .to_string(),
                                },
                            );
                        }
                    }
                    None => {
                        // Cada ~6s ajusta suavemente la curva segura cuando el usuario está en Auto en equipos nitro_v4/ANV15
                        if tick_idx % 3 == 1 {
                            if let Some(updated) =
                                maybe_step_software_auto_curve_blocking(cpu_temp_c)
                            {
                                apply_hardware_state_to_runtime(&app, &updated);
                                let _ = app.emit("klementine://hardware-changed", updated);
                            }
                        }
                    }
                }
            }
        });
}

fn spawn_fan_curve_engine_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let boot_instant = Instant::now();
        let dedicated_gpu = tauri::async_runtime::spawn_blocking(|| {
            collect_system_profile()
                .gpus
                .into_iter()
                .find(|g| g.kind == "dedicated")
        })
        .await
        .ok()
        .flatten();

        let mut ticker = tokio::time::interval(Duration::from_secs(2));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            ticker.tick().await;
            if is_fan_shutdown_requested()
                || app
                    .state::<AppRuntimeState>()
                    .is_quitting
                    .load(Ordering::SeqCst)
            {
                break;
            }
            if !is_arbiter_in_curve_mode() {
                continue;
            }

            let now_ms = boot_instant.elapsed().as_millis() as u64;
            let gpu_clone = dedicated_gpu.clone();
            let include_snapshot = is_main_window_effectively_visible(&app);
            let stepped = tauri::async_runtime::spawn_blocking(move || {
                let cpu_temp_c = read_quick_cpu_temp_c();
                let (gpu_temp_c, dgpu_suspended) = read_quick_dgpu_temp_if_awake(gpu_clone.as_ref());
                step_user_curve_blocking(
                    now_ms,
                    cpu_temp_c,
                    gpu_temp_c,
                    dgpu_suspended,
                    include_snapshot,
                )
            })
            .await
            .ok()
            .flatten();

            if let Some(snapshot) = stepped {
                apply_hardware_state_to_runtime(&app, &snapshot.hardware);
                emit_fan_arbiter_update(&app, &snapshot);
            }
        }
    });
}

fn fan_mode_to_arbiter(mode: FanModeId, speed_pct: [u8; 2]) -> FanArbiterMode {
    match mode {
        FanModeId::Auto => FanArbiterMode::Auto,
        FanModeId::Curve => FanArbiterMode::Curve,
        FanModeId::Breeze => FanArbiterMode::Manual {
            percent: 55,
            preset: Some(ManualFanPreset::Breeze),
        },
        FanModeId::Turbo => FanArbiterMode::Manual {
            percent: 85,
            preset: Some(ManualFanPreset::Turbo),
        },
        FanModeId::Max => FanArbiterMode::MaxFan,
        FanModeId::Manual => FanArbiterMode::Manual {
            percent: speed_pct[0].clamp(20, 100),
            preset: Some(ManualFanPreset::Custom),
        },
    }
}

fn apply_saved_profile_state_blocking(
    cpu_mode: hardware::CpuLimitMode,
    cpu_custom_pct: Option<u8>,
    fan_mode: FanModeId,
    fan_speed_pct: [u8; 2],
    cpu_temp_c: f32,
) -> Result<(HardwareState, Option<fan_arbiter::FanArbiterSnapshot>), String> {
    let mut hw = apply_cpu_limit_blocking(cpu_mode, cpu_custom_pct)?;
    let (_, writable) = detect_fan_backend();
    let mut arbiter_snap = None;
    if writable {
        let target_arbiter = fan_mode_to_arbiter(fan_mode, fan_speed_pct);
        if let Ok(snap) = apply_arbiter_mode_blocking(target_arbiter, cpu_temp_c, 0.0, true) {
            hw = snap.hardware.clone();
            arbiter_snap = Some(snap);
        }
    }
    Ok((hw, arbiter_snap))
}

fn spawn_daily_driver_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let dedicated_gpu = tauri::async_runtime::spawn_blocking(|| {
            collect_system_profile()
                .gpus
                .into_iter()
                .find(|g| g.kind == "dedicated")
        })
        .await
        .ok()
        .flatten();

        let mut ticker = tokio::time::interval(Duration::from_secs(2));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut tick_idx: u64 = 0;

        loop {
            ticker.tick().await;
            if app
                .state::<AppRuntimeState>()
                .is_quitting
                .load(Ordering::SeqCst)
            {
                break;
            }
            tick_idx = tick_idx.wrapping_add(1);

            // 1. Cada ~6 s: actualización perezosa de bandeja (0% CPU WebView, nunca despierta dGPU)
            //    + interruptor automático Cargador ↔ Batería (solo si está activado).
            if tick_idx % 3 == 0 {
                let state = app.state::<AppRuntimeState>();
                let now_ms = now_epoch_ms();
                let last_sample_ms = state.last_temp_sample_ms.load(Ordering::Relaxed);
                let visible = state.window_visible.load(Ordering::Relaxed);
                let auto_bat_enabled = state.auto_battery_saver.load(Ordering::Relaxed);
                let need_temp_refresh = !visible || now_ms.saturating_sub(last_sample_ms) >= 5_500;

                if need_temp_refresh || auto_bat_enabled {
                    let gpu_clone = dedicated_gpu.clone();
                    let sample_res = tauri::async_runtime::spawn_blocking(move || {
                        let temps = if need_temp_refresh {
                            let cpu_c = read_quick_cpu_temp_c();
                            let (gpu_c, dgpu_susp) =
                                read_quick_dgpu_temp_if_awake(gpu_clone.as_ref());
                            record_session_temp_sample(cpu_c, gpu_c, dgpu_susp);
                            Some((cpu_c, gpu_c, dgpu_susp))
                        } else {
                            None
                        };
                        let ac_online = if auto_bat_enabled {
                            detect_ac_online()
                        } else {
                            None
                        };
                        (temps, ac_online)
                    })
                    .await;

                    if let Ok((temps_opt, ac_online)) = sample_res {
                        if let Some((cpu_c, gpu_c, dgpu_susp)) = temps_opt {
                            state
                                .last_dgpu_suspended
                                .store(dgpu_susp, Ordering::Relaxed);
                            if let Ok(mut g) = state.last_cpu_temp_c.lock() {
                                *g = (cpu_c > 0.0).then_some(cpu_c);
                            }
                            if let Ok(mut g) = state.last_gpu_temp_c.lock() {
                                *g = (!dgpu_susp && gpu_c > 0.0).then_some(gpu_c);
                            }
                            update_tray_menu_labels(&state);
                            refresh_tray_tooltip_from_state(&app);
                        }

                        if auto_bat_enabled {
                            let current_mode = state
                                .last_power_mode
                                .lock()
                                .ok()
                                .map(|g| *g)
                                .unwrap_or(PowerModeId::Balanced);
                            let app_rule_active = state
                                .app_rule_engine
                                .lock()
                                .ok()
                                .is_some_and(|e| e.is_active());
                            let action = state.ac_switcher.lock().ok().and_then(|mut sw| {
                                sw.evaluate(ac_online, current_mode, app_rule_active)
                            });

                            if let Some(ac_action) = action {
                                let lang = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
                                let (target_mode, on_battery, msg) = match ac_action {
                                    AcSwitchAction::SwitchToQuiet => (
                                        PowerModeId::Quiet,
                                        true,
                                        if lang == AppLang::En {
                                            "Battery detected · Quiet profile".to_string()
                                        } else {
                                            "Batería detectada · Perfil Silencio".to_string()
                                        },
                                    ),
                                    AcSwitchAction::RestoreProfile(prev) => (
                                        prev,
                                        false,
                                        if lang == AppLang::En {
                                            format!(
                                                "Charger connected · {} profile restored",
                                                power_mode_label(prev, lang)
                                            )
                                        } else {
                                            format!(
                                                "Cargador conectado · Perfil {} restaurado",
                                                power_mode_label(prev, lang)
                                            )
                                        },
                                    ),
                                };

                                if let Ok(Ok(hw)) = tauri::async_runtime::spawn_blocking(move || {
                                    apply_power_mode_blocking(target_mode)
                                })
                                .await
                                {
                                    apply_hardware_state_to_runtime(&app, &hw);
                                    let _ = app.emit("klementine://hardware-changed", hw);
                                    let _ = app.emit("klementine://preset-cleared", ());
                                    let _ = app.emit(
                                        "klementine://ac-power-switched",
                                        AcPowerSwitchedEvent {
                                            on_battery,
                                            power_mode: target_mode,
                                            message: msg.clone(),
                                        },
                                    );
                                    let _ = app.emit(
                                        "klementine://tray-notice",
                                        TrayNoticeEvent { message: msg },
                                    );
                                }
                            }
                        }
                    }
                }
            }

            // 2. Cada 4 s: observador ligero de perfiles por app (0 sobrecarga si no hay reglas activas)
            if tick_idx % 2 == 0 {
                let state = app.state::<AppRuntimeState>();
                let has_rules = state.has_enabled_app_rules.load(Ordering::Relaxed);
                let engine_active = state
                    .app_rule_engine
                    .lock()
                    .ok()
                    .is_some_and(|e| e.is_active());

                if has_rules || engine_active {
                    let rules_snapshot = state
                        .app_rules
                        .lock()
                        .ok()
                        .map(|g| g.clone())
                        .unwrap_or_default();
                    let presets_snapshot = state
                        .user_presets
                        .lock()
                        .ok()
                        .map(|g| g.clone())
                        .unwrap_or_default();

                    let app_clone = app.clone();
                    let scan_res = tauri::async_runtime::spawn_blocking(move || {
                        let running_state = app_clone.state::<RunningAppsState>();
                        let candidates = running_state.collect_lightweight_candidates();
                        let hw = read_hardware_state();
                        let cpu_temp = read_quick_cpu_temp_c();
                        (candidates, hw, cpu_temp)
                    })
                    .await;

                    if let Ok((candidates, hw, cpu_temp)) = scan_res {
                        let current_saved = SavedPreRuleState {
                            cpu_mode: hw.cpu_limit_mode,
                            cpu_custom_pct: (hw.cpu_limit_mode == hardware::CpuLimitMode::Custom)
                                .then_some(hw.cpu_max_perf_pct),
                            fan_mode: hw.fan_mode,
                            fan_speed_pct: hw.fan_speed_pct,
                        };

                        let action = state.app_rule_engine.lock().ok().and_then(|mut eng| {
                            eng.evaluate(&rules_snapshot, &candidates, current_saved)
                        });

                        match action {
                            Some(AppRuleAction::ApplyPreset {
                                rule_id,
                                preset_id,
                                matched_app_name,
                            }) => {
                                if let Some(preset) =
                                    resolve_preset_by_id(&presets_snapshot, &preset_id)
                                {
                                    let preset_name = preset.name.clone();
                                    let cpu_mode = preset.cpu_mode;
                                    let cpu_custom = preset.cpu_custom_pct;
                                    let fan_mode = preset.fan_mode;
                                    let fan_pct = preset.fan_speed_pct;
                                    if let Ok(Ok((updated_hw, arb_snap))) =
                                        tauri::async_runtime::spawn_blocking(move || {
                                            apply_saved_profile_state_blocking(
                                                cpu_mode, cpu_custom, fan_mode, fan_pct, cpu_temp,
                                            )
                                        })
                                        .await
                                    {
                                        apply_hardware_state_to_runtime(&app, &updated_hw);
                                        let _ =
                                            app.emit("klementine://hardware-changed", updated_hw);
                                        if let Some(snap) = arb_snap {
                                            emit_fan_arbiter_update(&app, &snap);
                                        }
                                        let _ = app.emit(
                                            "klementine://app-rule-changed",
                                            AppRuleChangedEvent {
                                                active_preset_id: Some(preset_id),
                                                active_rule_id: Some(rule_id),
                                                app_name: Some(matched_app_name.clone()),
                                                preset_name: Some(preset_name.clone()),
                                            },
                                        );
                                        let lang = AppLang::from_u8(
                                            state.app_lang.load(Ordering::Relaxed),
                                        );
                                        let _ = app.emit(
                                            "klementine://tray-notice",
                                            TrayNoticeEvent {
                                                message: if lang == AppLang::En {
                                                    format!(
                                                        "{preset_name} profile activated for {matched_app_name}"
                                                    )
                                                } else {
                                                    format!(
                                                        "Perfil {preset_name} activado por {matched_app_name}"
                                                    )
                                                },
                                            },
                                        );
                                    }
                                }
                            }
                            Some(AppRuleAction::RestorePrevious {
                                state: prev_state,
                                previous_app_name,
                            }) => {
                                if let Ok(Ok((updated_hw, arb_snap))) =
                                    tauri::async_runtime::spawn_blocking(move || {
                                        apply_saved_profile_state_blocking(
                                            prev_state.cpu_mode,
                                            prev_state.cpu_custom_pct,
                                            prev_state.fan_mode,
                                            prev_state.fan_speed_pct,
                                            cpu_temp,
                                        )
                                    })
                                    .await
                                {
                                    apply_hardware_state_to_runtime(&app, &updated_hw);
                                    let _ = app.emit("klementine://hardware-changed", updated_hw);
                                    if let Some(snap) = arb_snap {
                                        emit_fan_arbiter_update(&app, &snap);
                                    }
                                    let _ = app.emit("klementine://preset-cleared", ());
                                    let _ = app.emit(
                                        "klementine://app-rule-changed",
                                        AppRuleChangedEvent {
                                            active_preset_id: None,
                                            active_rule_id: None,
                                            app_name: None,
                                            preset_name: None,
                                        },
                                    );
                                    let lang = AppLang::from_u8(
                                        state.app_lang.load(Ordering::Relaxed),
                                    );
                                    let _ = app.emit(
                                        "klementine://tray-notice",
                                        TrayNoticeEvent {
                                            message: if lang == AppLang::En {
                                                format!(
                                                    "Previous profile restored after closing {previous_app_name}"
                                                )
                                            } else {
                                                format!(
                                                    "Perfil anterior restaurado tras cerrar {previous_app_name}"
                                                )
                                            },
                                        },
                                    );
                                }
                            }
                            None => {}
                        }
                    }
                }
            }
        }
    });
}

#[tauri::command]
fn set_auto_battery_saver(app: AppHandle, enabled: bool) {
    let state = app.state::<AppRuntimeState>();
    state.auto_battery_saver.store(enabled, Ordering::Relaxed);
    if let Ok(mut sw) = state.ac_switcher.lock() {
        sw.set_enabled(enabled);
    };
}

#[tauri::command]
fn sync_app_profile_rules(
    app: AppHandle,
    rules: Vec<AppProfileRule>,
    presets: Vec<PersistedUserPreset>,
) {
    let state = app.state::<AppRuntimeState>();
    let any_enabled = rules.iter().any(|r| r.enabled);
    state
        .has_enabled_app_rules
        .store(any_enabled, Ordering::Relaxed);
    if let Ok(mut g) = state.app_rules.lock() {
        *g = rules;
    }
    if !presets.is_empty() {
        if let Ok(mut g) = state.user_presets.lock() {
            *g = presets;
        }
    }
}

#[tauri::command]
fn get_system_locale() -> String {
    resolve_system_lang().as_code().to_string()
}

#[tauri::command]
fn set_app_language(app: AppHandle, lang: String) -> String {
    let resolved = resolve_app_lang(&lang);
    let state = app.state::<AppRuntimeState>();
    state.app_lang.store(resolved as u8, Ordering::Relaxed);
    update_tray_menu_labels(&state);
    refresh_tray_tooltip_from_state(&app);
    resolved.as_code().to_string()
}

#[tauri::command]
fn get_startup_state(state: State<'_, AppRuntimeState>) -> StartupStatePayload {
    let resolved = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
    StartupStatePayload {
        started_minimized: state.started_minimized.load(Ordering::Relaxed),
        monitoring_paused: state.monitoring_paused.load(Ordering::Relaxed),
        mini_pill_mode: state.mini_pill_mode.load(Ordering::Relaxed),
        window_visible: state.window_visible.load(Ordering::Relaxed),
        resolved_language: resolved.as_code().to_string(),
    }
}

#[tauri::command]
fn set_background_behavior(
    minimize_to_tray_on_close: bool,
    state: State<'_, AppRuntimeState>,
) {
    state
        .minimize_to_tray_on_close
        .store(minimize_to_tray_on_close, Ordering::Relaxed);
}

#[tauri::command]
fn set_mini_pill_mode(app: AppHandle, enabled: bool) -> Result<bool, String> {
    apply_mini_pill_mode(&app, enabled)
}

#[tauri::command]
async fn toggle_window_maximize(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    if state.mini_pill_mode.load(Ordering::Relaxed) {
        let _ = exit_mini_pill_mode(&app, false);
        return Ok(false);
    }

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

    unlock_normal_window_hints(&app, &window);

    let was_maximized = window.is_maximized().unwrap_or(false);
    if was_maximized {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }

    let win_check = window.clone();
    let is_now_maximized = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(45));
        win_check.is_maximized().unwrap_or(!was_maximized)
    })
    .await
    .unwrap_or(!was_maximized);

    Ok(is_now_maximized)
}

#[tauri::command]
fn resize_mini_pill(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let state = app.state::<AppRuntimeState>();
    if !state.mini_pill_mode.load(Ordering::SeqCst)
        || state.pill_transitioning.load(Ordering::SeqCst)
    {
        return Ok(());
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

    let w = width.clamp(MINI_PILL_MIN_WIDTH, MINI_PILL_MAX_WIDTH);
    let h = height.clamp(MINI_PILL_MIN_HEIGHT, MINI_PILL_MAX_HEIGHT);

    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(w, h))));
    let _ = window.set_max_size(Some(Size::Logical(LogicalSize::new(w, h))));
    let _ = window.set_size(Size::Logical(LogicalSize::new(w, h)));

    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let win_clone = window.clone();
        let wi = w as i32;
        let hi = h as i32;
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            let st = app_clone.state::<AppRuntimeState>();
            if !st.mini_pill_mode.load(Ordering::SeqCst) {
                return;
            }
            if let Ok(gtk_win) = win_clone.gtk_window() {
                gtk_win.set_size_request(wi, hi);
                gtk_win.set_default_size(wi, hi);
                gtk_win.resize(wi, hi);
                gtk_win.queue_resize();
                gtk_win.queue_draw();
            }
        });
    }

    Ok(())
}

#[tauri::command]
async fn update_tray_status(
    app: AppHandle,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    paused: bool,
    profile_label: Option<String>,
) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppRuntimeState>();
        state.monitoring_paused.store(paused, Ordering::Relaxed);
        state
            .last_dgpu_suspended
            .store(dgpu_suspended, Ordering::Relaxed);
        if cpu_temp_c.is_some_and(|t| t.is_finite() && t > 0.0) {
            state
                .last_temp_sample_ms
                .store(now_epoch_ms(), Ordering::Relaxed);
        }

        if let Ok(mut guard) = state.last_cpu_temp_c.lock() {
            *guard = cpu_temp_c;
        }
        if let Ok(mut guard) = state.last_gpu_temp_c.lock() {
            *guard = gpu_temp_c;
        }
        if let Some(label) = profile_label {
            let trimmed = label.trim();
            if !trimmed.is_empty() {
                if let Ok(mut guard) = state.last_profile_label.lock() {
                    *guard = trimmed.to_string();
                }
            }
        }

        update_tray_menu_labels(&state);
        refresh_tray_tooltip_from_state(&app);
    })
    .await;
}

#[tauri::command]
fn send_thermal_notification(app: AppHandle, temp_c: i32, profile_label: String) {
    let en = is_english_lang(&app);
    if en {
        let body = format!("CPU sustained at {temp_c} °C ({profile_label}).");
        spawn_desktop_notification("Thermal alert · Klementine", &body, false);
    } else {
        let body = format!("CPU a {temp_c} °C sostenidos ({profile_label}).");
        spawn_desktop_notification("Alerta térmica · Klementine", &body, false);
    }
}

fn setup_system_tray(app: &tauri::App, initial_hw: &HardwareState) -> tauri::Result<()> {
    let handle = app.handle();
    if handle.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }

    let state = handle.state::<AppRuntimeState>();
    let lang = AppLang::from_u8(state.app_lang.load(Ordering::Relaxed));
    let strings = tray_strings(lang);
    let initially_visible = state.window_visible.load(Ordering::Relaxed);
    let initially_paused = state.monitoring_paused.load(Ordering::Relaxed);
    let initial_power_mode = state
        .last_power_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(initial_hw.power_mode);
    let initial_fan_mode = state
        .last_fan_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(initial_hw.fan_mode);
    let initial_max_fan = state.last_max_fan.load(Ordering::Relaxed);
    let initial_bat_limit = state.last_battery_limiter.load(Ordering::Relaxed);
    let initial_replay_dur = state.tray_replay_duration_secs.load(Ordering::Relaxed);
    let initial_profile = power_mode_label(initial_power_mode, lang);
    let (_, fan_controls_available) = detect_fan_backend();
    let battery_limit_supported = initial_hw.battery_limit_supported;

    let initial_status_text = format_tray_status_header_for(
        initial_profile,
        initial_fan_mode,
        initial_max_fan,
        None,
        None,
        true,
        initially_paused,
        lang,
    );
    let status_item = MenuItem::with_id(
        handle,
        "tray_status_header",
        &initial_status_text,
        false,
        None::<&str>,
    )?;
    let sep0 = PredefinedMenuItem::separator(handle)?;

    let show_item = MenuItem::with_id(
        handle,
        "tray_show",
        tray_show_hide_label_for(initially_visible, lang),
        true,
        None::<&str>,
    )?;
    let mini_pill_item = MenuItem::with_id(
        handle,
        "tray_mini_pill",
        strings.pill_enter,
        true,
        None::<&str>,
    )?;

    let sep1 = PredefinedMenuItem::separator(handle)?;

    let quiet_item = CheckMenuItem::with_id(
        handle,
        "tray_mode_quiet",
        strings.mode_quiet,
        true,
        initial_power_mode == PowerModeId::Quiet,
        None::<&str>,
    )?;
    let balanced_item = CheckMenuItem::with_id(
        handle,
        "tray_mode_balanced",
        strings.mode_balanced,
        true,
        initial_power_mode == PowerModeId::Balanced,
        None::<&str>,
    )?;
    let turbo_item = CheckMenuItem::with_id(
        handle,
        "tray_mode_turbo",
        strings.mode_turbo,
        true,
        initial_power_mode == PowerModeId::Turbo,
        None::<&str>,
    )?;

    let battery_limit_item = if battery_limit_supported {
        Some(CheckMenuItem::with_id(
            handle,
            "tray_battery_limit",
            strings.battery_limit,
            true,
            initial_bat_limit,
            None::<&str>,
        )?)
    } else {
        None
    };

    let sep2 = PredefinedMenuItem::separator(handle)?;
    let fan_auto_item = CheckMenuItem::with_id(
        handle,
        "tray_fan_auto",
        strings.fan_auto,
        fan_controls_available,
        initial_fan_mode == FanModeId::Auto && !initial_max_fan,
        None::<&str>,
    )?;
    let fan_max_item = CheckMenuItem::with_id(
        handle,
        "tray_fan_max",
        strings.fan_max,
        fan_controls_available,
        initial_max_fan,
        None::<&str>,
    )?;

    let sep_rec = PredefinedMenuItem::separator(handle)?;
    let record_toggle_item = MenuItem::with_id(
        handle,
        "tray_record_toggle",
        strings.record_start,
        true,
        None::<&str>,
    )?;
    let replay_save_item = MenuItem::with_id(
        handle,
        "tray_replay_save",
        &tray_save_clip_label(lang, initial_replay_dur),
        true,
        None::<&str>,
    )?;

    let sep3 = PredefinedMenuItem::separator(handle)?;
    let quit_item = MenuItem::with_id(handle, "tray_quit", strings.quit, true, None::<&str>)?;

    let menu = Menu::new(handle)?;
    menu.append(&status_item)?;
    menu.append(&sep0)?;
    menu.append(&show_item)?;
    menu.append(&mini_pill_item)?;
    menu.append(&sep1)?;
    menu.append(&quiet_item)?;
    menu.append(&balanced_item)?;
    menu.append(&turbo_item)?;
    let mut item_count: usize = 8;

    if let Some(ref bat_item) = battery_limit_item {
        menu.append(bat_item)?;
        item_count += 1;
    }

    if fan_controls_available {
        menu.append(&sep2)?;
        menu.append(&fan_auto_item)?;
        menu.append(&fan_max_item)?;
        item_count += 3;
    }

    menu.append(&sep_rec)?;
    menu.append(&record_toggle_item)?;
    item_count += 2;
    let replay_insert_pos = item_count;

    menu.append(&sep3)?;
    menu.append(&quit_item)?;

    if let Ok(mut guard) = state.tray_menu.lock() {
        *guard = Some(menu.clone());
    }
    if let Ok(mut guard) = state.tray_replay_insert_pos.lock() {
        *guard = replay_insert_pos;
    }
    if let Ok(mut guard) = state.show_menu_item.lock() {
        *guard = Some(show_item.clone());
    }
    if let Ok(mut guard) = state.status_menu_item.lock() {
        *guard = Some(status_item.clone());
    }
    if let Ok(mut guard) = state.last_rendered_status_line.lock() {
        *guard = initial_status_text;
    }
    if let Ok(mut guard) = state.mini_pill_menu_item.lock() {
        *guard = Some(mini_pill_item.clone());
    }
    if let Ok(mut guard) = state.mode_quiet_item.lock() {
        *guard = Some(quiet_item.clone());
    }
    if let Ok(mut guard) = state.mode_balanced_item.lock() {
        *guard = Some(balanced_item.clone());
    }
    if let Ok(mut guard) = state.mode_turbo_item.lock() {
        *guard = Some(turbo_item.clone());
    }
    if let Ok(mut guard) = state.battery_limit_item.lock() {
        *guard = battery_limit_item.clone();
    }
    if let Ok(mut guard) = state.fan_auto_item.lock() {
        *guard = Some(fan_auto_item.clone());
    }
    if let Ok(mut guard) = state.fan_max_item.lock() {
        *guard = Some(fan_max_item.clone());
    }
    if let Ok(mut guard) = state.record_toggle_item.lock() {
        *guard = Some(record_toggle_item.clone());
    }
    if let Ok(mut guard) = state.replay_save_item.lock() {
        *guard = Some(replay_save_item.clone());
    }
    if let Ok(mut guard) = state.quit_menu_item.lock() {
        *guard = Some(quit_item.clone());
    }

    let initial_tooltip =
        format_tray_tooltip_for(initial_profile, None, None, true, initially_paused, lang);
    if let Ok(mut guard) = state.last_rendered_tooltip.lock() {
        *guard = initial_tooltip.clone();
    }

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(&initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => {
                if is_main_window_effectively_visible(app) {
                    hide_main_window_to_tray(app);
                } else {
                    show_main_window(app, true);
                }
            }
            "tray_mini_pill" => {
                let state = app.state::<AppRuntimeState>();
                let currently_mini = state.mini_pill_mode.load(Ordering::Relaxed);
                let visible = is_main_window_effectively_visible(app);
                let target = if !visible { true } else { !currently_mini };
                let _ = apply_mini_pill_mode(app, target);
            }
            id @ ("tray_mode_quiet" | "tray_mode_balanced" | "tray_mode_turbo") => {
                let mode = match id {
                    "tray_mode_quiet" => PowerModeId::Quiet,
                    "tray_mode_turbo" => PowerModeId::Turbo,
                    _ => PowerModeId::Balanced,
                };
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_power_mode(app_handle.clone(), mode).await {
                        Ok(_hw) => {
                            let en = is_english_lang(&app_handle);
                            let lbl = power_mode_label(mode, if en { AppLang::En } else { AppLang::Es });
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: if en {
                                        format!("{lbl} profile active")
                                    } else {
                                        format!("Perfil {lbl} activo")
                                    },
                                },
                            );
                        }
                        Err(err) => {
                            let state = app_handle.state::<AppRuntimeState>();
                            update_tray_menu_labels(&state);
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_battery_limit" => {
                let app_handle = app.clone();
                let current = app
                    .state::<AppRuntimeState>()
                    .last_battery_limiter
                    .load(Ordering::Relaxed);
                let next = !current;
                tauri::async_runtime::spawn(async move {
                    match set_battery_limiter(next).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let en = is_english_lang(&app_handle);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: if en {
                                        if next {
                                            "80% battery charge limit enabled".to_string()
                                        } else {
                                            "80% battery charge limit disabled".to_string()
                                        }
                                    } else if next {
                                        "Límite de carga al 80% activado".to_string()
                                    } else {
                                        "Límite de carga al 80% desactivado".to_string()
                                    },
                                },
                            );
                        }
                        Err(err) => {
                            let state = app_handle.state::<AppRuntimeState>();
                            update_tray_menu_labels(&state);
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_fan_auto" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_fan_speeds(0, 0).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            if let Ok(snap) = get_fan_arbiter_state().await {
                                let _ = app_handle.emit("klementine://fan-arbiter-changed", snap);
                            }
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let en = is_english_lang(&app_handle);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: if en {
                                        "Fans set to Auto".to_string()
                                    } else {
                                        "Ventiladores en Auto".to_string()
                                    },
                                },
                            );
                        }
                        Err(err) => {
                            let state = app_handle.state::<AppRuntimeState>();
                            update_tray_menu_labels(&state);
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_fan_max" => {
                let app_handle = app.clone();
                let currently_max = app
                    .state::<AppRuntimeState>()
                    .last_max_fan
                    .load(Ordering::Relaxed);
                let next_max = !currently_max;
                tauri::async_runtime::spawn(async move {
                    match set_max_fan(next_max).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            if let Ok(snap) = get_fan_arbiter_state().await {
                                let _ = app_handle.emit("klementine://fan-arbiter-changed", snap);
                            }
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let en = is_english_lang(&app_handle);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: if en {
                                        if next_max {
                                            "Max Fan enabled".to_string()
                                        } else {
                                            "Fans set to Auto".to_string()
                                        }
                                    } else if next_max {
                                        "Max Fan activado".to_string()
                                    } else {
                                        "Ventiladores en Auto".to_string()
                                    },
                                },
                            );
                        }
                        Err(err) => {
                            let state = app_handle.state::<AppRuntimeState>();
                            update_tray_menu_labels(&state);
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_record_toggle" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let rec_state = app_handle.state::<RecorderState>();
                    let res = if rec_state.is_recording_or_paused() {
                        stop_recording_from_tray(&rec_state)
                    } else {
                        start_recording_from_tray(
                            app_handle.clone(),
                            &rec_state,
                            RecordingMode::Sound,
                        )
                    };
                    if let Err(err) = res {
                        let clean = err.strip_prefix("MISSING_COMPONENT:").unwrap_or(&err);
                        let _ = app_handle.emit(
                            "klementine://tray-notice",
                            TrayNoticeEvent {
                                message: clean.to_string(),
                            },
                        );
                    }
                });
            }
            "tray_replay_save" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let rec_state = app_handle.state::<RecorderState>();
                    if let Err(err) = save_replay_clip_from_tray(app_handle.clone(), &rec_state) {
                        let _ = app_handle.emit(
                            "klementine://tray-notice",
                            TrayNoticeEvent { message: err },
                        );
                    }
                });
            }
            "tray_quit" => {
                initiate_clean_quit(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                let state = app.state::<AppRuntimeState>();
                let now = now_epoch_ms();
                let prev = state.last_show_window_ms.load(Ordering::SeqCst);
                if now.saturating_sub(prev) < SHOW_WINDOW_DEBOUNCE_MS {
                    return;
                }
                if is_main_window_effectively_visible(app) {
                    hide_main_window_to_tray(app);
                } else {
                    show_main_window(app, true);
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let _tray = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started_minimized = should_start_minimized_from_args(std::env::args());
    let initial_hw = read_hardware_state();
    let initial_ui = load_ui_state_sync();
    let initial_hw_for_setup = initial_hw.clone();
    let initial_replay_enabled = initial_ui.as_ref().is_some_and(|u| u.replay_enabled);
    let initial_replay_duration = sanitize_replay_duration_secs(
        initial_ui
            .as_ref()
            .map(|u| u.replay_duration_secs)
            .unwrap_or(30),
    );

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if app
                .state::<AppRuntimeState>()
                .is_quitting
                .load(Ordering::SeqCst)
            {
                return;
            }
            if !should_start_minimized_from_args(args.iter().skip(1)) {
                show_main_window(app, true);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(MetricsState::new())
        .manage(RecorderState::new())
        .manage(MediaState::new())
        .manage(RunningAppsState::new())
        .manage(AppRuntimeState::new(
            started_minimized,
            &initial_hw,
            initial_ui.as_ref(),
        ))
        .setup(move |app| {
            sync_autostart_on_startup();

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));

                if started_minimized {
                    let _ = window.set_skip_taskbar(true);
                    #[cfg(target_os = "linux")]
                    {
                        use gtk::prelude::{ContainerExt, GtkWindowExt, WidgetExt};
                        if let Ok(gtk_win) = window.gtk_window() {
                            gtk_win.set_default_size(
                                NORMAL_DEFAULT_WIDTH as i32,
                                NORMAL_DEFAULT_HEIGHT as i32,
                            );
                            gtk_win.set_skip_taskbar_hint(true);
                            // Prepara la visibilidad de los widgets internos (WebView) sin mapear
                            // la ventana principal, garantizando restauración instantánea en Wayland.
                            for child in gtk_win.children() {
                                child.show_all();
                            }
                            gtk_win.hide();
                        }
                    }
                } else {
                    show_main_window(app.handle(), false);
                }
            }

            if let Err(err) = setup_system_tray(app, &initial_hw_for_setup) {
                eprintln!(
                    "Aviso: no se pudo inicializar el icono en la bandeja del sistema: {err}"
                );
            }

            spawn_thermal_safety_watchdog_loop(app.handle().clone());
            spawn_fan_curve_engine_loop(app.handle().clone());
            spawn_daily_driver_loop(app.handle().clone());
            emit_fresh_hardware_state(app.handle());

            // Inicia silenciosamente la repetición pasiva en segundo plano al arrancar (incluso minimizado)
            {
                let app_for_replay = app.handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    app_for_replay
                        .state::<RecorderState>()
                        .start_passive_replay_on_startup(
                            &app_for_replay,
                            initial_replay_enabled,
                            initial_replay_duration,
                        );
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let app = window.app_handle();
                    let state = app.state::<AppRuntimeState>();
                    let minimize_to_tray = state.minimize_to_tray_on_close.load(Ordering::SeqCst);
                    let quitting = state.is_quitting.load(Ordering::SeqCst);
                    if should_intercept_close_to_tray(minimize_to_tray, quitting) {
                        api.prevent_close();
                        hide_main_window_to_tray(app);
                    } else {
                        request_fan_shutdown();
                        state.is_quitting.store(true, Ordering::SeqCst);
                    }
                }
                tauri::WindowEvent::Focused(true) => {
                    let app = window.app_handle();
                    let state = app.state::<AppRuntimeState>();
                    if state.is_quitting.load(Ordering::SeqCst) {
                        return;
                    }
                    state.window_visible.store(true, Ordering::Relaxed);
                    schedule_tray_menu_label_update(app);

                    let now = now_epoch_ms();
                    let prev = state.last_focus_sync_ms.load(Ordering::Relaxed);
                    if now.saturating_sub(prev) >= 400 {
                        state.last_focus_sync_ms.store(now, Ordering::Relaxed);
                        emit_fresh_hardware_state(app);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_system_profile,
            get_system_diagnostics,
            run_deep_diagnostic,
            check_for_updates,
            install_app_update,
            restart_application,
            get_components_status,
            install_hardware_helper,
            install_linuwu_sense,
            install_screen_recorder_stack,
            install_system_curl,
            open_external_url,
            submit_feedback,
            get_system_metrics,
            reset_session_temp_peaks,
            get_hardware_state,
            generate_hardware_support_report,
            get_fan_arbiter_state,
            set_fan_arbiter_mode,
            save_fan_curve_config,
            preview_fan_speed,
            cancel_fan_preview,
            set_battery_limiter,
            set_max_fan,
            set_fan_speeds,
            set_power_mode,
            set_cpu_limit,
            set_auto_battery_saver,
            sync_app_profile_rules,
            list_local_images,
            get_wallpaper_thumbnail,
            extract_image_dominant_color,
            load_ui_state,
            save_ui_state,
            get_autostart_status,
            set_autostart,
            get_system_locale,
            set_app_language,
            get_startup_state,
            set_background_behavior,
            set_mini_pill_mode,
            toggle_window_maximize,
            resize_mini_pill,
            update_tray_status,
            send_thermal_notification,
            get_recorder_status,
            get_recorder_capabilities,
            start_screen_recording,
            toggle_pause_recording,
            stop_screen_recording,
            set_passive_replay_config,
            start_replay_buffer,
            save_replay_clip,
            stop_replay_buffer,
            launch_spectacle,
            open_recordings_folder,
            open_recording_file,
            get_media_status,
            media_control,
            get_running_apps,
            close_running_app,
            get_audio_status,
            set_audio_volume,
            toggle_audio_mute,
            set_default_audio_sink
        ])
        .build(tauri::generate_context!())
        .expect("error while building Klementine application");

    app.run(|app_handle, event| match event {
        tauri::RunEvent::ExitRequested { .. } => {
            // Jamás interceptar con `api.prevent_exit()`: garantiza que un cierre real desde bandeja
            // o ventana marque `is_quitting` y finalice limpiamente sin volver a ocultarse.
            request_fan_shutdown();
            app_handle
                .state::<AppRuntimeState>()
                .is_quitting
                .store(true, Ordering::SeqCst);
        }
        tauri::RunEvent::Exit => {
            request_fan_shutdown();
            app_handle
                .state::<AppRuntimeState>()
                .is_quitting
                .store(true, Ordering::SeqCst);
            run_exit_teardown_bounded(app_handle, QUIT_TEARDOWN_TIMEOUT);
            cleanup_system_tray(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_hidden_startup_cli_flags_and_tray_labels() {
        assert!(should_start_minimized_from_args([
            "klementine",
            "--minimized"
        ]));
        assert!(should_start_minimized_from_args(["klementine", "--tray"]));
        assert!(!should_start_minimized_from_args(["klementine"]));

        assert_eq!(tray_show_hide_label(false), "Abrir Klementine");
        assert_eq!(tray_show_hide_label(true), "Ocultar a la bandeja");

        assert_eq!(
            format_tray_status_header(
                "Equilibrado",
                FanModeId::Auto,
                false,
                Some(49.2),
                Some(41.0),
                true,
                false
            ),
            "CPU 49°C"
        );
        assert_eq!(
            format_tray_status_header(
                "Turbo",
                FanModeId::Max,
                true,
                Some(74.6),
                Some(68.2),
                false,
                false
            ),
            "CPU 75°C · GPU 68°C"
        );
        assert_eq!(
            format_tray_status_header("Turbo", FanModeId::Max, true, None, None, true, true),
            "Klementine · Turbo"
        );
    }

    #[test]
    fn formats_dynamic_tray_tooltip_cleanly() {
        assert_eq!(
            format_tray_tooltip("Equilibrado", Some(52.4), Some(41.0), true, false),
            "Klementine · CPU 52°C"
        );
        assert_eq!(
            format_tray_tooltip("Turbo", Some(74.6), Some(68.2), false, false),
            "Klementine · CPU 75°C · GPU 68°C"
        );
        assert_eq!(
            format_tray_tooltip("Silencio", None, None, true, false),
            "Klementine · Silencio"
        );
        assert_eq!(
            format_tray_tooltip("Equilibrado", None, None, true, true),
            "Klementine · En pausa"
        );
    }

    #[test]
    fn localizes_tray_menu_labels_and_locale_detection_for_es_and_en() {
        assert_eq!(
            resolve_system_lang_from_env(Some("es_ES.UTF-8"), None, None),
            AppLang::Es
        );
        assert_eq!(
            resolve_system_lang_from_env(None, Some("es_MX.UTF-8"), Some("en_US.UTF-8")),
            AppLang::Es
        );
        assert_eq!(
            resolve_system_lang_from_env(Some("C"), None, Some("en_US.UTF-8")),
            AppLang::En
        );
        assert_eq!(
            resolve_system_lang_from_env(None, None, Some("fr_FR.UTF-8")),
            AppLang::En
        );
        assert_eq!(resolve_system_lang_from_env(None, None, None), AppLang::En);

        let es = tray_strings(AppLang::Es);
        let en = tray_strings(AppLang::En);
        assert_eq!(es.open_app, "Abrir Klementine");
        assert_eq!(en.open_app, "Open Klementine");
        assert_eq!(es.hide_to_tray, "Ocultar a la bandeja");
        assert_eq!(en.hide_to_tray, "Hide to tray");
        assert_eq!(es.mode_quiet, "Silencio");
        assert_eq!(en.mode_quiet, "Quiet");
        assert_eq!(es.mode_balanced, "Equilibrado");
        assert_eq!(en.mode_balanced, "Balanced");
        assert_eq!(es.battery_limit, "Batería 80%");
        assert_eq!(en.battery_limit, "Battery 80%");
        assert_eq!(es.record_start, "Grabar pantalla");
        assert_eq!(en.record_start, "Record screen");
        assert_eq!(es.quit, "Salir");
        assert_eq!(en.quit, "Quit");

        assert_eq!(tray_save_clip_label(AppLang::Es, 30), "Guardar clip (30 s)");
        assert_eq!(tray_save_clip_label(AppLang::Es, 180), "Guardar clip (3 min)");
        assert_eq!(tray_save_clip_label(AppLang::Es, 300), "Guardar clip (5 min)");
        assert_eq!(tray_save_clip_label(AppLang::En, 30), "Save clip (30 s)");
        assert_eq!(tray_save_clip_label(AppLang::En, 180), "Save clip (3 min)");
        assert_eq!(tray_save_clip_label(AppLang::En, 300), "Save clip (5 min)");

        assert_eq!(
            format_tray_tooltip_for("Balanced", None, None, true, true, AppLang::En),
            "Klementine · Paused"
        );
        assert_eq!(
            format_tray_status_header_for(
                "Balanced",
                FanModeId::Auto,
                false,
                None,
                None,
                true,
                false,
                AppLang::En
            ),
            "Klementine · Balanced"
        );
    }

    #[test]
    fn plans_pill_restore_geometry_safely() {
        assert_eq!(
            plan_restore_geometry(None),
            RestoreGeometryPlan::RestoredDefault {
                width: NORMAL_DEFAULT_WIDTH,
                height: NORMAL_DEFAULT_HEIGHT,
                position: None,
            }
        );

        assert_eq!(
            plan_restore_geometry(Some(SavedWindowGeometry {
                maximized: true,
                size: None,
                position: None,
            })),
            RestoreGeometryPlan::MaximizedDefault {
                width: NORMAL_DEFAULT_WIDTH,
                height: NORMAL_DEFAULT_HEIGHT,
            }
        );

        let tiny_saved = SavedWindowGeometry {
            maximized: false,
            size: Some(PhysicalSize::new(520, 56)),
            position: Some(PhysicalPosition::new(100, 80)),
        };
        assert_eq!(
            plan_restore_geometry(Some(tiny_saved)),
            RestoreGeometryPlan::RestoredDefault {
                width: NORMAL_DEFAULT_WIDTH,
                height: NORMAL_DEFAULT_HEIGHT,
                position: Some(PhysicalPosition::new(100, 80)),
            }
        );

        let below_min_saved = SavedWindowGeometry {
            maximized: false,
            size: Some(PhysicalSize::new(960, 620)),
            position: Some(PhysicalPosition::new(20, 20)),
        };
        assert_eq!(
            plan_restore_geometry(Some(below_min_saved)),
            RestoreGeometryPlan::RestoredDefault {
                width: NORMAL_DEFAULT_WIDTH,
                height: NORMAL_DEFAULT_HEIGHT,
                position: Some(PhysicalPosition::new(20, 20)),
            }
        );

        let normal_saved = SavedWindowGeometry {
            maximized: false,
            size: Some(PhysicalSize::new(1280, 720)),
            position: Some(PhysicalPosition::new(40, 30)),
        };
        assert_eq!(
            plan_restore_geometry(Some(normal_saved)),
            RestoreGeometryPlan::RestoredPhysical {
                size: PhysicalSize::new(1280, 720),
                position: Some(PhysicalPosition::new(40, 30)),
            }
        );
    }

    #[test]
    fn quit_flag_prevents_close_requested_from_rehiding_window_and_is_idempotent() {
        let is_quitting = AtomicBool::new(false);

        // 1. Clicking `×` while minimize_to_tray_on_close is enabled intercepts close to hide to tray
        assert!(should_intercept_close_to_tray(
            true,
            is_quitting.load(Ordering::SeqCst)
        ));
        assert!(!should_intercept_close_to_tray(
            false,
            is_quitting.load(Ordering::SeqCst)
        ));

        // 2. Clicking tray `Salir` atomically transitions `is_quitting` once (idempotent under repeat clicks)
        assert!(try_mark_quitting(&is_quitting));
        assert!(is_quitting.load(Ordering::SeqCst));
        assert!(!try_mark_quitting(&is_quitting));

        // 3. Once `is_quitting` is active, `CloseRequested` never intercepts real application shutdown
        assert!(!should_intercept_close_to_tray(
            true,
            is_quitting.load(Ordering::SeqCst)
        ));
        assert!(!should_intercept_close_to_tray(
            false,
            is_quitting.load(Ordering::SeqCst)
        ));
    }
}
