mod autostart;
mod components;
mod diagnostics;
mod feedback;
mod hardware;
mod metrics;
mod profile;
mod recorder;
mod updater;
mod wallpapers;

use autostart::{get_autostart_status, set_autostart, sync_autostart_on_startup};
use components::{
    get_components_status, install_hardware_helper, install_linuwu_sense,
    install_screen_recorder_stack, install_system_curl,
};
use diagnostics::run_deep_diagnostic;
use feedback::submit_feedback;
use hardware::{
    apply_manual_fans_blocking, apply_safe_auto_fans_blocking, apply_watchdog_floor_blocking,
    can_run_noninteractive_helper, get_hardware_state, maybe_step_software_auto_curve_blocking,
    read_hardware_state, read_quick_cpu_temp_c, resolve_acer_sense_dir, set_battery_limiter,
    set_cpu_limit, set_fan_speeds, set_max_fan, set_power_mode, shared_thermal_watchdog,
    FanModeId, HardwareState, PowerModeId, SavedFanTarget, WatchdogAction,
};
use metrics::{get_system_metrics, read_fans_rpm, read_quick_dgpu_temp_if_awake, MetricsState};
use profile::{collect_system_profile, get_system_diagnostics, get_system_profile, open_external_url};
use recorder::{
    get_recorder_capabilities, get_recorder_status, launch_spectacle, open_recording_file,
    open_recordings_folder, start_screen_recording, stop_screen_recording, toggle_pause_recording,
    RecorderState,
};
use serde::Serialize;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size, State,
};
use updater::{check_for_updates, install_app_update, restart_application};
use wallpapers::{extract_image_dominant_color, list_local_images};

const TRAY_ID: &str = "klementine-tray";
const MINI_PILL_MIN_WIDTH: f64 = 340.0;
const MINI_PILL_MIN_HEIGHT: f64 = 52.0;
const MINI_PILL_WIDTH: f64 = 488.0;
const MINI_PILL_HEIGHT: f64 = 56.0;
const NORMAL_MIN_WIDTH: f64 = 960.0;
const NORMAL_MIN_HEIGHT: f64 = 580.0;
const NORMAL_DEFAULT_WIDTH: f64 = 1160.0;
const NORMAL_DEFAULT_HEIGHT: f64 = 660.0;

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

pub fn tray_show_hide_label(window_visible: bool) -> &'static str {
    if window_visible {
        "Ocultar a la bandeja"
    } else {
        "Mostrar Klementine"
    }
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

fn format_tray_tooltip(
    profile_label: &str,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    paused: bool,
) -> String {
    if paused {
        return "Klementine · En pausa".to_string();
    }

    let clean_profile = profile_label.trim();
    let profile_part = if clean_profile.is_empty() {
        "Equilibrado"
    } else {
        clean_profile
    };

    let mut parts = vec!["Klementine".to_string(), profile_part.to_string()];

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

    parts.join(" · ")
}

