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
    get_hardware_state, set_battery_limiter, set_cpu_limit, set_fan_speeds, set_max_fan,
    set_power_mode, CpuLimitMode,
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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size, State};
use updater::{check_for_updates, install_app_update, restart_application};
use wallpapers::{extract_image_dominant_color, list_local_images};

const TRAY_ID: &str = "klementine-tray";
const MINI_PILL_MIN_WIDTH: f64 = 360.0;
const MINI_PILL_MIN_HEIGHT: f64 = 48.0;
const MINI_PILL_WIDTH: f64 = 520.0;
const MINI_PILL_HEIGHT: f64 = 56.0;
const NORMAL_MIN_WIDTH: f64 = 1020.0;
const NORMAL_MIN_HEIGHT: f64 = 600.0;
const NORMAL_DEFAULT_WIDTH: f64 = 1160.0;
const NORMAL_DEFAULT_HEIGHT: f64 = 660.0;

#[derive(Debug, Clone)]
struct SavedWindowGeometry {
    maximized: bool,
    size: Option<PhysicalSize<u32>>,
    position: Option<PhysicalPosition<i32>>,
}

struct AppRuntimeState {
    minimize_to_tray_on_close: AtomicBool,
    started_minimized: AtomicBool,
    monitoring_paused: AtomicBool,
    mini_pill_mode: AtomicBool,
    window_visible: AtomicBool,
    saved_geometry: Mutex<Option<SavedWindowGeometry>>,
    pause_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    mini_pill_menu_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

impl AppRuntimeState {
    fn new(started_minimized: bool) -> Self {
        Self {
            minimize_to_tray_on_close: AtomicBool::new(false),
            started_minimized: AtomicBool::new(started_minimized),
            monitoring_paused: AtomicBool::new(started_minimized),
            mini_pill_mode: AtomicBool::new(false),
            window_visible: AtomicBool::new(!started_minimized),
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
                "Salir de Modo Mini-Píldora"
            } else {
                "Modo Mini-Píldora"
            };
            let _ = item.set_text(label);
        }
    }
}

fn apply_mini_pill_mode(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    let state = app.state::<AppRuntimeState>();
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Ventana principal no encontrada.".to_string())?;

    let was_mini = state.mini_pill_mode.load(Ordering::Relaxed);

    if enabled {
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
        if was_maximized || window.is_maximized().unwrap_or(false) {
            let _ = window.unmaximize();
        }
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
        let _ = window.set_always_on_top(true);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();

        state.mini_pill_mode.store(true, Ordering::Relaxed);
        state.window_visible.store(true, Ordering::Relaxed);
    } else {
        let _ = window.set_always_on_top(false);
        let _ = window.set_maximizable(true);
        let _ = window.set_max_size(None::<Size>);
        let _ = window.set_resizable(true);
        let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(
            NORMAL_MIN_WIDTH,
            NORMAL_MIN_HEIGHT,
        ))));
        #[cfg(target_os = "linux")]
        {
            let win_clone = window.clone();
            let _ = app.run_on_main_thread(move || {
                use gtk::prelude::WidgetExt;
                if let Ok(gtk_win) = win_clone.gtk_window() {
                    gtk_win.set_size_request(-1, -1);
                }
            });
        }

        let saved = state
            .saved_geometry
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());

        match saved {
            Some(geom) if geom.maximized => {
                let _ = window.set_size(Size::Logical(LogicalSize::new(
                    NORMAL_DEFAULT_WIDTH,
                    NORMAL_DEFAULT_HEIGHT,
                )));
                let _ = window.maximize();
            }
            Some(geom) => {
                if let Some(size) = geom.size {
                    let _ = window.set_size(Size::Physical(size));
                } else {
                    let _ = window.set_size(Size::Logical(LogicalSize::new(
                        NORMAL_DEFAULT_WIDTH,
                        NORMAL_DEFAULT_HEIGHT,
                    )));
                }
                if let Some(pos) = geom.position {
                    let _ = window.set_position(tauri::Position::Physical(pos));
                }
            }
            None => {
                let _ = window.set_size(Size::Logical(LogicalSize::new(
                    NORMAL_DEFAULT_WIDTH,
                    NORMAL_DEFAULT_HEIGHT,
                )));
            }
        }

        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();

        state.mini_pill_mode.store(false, Ordering::Relaxed);
        state.window_visible.store(true, Ordering::Relaxed);
    }

    update_tray_menu_labels(&state);
    let _ = app.emit("klementine://mini-pill-changed", MiniPillEvent { enabled });
    let _ = app.emit(
        "klementine://window-visibility",
        WindowVisibilityEvent { visible: true },
    );

    Ok(enabled)
}

