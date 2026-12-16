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

use autostart::{get_autostart_status, set_autostart};
use components::{
    get_components_status, install_hardware_helper, install_linuwu_sense,
    install_screen_recorder_stack, install_system_curl,
};
use diagnostics::run_deep_diagnostic;
use feedback::submit_feedback;
use hardware::{
    get_hardware_state, read_hardware_state, set_battery_limiter, set_cpu_limit, set_fan_speeds,
    set_max_fan, set_power_mode, CpuLimitMode, HardwareState,
};
use metrics::{get_system_metrics, MetricsState};
use profile::{get_system_diagnostics, get_system_profile, open_external_url};
use recorder::{
    get_recorder_capabilities, get_recorder_status, launch_spectacle, open_recording_file,
    open_recordings_folder, start_screen_recording, stop_screen_recording, toggle_pause_recording,
    RecorderState,
};
use serde::Serialize;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size, State};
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
            Some(size) if size.width >= NORMAL_MIN_WIDTH as u32 && size.height >= NORMAL_MIN_HEIGHT as u32 => {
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
    last_focus_sync_ms: AtomicU64,
    last_dgpu_suspended: AtomicBool,
    last_cpu_temp_c: Mutex<Option<f32>>,
    last_gpu_temp_c: Mutex<Option<f32>>,
    last_profile_label: Mutex<String>,
    saved_geometry: Mutex<Option<SavedWindowGeometry>>,
    pause_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    mini_pill_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

impl AppRuntimeState {
    fn new(started_minimized: bool, initial_profile: &str) -> Self {
        Self {
            minimize_to_tray_on_close: AtomicBool::new(false),
            started_minimized: AtomicBool::new(started_minimized),
            monitoring_paused: AtomicBool::new(started_minimized),
            mini_pill_mode: AtomicBool::new(false),
            window_visible: AtomicBool::new(!started_minimized),
            last_focus_sync_ms: AtomicU64::new(0),
            last_dgpu_suspended: AtomicBool::new(true),
            last_cpu_temp_c: Mutex::new(None),
            last_gpu_temp_c: Mutex::new(None),
            last_profile_label: Mutex::new(initial_profile.to_string()),
            saved_geometry: Mutex::new(None),
            pause_menu_item: Mutex::new(None),
            mini_pill_menu_item: Mutex::new(None),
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

fn update_tray_menu_labels(state: &AppRuntimeState) {
    let paused = state.monitoring_paused.load(Ordering::Relaxed);
    if let Ok(guard) = state.pause_menu_item.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if paused {
                "Reanudar monitoreo"
            } else {
                "Pausar monitoreo"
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

fn present_window_reliably(app: &AppHandle, window: &tauri::WebviewWindow) {
    let _ = window.set_skip_taskbar(false);
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();

    #[cfg(target_os = "linux")]
    {
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::{GtkWindowExt, WidgetExt};
            if let Ok(gtk_win) = win_clone.gtk_window() {
                gtk_win.deiconify();
                gtk_win.show();
                gtk_win.present();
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
/// Garantiza el orden exacto para KWin / KDE Wayland:
/// (a) desactivar always_on_top,
/// (b) limpiar max_size y restaurar min_size normal,
/// (c) habilitar resizable y maximizable,
/// (d) aplicar tamaño normal / maximizado y foco tras una breve espera asíncrona para que KWin no bloquee el botón □.
fn exit_mini_pill_mode(app: &AppHandle, dismiss_splash: bool) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

    // (a), (b), (c): liberar hints inmediatamente
    unlock_normal_window_hints(app, &window);

    let saved = state
        .saved_geometry
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());
    let plan = plan_restore_geometry(saved);

    state.mini_pill_mode.store(false, Ordering::Relaxed);
    state.window_visible.store(true, Ordering::Relaxed);
    update_tray_menu_labels(&state);

    let _ = app.emit("klementine://mini-pill-changed", MiniPillEvent { enabled: false });
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: true },
    );
    let _ = app.emit(
        "klementine://window-restored",
        WindowRestoredEvent { dismiss_splash },
    );

    // (d): aplicar geometría y foco tras un breve respiro asíncrono para KWin Wayland
    let app_clone = app.clone();
    let win_clone = window.clone();
    tauri::async_runtime::spawn(async move {
        std::thread::sleep(Duration::from_millis(60));
        unlock_normal_window_hints(&app_clone, &win_clone);

        match plan {
            RestoreGeometryPlan::MaximizedDefault { width, height } => {
                let _ = win_clone.set_size(Size::Logical(LogicalSize::new(width, height)));
                present_window_reliably(&app_clone, &win_clone);
                std::thread::sleep(Duration::from_millis(35));
                let _ = win_clone.maximize();
            }
            RestoreGeometryPlan::RestoredPhysical { size, position } => {
                let _ = win_clone.set_size(Size::Physical(size));
                if let Some(pos) = position {
                    let _ = win_clone.set_position(tauri::Position::Physical(pos));
                }
                present_window_reliably(&app_clone, &win_clone);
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
                present_window_reliably(&app_clone, &win_clone);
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
    let mut was_maximized = false;

    if !was_mini {
        was_maximized = window.is_maximized().unwrap_or(false);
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
    present_window_reliably(app, &window);

    state.mini_pill_mode.store(true, Ordering::Relaxed);
    state.window_visible.store(true, Ordering::Relaxed);
    update_tray_menu_labels(&state);

    let _ = app.emit("klementine://mini-pill-changed", MiniPillEvent { enabled: true });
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

fn restore_main_window(app: &AppHandle, dismiss_splash: bool) {
    let state = app.state::<AppRuntimeState>();
    if state.mini_pill_mode.load(Ordering::Relaxed) {
        let _ = exit_mini_pill_mode(app, dismiss_splash);
        return;
    }

    if let Some(window) = app.get_webview_window("main") {
        unlock_normal_window_hints(app, &window);
        present_window_reliably(app, &window);

        state.window_visible.store(true, Ordering::Relaxed);
        let _ = app.emit(
            "klementine://window-visibility",
            WindowVisibilityEvent { visible: true },
        );
        let _ = app.emit(
            "klementine://window-restored",
            WindowRestoredEvent { dismiss_splash },
        );

        // Segundo impulso breve para KDE Plasma 6 / KWin Wayland al restaurar desde la bandeja
        let app_clone = app.clone();
        let win_clone = window.clone();
        tauri::async_runtime::spawn(async move {
            std::thread::sleep(Duration::from_millis(45));
            present_window_reliably(&app_clone, &win_clone);
        });

        emit_fresh_hardware_state(app);
    }
}

fn cleanup_system_tray(app: &AppHandle) {
    if let Some(tray) = app.remove_tray_by_id(TRAY_ID) {
        drop(tray);
    }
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

    // Defensivamente re-habilitar resizable/maximizable antes de alternar en KWin Wayland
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
    std::thread::spawn(move || {
        let body = format!(
            "CPU a {temp_c} °C sostenidos ({profile_label}). Considera cambiar a Equilibrado o subir ventiladores."
        );
        let _ = Command::new("notify-send")
            .args([
                "--app-name=Klementine",
                "--urgency=normal",
                "--icon=klementine",
                "--expire-time=6000",
                "Alerta térmica · Klementine",
                &body,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    });
}

fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle();
    if handle.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }

    let state = handle.state::<AppRuntimeState>();
    let initially_paused = state.monitoring_paused.load(Ordering::Relaxed);
    let initial_profile = state
        .last_profile_label
        .lock()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_else(|| "Equilibrado".to_string());

    let show_item = MenuItem::with_id(handle, "tray_show", "Mostrar Klementine", true, None::<&str>)?;
    let mini_pill_item = MenuItem::with_id(
        handle,
        "tray_mini_pill",
        "Modo Píldora",
        true,
        None::<&str>,
    )?;
    let pause_item = MenuItem::with_id(
        handle,
        "tray_toggle_pause",
        if initially_paused {
            "Reanudar monitoreo"
        } else {
            "Pausar monitoreo"
        },
        true,
        None::<&str>,
    )?;

    let sep1 = PredefinedMenuItem::separator(handle)?;

    let eco_item = MenuItem::with_id(
        handle,
        "tray_profile_eco",
        "Silencio (Eco 50%)",
        true,
        None::<&str>,
    )?;
    let gaming_item = MenuItem::with_id(
        handle,
        "tray_profile_gaming",
        "Equilibrado (90%)",
        true,
        None::<&str>,
    )?;
    let turbo_item = MenuItem::with_id(
        handle,
        "tray_profile_turbo",
        "Turbo (100%)",
        true,
        None::<&str>,
    )?;
    let max_fan_item = MenuItem::with_id(
        handle,
        "tray_profile_max_fan",
        "Max Fan (100%)",
        true,
        None::<&str>,
    )?;

    let sep2 = PredefinedMenuItem::separator(handle)?;
    let quit_item = MenuItem::with_id(
        handle,
        "tray_quit",
        "Salir de Klementine",
        true,
        None::<&str>,
    )?;

    if let Ok(mut guard) = state.pause_menu_item.lock() {
        *guard = Some(pause_item.clone());
    }
    if let Ok(mut guard) = state.mini_pill_menu_item.lock() {
        *guard = Some(mini_pill_item.clone());
    }

    let menu = Menu::with_items(
        handle,
        &[
            &show_item,
            &mini_pill_item,
            &pause_item,
            &sep1,
            &eco_item,
            &gaming_item,
            &turbo_item,
            &max_fan_item,
            &sep2,
            &quit_item,
        ],
    )?;

    let initial_tooltip = format_tray_tooltip(&initial_profile, None, None, true, initially_paused);

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(&initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => {
                restore_main_window(app, true);
            }
            "tray_mini_pill" => {
                let state = app.state::<AppRuntimeState>();
                let currently_mini = state.mini_pill_mode.load(Ordering::Relaxed);
                let visible = state.window_visible.load(Ordering::Relaxed);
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
            "tray_profile_eco" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_cpu_limit(CpuLimitMode::Eco, None).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Perfil Silencio aplicado desde la bandeja."
                                        .to_string(),
                                },
                            );
                        }
                        Err(err) => {
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_profile_gaming" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_cpu_limit(CpuLimitMode::Gaming, None).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Perfil Equilibrado aplicado desde la bandeja."
                                        .to_string(),
                                },
                            );
                        }
                        Err(err) => {
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_profile_turbo" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_cpu_limit(CpuLimitMode::Turbo, None).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Perfil Turbo aplicado desde la bandeja.".to_string(),
                                },
                            );
                        }
                        Err(err) => {
                            let _ = app_handle
                                .emit("klementine://tray-notice", TrayNoticeEvent { message: err });
                        }
                    }
                });
            }
            "tray_profile_max_fan" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_max_fan(true).await {
                        Ok(hw) => {
                            apply_hardware_state_to_runtime(&app_handle, &hw);
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit("klementine://preset-cleared", ());
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Max Fan activado desde la bandeja.".to_string(),
                                },
                            );
                        }
                        Err(err) => {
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
                restore_main_window(tray.app_handle(), true);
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
    let started_minimized = std::env::args().any(|arg| arg == "--minimized");
    let initial_hw = read_hardware_state();
    let initial_profile = initial_hw.power_mode.es_label().to_string();

    let app = tauri::Builder::default()
        // Registrar single-instance ANTES de .setup() para que una segunda instancia
        // cierre de inmediato sin duplicar el icono de la bandeja ni reabrir la bienvenida.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            restore_main_window(app, true);
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(MetricsState::new())
        .manage(RecorderState::new())
        .manage(AppRuntimeState::new(started_minimized, &initial_profile))
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                if !started_minimized {
                    let _ = window.show();
                    let _ = window.maximize();
                    let _ = window.set_focus();
                }
            }

            if let Err(err) = setup_system_tray(app) {
                eprintln!("Aviso: no se pudo inicializar el icono en la bandeja del sistema: {err}");
            }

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
                        let _ = window.hide();
                        state.window_visible.store(false, Ordering::Relaxed);
                        let _ = app.emit(
                            "klementine://window-visibility",
                            WindowVisibilityEvent { visible: false },
                        );
                    }
                }
                tauri::WindowEvent::Focused(true) => {
                    let app = window.app_handle();
                    let state = app.state::<AppRuntimeState>();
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