fn format_tray_status_header(
    profile_label: &str,
    fan_mode: FanModeId,
    max_fan: bool,
    cpu_temp_c: Option<f32>,
    paused: bool,
) -> String {
    let clean_profile = if profile_label.trim().is_empty() {
        "Equilibrado"
    } else {
        profile_label.trim()
    };
    let fan_part = if max_fan || fan_mode == FanModeId::Turbo {
        "Max Fan"
    } else if fan_mode == FanModeId::Auto {
        "Auto"
    } else if fan_mode == FanModeId::Breeze {
        "Brisa"
    } else {
        "Manual"
    };

    if paused {
        return format!("Activo: {clean_profile} · {fan_part}");
    }

    if let Some(t) = cpu_temp_c {
        if t.is_finite() && t > 0.0 {
            return format!("Activo: {clean_profile} · {}°C", t.round() as i32);
        }
    }

    format!("Activo: {clean_profile} · {fan_part}")
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

struct AppRuntimeState {
    minimize_to_tray_on_close: AtomicBool,
    started_minimized: AtomicBool,
    monitoring_paused: AtomicBool,
    mini_pill_mode: AtomicBool,
    window_visible: AtomicBool,
    window_ever_shown: AtomicBool,
    last_focus_sync_ms: AtomicU64,
    last_dgpu_suspended: AtomicBool,
    last_cpu_temp_c: Mutex<Option<f32>>,
    last_gpu_temp_c: Mutex<Option<f32>>,
    last_profile_label: Mutex<String>,
    last_power_mode: Mutex<PowerModeId>,
    last_fan_mode: Mutex<FanModeId>,
    last_max_fan: AtomicBool,
    saved_geometry: Mutex<Option<SavedWindowGeometry>>,
    show_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    status_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pause_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    mini_pill_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    mode_quiet_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    mode_balanced_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    mode_turbo_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    fan_auto_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    fan_max_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
}

impl AppRuntimeState {
    fn new(started_minimized: bool, initial_hw: &HardwareState) -> Self {
        Self {
            minimize_to_tray_on_close: AtomicBool::new(false),
            started_minimized: AtomicBool::new(started_minimized),
            monitoring_paused: AtomicBool::new(started_minimized),
            mini_pill_mode: AtomicBool::new(false),
            window_visible: AtomicBool::new(!started_minimized),
            window_ever_shown: AtomicBool::new(false),
            last_focus_sync_ms: AtomicU64::new(0),
            last_dgpu_suspended: AtomicBool::new(true),
            last_cpu_temp_c: Mutex::new(None),
            last_gpu_temp_c: Mutex::new(None),
            last_profile_label: Mutex::new(initial_hw.power_mode.es_label().to_string()),
            last_power_mode: Mutex::new(initial_hw.power_mode),
            last_fan_mode: Mutex::new(initial_hw.fan_mode),
            last_max_fan: AtomicBool::new(initial_hw.max_fan),
            saved_geometry: Mutex::new(None),
            show_menu_item: Mutex::new(None),
            status_menu_item: Mutex::new(None),
            pause_menu_item: Mutex::new(None),
            mini_pill_menu_item: Mutex::new(None),
            mode_quiet_item: Mutex::new(None),
            mode_balanced_item: Mutex::new(None),
            mode_turbo_item: Mutex::new(None),
            fan_auto_item: Mutex::new(None),
            fan_max_item: Mutex::new(None),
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
struct MonitoringPausedEvent {
    paused: bool,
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
    let visible = state.window_visible.load(Ordering::Relaxed);
    if let Ok(guard) = state.show_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(tray_show_hide_label(visible));
        }
    }

    let paused = state.monitoring_paused.load(Ordering::Relaxed);
    if let Ok(guard) = state.pause_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if paused {
                "Reanudar sensores"
            } else {
                "Pausar sensores"
            };
            let _ = item.set_text(label);
        }
    }

    let mini = state.mini_pill_mode.load(Ordering::Relaxed);
    if let Ok(guard) = state.mini_pill_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if mini {
                "Salir de Modo Píldora"
            } else {
                "Modo Píldora"
            };
            let _ = item.set_text(label);
        }
    }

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
    let cpu_temp_c = state.last_cpu_temp_c.lock().ok().and_then(|g| *g);
    let profile_label = state
        .last_profile_label
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| power_mode.es_label().to_string());

    if let Ok(guard) = state.status_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(format_tray_status_header(
                &profile_label,
                fan_mode,
                max_fan,
                cpu_temp_c,
                paused,
            ));
        }
    }

    if let Ok(guard) = state.mode_quiet_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(power_mode == PowerModeId::Quiet);
        }
    }
    if let Ok(guard) = state.mode_balanced_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(power_mode == PowerModeId::Balanced);
        }
    }
    if let Ok(guard) = state.mode_turbo_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(power_mode == PowerModeId::Turbo);
        }
    }
    if let Ok(guard) = state.fan_auto_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(fan_mode == FanModeId::Auto && !max_fan);
        }
    }
    if let Ok(guard) = state.fan_max_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(max_fan);
        }
    }
}

fn refresh_tray_tooltip_from_state(app: &AppHandle) {
    let state = app.state::<AppRuntimeState>();
    let paused = state.monitoring_paused.load(Ordering::Relaxed);
    let cpu_temp_c = state.last_cpu_temp_c.lock().ok().and_then(|g| *g);
    let gpu_temp_c = state.last_gpu_temp_c.lock().ok().and_then(|g| *g);
    let dgpu_suspended = state.last_dgpu_suspended.load(Ordering::Relaxed);
    let profile_label = state
        .last_profile_label
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| "Equilibrado".to_string());

    let tooltip = format_tray_tooltip(
        &profile_label,
        cpu_temp_c,
        gpu_temp_c,
        dgpu_suspended,
        paused,
    );

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