fn show_main_window(app: &AppHandle) {
    let state = app.state::<AppRuntimeState>();
    if state.mini_pill_mode.load(Ordering::Relaxed) {
        let _ = apply_mini_pill_mode(app, false);
        return;
    }

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        state.window_visible.store(true, Ordering::Relaxed);
        let _ = app.emit(
            "klementine://window-visibility",
            WindowVisibilityEvent { visible: true },
        );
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
    state: State<'_, AppRuntimeState>,
) {
    state.monitoring_paused.store(paused, Ordering::Relaxed);
    update_tray_menu_labels(&state);

    let tooltip = if paused {
        "Klementine · En pausa".to_string()
    } else {
        let cpu_label = match cpu_temp_c {
            Some(t) if t.is_finite() && t > 0.0 => format!("{}°C", t.round() as i32),
            _ => "—".to_string(),
        };
        let gpu_label = if dgpu_suspended {
            "Reposo".to_string()
        } else {
            match gpu_temp_c {
                Some(t) if t.is_finite() && t > 0.0 => format!("{}°C", t.round() as i32),
                _ => "0°C".to_string(),
            }
        };
        format!("Klementine · CPU {cpu_label} · GPU {gpu_label}")
    };

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

#[tauri::command]
fn send_thermal_notification(temp_c: i32, profile_label: String) {
    std::thread::spawn(move || {
        let body = format!(
            "CPU a {temp_c} °C sostenidos ({profile_label}). Considera cambiar a Gaming 90% o subir ventiladores."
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
    let state = handle.state::<AppRuntimeState>();
    let initially_paused = state.monitoring_paused.load(Ordering::Relaxed);

    let show_item = MenuItem::with_id(handle, "tray_show", "Mostrar Klementine", true, None::<&str>)?;
    let mini_pill_item = MenuItem::with_id(
        handle,
        "tray_mini_pill",
        "Modo Mini-Píldora",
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

    let eco_item = MenuItem::with_id(handle, "tray_profile_eco", "Eco (50%)", true, None::<&str>)?;
    let gaming_item = MenuItem::with_id(
        handle,
        "tray_profile_gaming",
        "Gaming 90%",
        true,
        None::<&str>,
    )?;
    let turbo_item = MenuItem::with_id(
        handle,
        "tray_profile_turbo",
        "Turbo 100%",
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

    let initial_tooltip = if initially_paused {
        "Klementine · En pausa"
    } else {
        "Klementine · Iniciando sensores"
    };

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(initial_tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => {
                show_main_window(app);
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
                if next_paused {
                    if let Some(tray) = app.tray_by_id(TRAY_ID) {
                        let _ = tray.set_tooltip(Some("Klementine · En pausa"));
                    }
                }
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
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Perfil Eco (50%) aplicado desde la bandeja."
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
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Perfil Gaming 90% aplicado desde la bandeja."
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
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Perfil Turbo 100% aplicado desde la bandeja."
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
            "tray_profile_max_fan" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    match set_max_fan(true).await {
                        Ok(hw) => {
                            let _ = app_handle.emit("klementine://hardware-changed", hw);
                            let _ = app_handle.emit(
                                "klementine://tray-notice",
                                TrayNoticeEvent {
                                    message: "Max Fan (100%) activado desde la bandeja."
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
            "tray_quit" => {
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
                show_main_window(tray.app_handle());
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

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(MetricsState::new())
        .manage(RecorderState::new())
        .manage(AppRuntimeState::new(started_minimized))
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_background_color(Some(tauri::window::Color(14, 14, 16, 255)));
                if !started_minimized {
                    let _ = window.show();
                    let _ = window.maximize();
                    let _ = window.set_focus();
                }
            }

            if let Err(err) = setup_system_tray(app) {
                eprintln!("Aviso: no se pudo inicializar el icono en la bandeja del sistema: {err}");
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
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
        .run(tauri::generate_context!())
        .expect("error while running Klementine application");
}