fn apply_hardware_state_to_runtime(app: &AppHandle, hw: &HardwareState) {
    let state = app.state::<AppRuntimeState>();
    if let Ok(mut guard) = state.last_profile_label.lock() {
        *guard = hw.power_mode.es_label().to_string();
    }
    if let Ok(mut guard) = state.last_power_mode.lock() {
        *guard = hw.power_mode;
    }
    if let Ok(mut guard) = state.last_fan_mode.lock() {
        *guard = hw.fan_mode;
    }
    state.last_max_fan.store(hw.max_fan, Ordering::Relaxed);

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

fn present_window_reliably(app: &AppHandle, window: &tauri::WebviewWindow, first_show: bool) {
    let _ = window.set_skip_taskbar(false);
    let _ = window.unminimize();
    let _ = window.show();
    if first_show {
        let _ = window.maximize();
    }
    let _ = window.set_focus();

    #[cfg(target_os = "linux")]
    {
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{ContainerExt, GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                gtk_win.set_size_request(-1, -1);
                gtk_win.set_resizable(true);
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
                // WebKitGTK creado con `visible: false` en Wayland necesita `show_all()` recursivo
                // para que el contenedor y `WebKitWebView` reciban asignación y pintado inmediato.
                gtk_win.show_all();
                for child in gtk_win.children() {
                    child.show_all();
                    child.queue_resize();
                }
                gtk_win.deiconify();
                if first_show {
                    gtk_win.maximize();
                }
                gtk_win.present_with_time(0);
                gtk_win.queue_draw();

                let win_after = win_clone.clone();
                let gtk_after = gtk_win.clone();
                gtk::glib::timeout_add_local_once(Duration::from_millis(55), move || {
                    gtk_after.deiconify();
                    if first_show && !gtk_after.is_maximized() {
                        gtk_after.maximize();
                    }
                    gtk_after.present_with_time(0);
                    gtk_after.queue_draw();
                    let _ = win_after.set_focus();
                });
            }
        });
    }
}

fn unlock_normal_window_hints(app: &AppHandle, window: &tauri::WebviewWindow) {
    let _ = window.set_always_on_top(false);
    let _ = window.set_max_size(None::<Size>);
    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(
        NORMAL_MIN_WIDTH,
        NORMAL_MIN_HEIGHT,
    ))));
    let _ = window.set_resizable(true);
    let _ = window.set_maximizable(true);

    #[cfg(target_os = "linux")]
    {
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                gtk_win.set_size_request(-1, -1);
                gtk_win.set_resizable(true);
            }
        });
    }
}

/// Punto único y centralizado para salir de Modo Píldora (botón expandir, Esc, bandeja o single-instance).
fn exit_mini_pill_mode(app: &AppHandle, dismiss_splash: bool) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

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

    state.mini_pill_mode.store(false, Ordering::Relaxed);
    state.window_visible.store(true, Ordering::Relaxed);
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
    tauri::async_runtime::spawn(async move {
        std::thread::sleep(Duration::from_millis(60));
        unlock_normal_window_hints(&app_clone, &win_clone);

        match plan {
            RestoreGeometryPlan::MaximizedDefault { width, height } => {
                let _ = win_clone.set_size(Size::Logical(LogicalSize::new(width, height)));
                present_window_reliably(&app_clone, &win_clone, true);
                std::thread::sleep(Duration::from_millis(35));
                let _ = win_clone.maximize();
            }
            RestoreGeometryPlan::RestoredPhysical { size, position } => {
                let _ = win_clone.set_size(Size::Physical(size));
                if let Some(pos) = position {
                    let _ = win_clone.set_position(tauri::Position::Physical(pos));
                }
                present_window_reliably(&app_clone, &win_clone, false);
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
                present_window_reliably(&app_clone, &win_clone, false);
            }
        }
    });

    emit_fresh_hardware_state(app);
    Ok(false)
}

fn enter_mini_pill_mode(app: &AppHandle) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

    let was_mini = state.mini_pill_mode.load(Ordering::Relaxed);
    let ever_shown = state.window_ever_shown.swap(true, Ordering::SeqCst);
    let mut was_maximized = false;

    if !was_mini {
        was_maximized = !ever_shown || window.is_maximized().unwrap_or(false);
        let saved = if was_maximized {
            SavedWindowGeometry {
                maximized: true,
                size: None,
                position: None,
            }
        } else {
            SavedWindowGeometry {
                maximized: false,
                size: window.inner_size().ok(),
                position: window.outer_position().ok(),
            }
        };
        if let Ok(mut guard) = state.saved_geometry.lock() {
            *guard = Some(saved);
        }
    }

    if was_maximized || window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(
        MINI_PILL_MIN_WIDTH,
        MINI_PILL_MIN_HEIGHT,
    ))));
    let _ = window.set_maximizable(false);
    let _ = window.set_max_size(Some(Size::Logical(LogicalSize::new(
        MINI_PILL_WIDTH,
        MINI_PILL_HEIGHT,
    ))));
    let _ = window.set_resizable(false);
    let _ = window.set_size(Size::Logical(LogicalSize::new(
        MINI_PILL_WIDTH,
        MINI_PILL_HEIGHT,
    )));

    #[cfg(target_os = "linux")]
    {
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                let w = MINI_PILL_WIDTH as i32;
                let h = MINI_PILL_HEIGHT as i32;
                gtk_win.set_size_request(w, h);
                gtk_win.set_default_size(w, h);
                gtk_win.resize(w, h);
            }
        });
    }

    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    let _ = window.set_always_on_top(true);
    present_window_reliably(app, &window, false);

    state.mini_pill_mode.store(true, Ordering::Relaxed);
    state.window_visible.store(true, Ordering::Relaxed);
    update_tray_menu_labels(&state);

    let _ = app.emit(
        "klementine://mini-pill-changed",
        MiniPillEvent { enabled: true },
    );
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: true },
    );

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
    if state.mini_pill_mode.load(Ordering::Relaxed) {
        let _ = exit_mini_pill_mode(app, dismiss_splash);
        return;
    }

    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let first_show = !state.window_ever_shown.swap(true, Ordering::SeqCst);
    state.window_visible.store(true, Ordering::SeqCst);
    update_tray_menu_labels(&state);

    unlock_normal_window_hints(app, &window);
    present_window_reliably(app, &window, first_show);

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
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_skip_taskbar(true);
        let _ = window.hide();
    }
    state.window_visible.store(false, Ordering::SeqCst);
    update_tray_menu_labels(&state);
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: false },
    );
}

pub(crate) fn cleanup_system_tray(app: &AppHandle) {
    if let Some(tray) = app.remove_tray_by_id(TRAY_ID) {
        drop(tray);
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

            loop {
                std::thread::sleep(Duration::from_secs(2));
                tick_idx = tick_idx.wrapping_add(1);

                if resolve_acer_sense_dir().is_none() || !can_run_noninteractive_helper() {
                    continue;
                }

                let hw = read_hardware_state();
                let fans_rpm = read_fans_rpm(true);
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

                match action {
                    Some(WatchdogAction::Activate {
                        floor_pct,
                        alert_message,
                    }) => {
                        if apply_watchdog_floor_blocking(floor_pct).is_ok() {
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
                        if apply_watchdog_floor_blocking(floor_pct).is_ok() {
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
                            SavedFanTarget::Auto => apply_safe_auto_fans_blocking("balanced"),
                            SavedFanTarget::Manual([c, g]) => apply_manual_fans_blocking(c, g),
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

#[tauri::command]
fn get_startup_state(state: State<'_, AppRuntimeState>) -> StartupStatePayload {
    StartupStatePayload {
        started_minimized: state.started_minimized.load(Ordering::Relaxed),
        monitoring_paused: state.monitoring_paused.load(Ordering::Relaxed),
        mini_pill_mode: state.mini_pill_mode.load(Ordering::Relaxed),
        window_visible: state.window_visible.load(Ordering::Relaxed),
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
    if !state.mini_pill_mode.load(Ordering::Relaxed) {
        return Ok(());
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

    let w = width.clamp(MINI_PILL_MIN_WIDTH, 760.0);
    let h = height.clamp(MINI_PILL_MIN_HEIGHT, 420.0);

    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(w, h))));
    let _ = window.set_max_size(Some(Size::Logical(LogicalSize::new(w, h))));
    let _ = window.set_size(Size::Logical(LogicalSize::new(w, h)));

    #[cfg(target_os = "linux")]
    {
        let win_clone = window.clone();
        let wi = w as i32;
        let hi = h as i32;
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                gtk_win.set_size_request(wi, hi);
                gtk_win.set_default_size(wi, hi);
                gtk_win.resize(wi, hi);
            }
        });
    }

    Ok(())
}

#[tauri::command]
fn update_tray_status(
    app: AppHandle,
    cpu_temp_c: Option<f32>,
    gpu_temp_c: Option<f32>,
    dgpu_suspended: bool,
    paused: bool,
    profile_label: Option<String>,
    state: State<'_, AppRuntimeState>,
) {
    state.monitoring_paused.store(paused, Ordering::Relaxed);
    state
        .last_dgpu_suspended
        .store(dgpu_suspended, Ordering::Relaxed);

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
}

#[tauri::command]
fn send_thermal_notification(temp_c: i32, profile_label: String) {
    let body = format!("CPU a {temp_c} °C sostenidos ({profile_label}).");
    spawn_desktop_notification("Alerta térmica · Klementine", &body, false);
}

fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle();
    if handle.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }

    let state = handle.state::<AppRuntimeState>();
    let initially_visible = state.window_visible.load(Ordering::Relaxed);
    let initially_paused = state.monitoring_paused.load(Ordering::Relaxed);
    let initial_power_mode = state
        .last_power_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(PowerModeId::Balanced);
    let initial_fan_mode = state
        .last_fan_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(FanModeId::Auto);
    let initial_max_fan = state.last_max_fan.load(Ordering::Relaxed);
    let initial_profile = initial_power_mode.es_label().to_string();
    let fan_controls_available = resolve_acer_sense_dir().is_some();

    let show_item = MenuItem::with_id(
        handle,
        "tray_show",
        tray_show_hide_label(initially_visible),
        true,
        None::<&str>,
    )?;
    let mini_pill_item =
        MenuItem::with_id(handle, "tray_mini_pill", "Modo Píldora", true, None::<&str>)?;
    let pause_item = MenuItem::with_id(
        handle,
        "tray_toggle_pause",
        if initially_paused {
            "Reanudar sensores"
        } else {
            "Pausar sensores"
        },
        true,
        None::<&str>,
    )?;

    let sep1 = PredefinedMenuItem::separator(handle)?;
    let status_item = MenuItem::with_id(
        handle,
        "tray_status_header",
        format_tray_status_header(
            &initial_profile,
            initial_fan_mode,
            initial_max_fan,
            None,
            initially_paused,
        ),
        false,
        None::<&str>,
    )?;

    let quiet_item = CheckMenuItem::with_id(
        handle,
        "tray_mode_quiet",
        "Silencio",
        true,
        initial_power_mode == PowerModeId::Quiet,
        None::<&str>,
    )?;
    let balanced_item = CheckMenuItem::with_id(
        handle,
        "tray_mode_balanced",
        "Equilibrado",
        true,
        initial_power_mode == PowerModeId::Balanced,
        None::<&str>,
    )?;
    let turbo_item = CheckMenuItem::with_id(
        handle,
        "tray_mode_turbo",
        "Turbo",
        true,
        initial_power_mode == PowerModeId::Turbo,
        None::<&str>,
    )?;

    let sep2 = PredefinedMenuItem::separator(handle)?;
    let fan_auto_item = CheckMenuItem::with_id(
        handle,
        "tray_fan_auto",
        "Ventiladores: Auto",
        fan_controls_available,
        initial_fan_mode == FanModeId::Auto && !initial_max_fan,
        None::<&str>,
    )?;
    let fan_max_item = CheckMenuItem::with_id(
        handle,
        "tray_fan_max",
        "Max Fan (100%)",
        fan_controls_available,
        initial_max_fan,
        None::<&str>,
    )?;

    let sep3 = PredefinedMenuItem::separator(handle)?;
    let quit_item = MenuItem::with_id(handle, "tray_quit", "Salir", true, None::<&str>)?;

    if let Ok(mut guard) = state.show_menu_item.lock() {
        *guard = Some(show_item.clone());
    }
    if let Ok(mut guard) = state.status_menu_item.lock() {
        *guard = Some(status_item.clone());
    }
    if let Ok(mut guard) = state.pause_menu_item.lock() {
        *guard = Some(pause_item.clone());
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
    if let Ok(mut guard) = state.fan_auto_item.lock() {
        *guard = Some(fan_auto_item.clone());
    }
    if let Ok(mut guard) = state.fan_max_item.lock() {
        *guard = Some(fan_max_item.clone());
    }

    let menu = if fan_controls_available {
        Menu::with_items(
            handle,
            &[
                &show_item,
                &mini_pill_item,
                &pause_item,
                &sep1,
                &status_item,
                &quiet_item,
                &balanced_item,
                &turbo_item,
                &sep2,
                &fan_auto_item,
                &fan_max_item,
                &sep3,
                &quit_item,
            ],
        )?
    } else {
        Menu::with_items(
            handle,
            &[
                &show_item,
                &mini_pill_item,
                &pause_item,
                &sep1,
                &status_item,
                &quiet_item,
                &balanced_item,
                &turbo_item,
                &sep3,
                &quit_item,
            ],
        )?
    };

    let initial_tooltip =
        format_tray_tooltip(&initial_profile, None, None, true, initially_paused);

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
            "tray_toggle_pause" => {
                let state = app.state::<AppRuntimeState>();
                let next_paused = !state.monitoring_paused.load(Ordering::Relaxed);
                state.monitoring_paused.store(next_paused, Ordering::Relaxed);
                update_tray_menu_labels(&state);
                refresh_tray_tooltip_from_state(app);
                let _ = app.emit(
                    "klementine://monitoring-paused",
                    MonitoringPausedEvent {
                        paused: next_paused,
                    },
                );
            }
            id @ ("tray_mode_quiet" | "tray_mode_balanced" | "tray_mode_turbo") => {
                let mode = match id {
                    "tray_mode_quiet" => PowerModeId::Quiet,
                    "tray_mode_turbo" => PowerModeId::Turbo,
                    _ => PowerModeId::Balanced,
                };
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_power_mode(mode).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: format!("Perfil {} activo", mode.es_label()),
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
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Ventiladores en Auto".to_string(),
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
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: if next_max {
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
            "tray_quit" => {
                cleanup_system_tray(app);
                app.exit(0);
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
                if is_main_window_effectively_visible(app) {
                    let focused = app
                        .get_webview_window("main")
                        .and_then(|w| w.is_focused().ok())
                        .unwrap_or(false);
                    if focused {
                        hide_main_window_to_tray(app);
                    } else {
                        show_main_window(app, true);
                    }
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

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !should_start_minimized_from_args(args.iter().skip(1)) {
                show_main_window(app, true);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(MetricsState::new())
        .manage(RecorderState::new())
        .manage(AppRuntimeState::new(started_minimized, &initial_hw))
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

            if let Err(err) = setup_system_tray(app) {
                eprintln!(
                    "Aviso: no se pudo inicializar el icono en la bandeja del sistema: {err}"
                );
            }

            spawn_thermal_safety_watchdog_loop(app.handle().clone());
            emit_fresh_hardware_state(app.handle());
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
                    if state.minimize_to_tray_on_close.load(Ordering::Relaxed) {
                        api.prevent_close();
                        hide_main_window_to_tray(app);
                    }
                }
                tauri::WindowEvent::Focused(true) => {
                    let app = window.app_handle();
                    let state = app.state::<AppRuntimeState>();
                    state.window_visible.store(true, Ordering::Relaxed);
                    update_tray_menu_labels(&state);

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
            get_hardware_state,
            set_battery_limiter,
            set_max_fan,
            set_fan_speeds,
            set_power_mode,
            set_cpu_limit,
            list_local_images,
            extract_image_dominant_color,
            get_autostart_status,
            set_autostart,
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
            launch_spectacle,
            open_recordings_folder,
            open_recording_file
        ])
        .build(tauri::generate_context!())
        .expect("error while building Klementine application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            cleanup_system_tray(app_handle);
        }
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

        assert_eq!(tray_show_hide_label(false), "Mostrar Klementine");
        assert_eq!(tray_show_hide_label(true), "Ocultar a la bandeja");

        assert_eq!(
            format_tray_status_header("Equilibrado", FanModeId::Auto, false, Some(49.2), false),
            "Activo: Equilibrado · 49°C"
        );
        assert_eq!(
            format_tray_status_header("Turbo", FanModeId::Turbo, true, None, true),
            "Activo: Turbo · Max Fan"
        );
    }

    #[test]
    fn formats_dynamic_tray_tooltip_cleanly() {
        assert_eq!(
            format_tray_tooltip("Equilibrado", Some(52.4), Some(41.0), true, false),
            "Klementine · Equilibrado · CPU 52°C"
        );
        assert_eq!(
            format_tray_tooltip("Turbo", Some(74.6), Some(68.2), false, false),
            "Klementine · Turbo · CPU 75°C · GPU 68°C"
        );
        assert_eq!(
            format_tray_tooltip("Silencio", None, None, true, false),
            "Klementine · Silencio"
        );
        assert_eq!(
            format_tray_tooltip("Equilibrado", Some(50.0), None, true, true),
            "Klementine · En pausa"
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
}
