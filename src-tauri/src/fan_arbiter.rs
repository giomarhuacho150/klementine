use crate::hardware::{
    apply_auto_curve_step_blocking, apply_fan_auto_any_backend_blocking,
    apply_fan_pct_any_backend_blocking, can_run_noninteractive_helper, compute_safe_auto_fan_pct,
    detect_fan_backend, is_ec_zero_auto_unsafe, read_active_fan_marker, read_cached_sysfs_fan_pct,
    read_current_auto_marker_pct, read_hardware_state, read_quick_cpu_temp_c,
    record_watchdog_user_intent, resolve_acer_sense_dir, shared_thermal_watchdog, FanBackendKind,
    FanMarkerKind, FanModeId, HardwareState, PowerModeId, SavedFanTarget,
};
use crate::profile::{collect_system_profile, DetectedGpu};
use crate::ui_state::{load_persisted_fan_curve_config, persist_fan_curve_config};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const HELPER_BIN_PATH: &str = "/usr/local/bin/klementine-helper";

static FAN_SHUTDOWN_REQUESTED: AtomicBool = AtomicBool::new(false);

pub fn request_fan_shutdown() {
    FAN_SHUTDOWN_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn is_fan_shutdown_requested() -> bool {
    FAN_SHUTDOWN_REQUESTED.load(Ordering::SeqCst)
}

pub fn should_restore_fan_auto_on_exit(
    mode: FanArbiterMode,
    preview_active: bool,
    watchdog_active: bool,
) -> bool {
    !watchdog_active && (preview_active || matches!(mode, FanArbiterMode::Curve))
}

pub const BREEZE_FAN_PCT: u8 = 55;
pub const TURBO_FAN_PCT: u8 = 85;
pub const MAX_FAN_PCT: u8 = 100;
pub const MIN_SAFE_CURVE_PCT: u8 = 20;
pub const MIN_EC_UNSAFE_PCT: u8 = 25;
pub const HIGH_TEMP_SAFETY_C: f32 = 85.0;
pub const HIGH_TEMP_SAFETY_FLOOR_PCT: u8 = 85;
pub const EMERGENCY_TEMP_SAFETY_C: f32 = 92.0;
pub const CURVE_WRITE_COOLDOWN_MS: u64 = 30_000;
pub const CURVE_WRITE_BYPASS_TEMP_C: f32 = 72.0;
pub const CURVE_WRITE_DEADBAND_PCT: u8 = 5;

pub fn effective_min_fan_pct(ec_zero_unsafe: bool) -> u8 {
    if ec_zero_unsafe {
        MIN_EC_UNSAFE_PCT
    } else {
        MIN_SAFE_CURVE_PCT
    }
}

pub(crate) fn log_fan_transition(
    action: &str,
    mode: &str,
    preset: &str,
    temp_c: f32,
    target_pct: u8,
    written_fan_speed: [u8; 2],
) {
    let (rpm_cpu, rpm_gpu) = crate::metrics::last_cached_fans_rpm();
    let temp_str = if temp_c.is_finite() && temp_c > 0.0 {
        format!("{temp_c:.1}C")
    } else {
        "n/a".to_string()
    };
    eprintln!(
        "[klementine::fan] action={action} mode={mode} preset={preset} temp={temp_str} target_pct={target_pct} written_fan_speed={},{} rpm_cpu={rpm_cpu} rpm_gpu={rpm_gpu}",
        written_fan_speed[0], written_fan_speed[1]
    );
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FanCurvePoint {
    pub temp_c: u8,
    pub fan_pct: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FanCurvePresetId {
    Silenciosa,
    Equilibrada,
    Gaming,
    Personalizada,
}

impl FanCurvePresetId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Silenciosa => "silenciosa",
            Self::Equilibrada => "equilibrada",
            Self::Gaming => "gaming",
            Self::Personalizada => "personalizada",
        }
    }
}

impl Default for FanCurvePresetId {
    fn default() -> Self {
        Self::Equilibrada
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FanCurveConfig {
    #[serde(default)]
    pub preset: FanCurvePresetId,
    #[serde(default = "default_balanced_curve_points")]
    pub points: Vec<FanCurvePoint>,
    #[serde(default = "default_hysteresis_c")]
    pub hysteresis_c: u8,
    #[serde(default = "default_smoothing_secs")]
    pub smoothing_secs: u8,
}

fn default_hysteresis_c() -> u8 {
    5
}

fn default_smoothing_secs() -> u8 {
    7
}

pub fn default_points_for_preset(preset: FanCurvePresetId) -> Vec<FanCurvePoint> {
    match preset {
        FanCurvePresetId::Silenciosa => vec![
            FanCurvePoint { temp_c: 45, fan_pct: 20 },
            FanCurvePoint { temp_c: 65, fan_pct: 24 },
            FanCurvePoint { temp_c: 75, fan_pct: 38 },
            FanCurvePoint { temp_c: 85, fan_pct: 62 },
            FanCurvePoint { temp_c: 92, fan_pct: 88 },
        ],
        FanCurvePresetId::Equilibrada | FanCurvePresetId::Personalizada => vec![
            FanCurvePoint { temp_c: 45, fan_pct: 25 },
            FanCurvePoint { temp_c: 62, fan_pct: 32 },
            FanCurvePoint { temp_c: 75, fan_pct: 50 },
            FanCurvePoint { temp_c: 85, fan_pct: 75 },
            FanCurvePoint { temp_c: 92, fan_pct: 95 },
        ],
        FanCurvePresetId::Gaming => vec![
            FanCurvePoint { temp_c: 45, fan_pct: 35 },
            FanCurvePoint { temp_c: 65, fan_pct: 55 },
            FanCurvePoint { temp_c: 78, fan_pct: 80 },
            FanCurvePoint { temp_c: 88, fan_pct: 100 },
        ],
    }
}

fn default_balanced_curve_points() -> Vec<FanCurvePoint> {
    default_points_for_preset(FanCurvePresetId::Equilibrada)
}

impl Default for FanCurveConfig {
    fn default() -> Self {
        Self {
            preset: FanCurvePresetId::Equilibrada,
            points: default_balanced_curve_points(),
            hysteresis_c: default_hysteresis_c(),
            smoothing_secs: default_smoothing_secs(),
        }
    }
}

pub fn sanitize_curve_config_with_min(raw: FanCurveConfig, min_pct: u8) -> FanCurveConfig {
    let hysteresis_c = 5;
    let smoothing_secs = raw.smoothing_secs.clamp(6, 8);
    let floor = min_pct.clamp(MIN_SAFE_CURVE_PCT, 100);

    let mut pts: Vec<FanCurvePoint> = if raw.points.len() >= 2 {
        raw.points
            .into_iter()
            .take(8)
            .map(|p| FanCurvePoint {
                temp_c: p.temp_c.clamp(30, 100),
                fan_pct: p.fan_pct.clamp(floor, 100),
            })
            .collect()
    } else {
        default_points_for_preset(raw.preset)
            .into_iter()
            .map(|p| FanCurvePoint {
                temp_c: p.temp_c,
                fan_pct: p.fan_pct.clamp(floor, 100),
            })
            .collect()
    };

    pts.sort_by_key(|p| p.temp_c);

    // Garantiza temperaturas estrictamente crecientes (mín. 2 °C entre nodos)
    for i in 1..pts.len() {
        let min_next = pts[i - 1].temp_c.saturating_add(2).min(100);
        if pts[i].temp_c < min_next {
            pts[i].temp_c = min_next;
        }
    }

    FanCurveConfig {
        preset: raw.preset,
        points: pts,
        hysteresis_c,
        smoothing_secs,
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ManualFanPreset {
    Breeze,
    Turbo,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum FanArbiterMode {
    Auto,
    Curve,
    Manual {
        percent: u8,
        #[serde(default)]
        preset: Option<ManualFanPreset>,
    },
    MaxFan,
}

impl FanArbiterMode {
    pub fn to_fan_mode_id(self) -> FanModeId {
        match self {
            Self::Auto => FanModeId::Auto,
            Self::Curve => FanModeId::Curve,
            Self::MaxFan => FanModeId::Max,
            Self::Manual { preset, percent } => match preset {
                Some(ManualFanPreset::Breeze) => FanModeId::Breeze,
                Some(ManualFanPreset::Turbo) => FanModeId::Turbo,
                Some(ManualFanPreset::Custom) => FanModeId::Manual,
                None => {
                    if percent == BREEZE_FAN_PCT {
                        FanModeId::Breeze
                    } else if percent == TURBO_FAN_PCT {
                        FanModeId::Turbo
                    } else if percent >= MAX_FAN_PCT {
                        FanModeId::Max
                    } else {
                        FanModeId::Manual
                    }
                }
            },
        }
    }

    pub fn preset_metadata(self) -> Option<ManualFanPreset> {
        match self {
            Self::Manual { preset, .. } => preset,
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetFanArbiterModeRequest {
    /// `"auto" | "curve" | "breeze" | "turbo" | "max" | "manual"`
    pub mode: String,
    #[serde(default)]
    pub percent: Option<u8>,
}

impl SetFanArbiterModeRequest {
    pub fn into_arbiter_mode(self) -> Result<FanArbiterMode, String> {
        match self.mode.trim().to_ascii_lowercase().as_str() {
            "auto" => Ok(FanArbiterMode::Auto),
            "curve" | "curva" => Ok(FanArbiterMode::Curve),
            "breeze" | "brisa" => Ok(FanArbiterMode::Manual {
                percent: BREEZE_FAN_PCT,
                preset: Some(ManualFanPreset::Breeze),
            }),
            "turbo" => Ok(FanArbiterMode::Manual {
                percent: TURBO_FAN_PCT,
                preset: Some(ManualFanPreset::Turbo),
            }),
            "max" | "maxfan" | "max_fan" => Ok(FanArbiterMode::MaxFan),
            "manual" => {
                let pct = self.percent.unwrap_or(55);
                if pct == 0 {
                    Ok(FanArbiterMode::Auto)
                } else {
                    Ok(FanArbiterMode::Manual {
                        percent: pct.clamp(MIN_SAFE_CURVE_PCT, 100),
                        preset: Some(ManualFanPreset::Custom),
                    })
                }
            }
            other => Err(format!("Modo de ventilación no reconocido: {other}")),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FanArbiterSnapshot {
    pub revision: u64,
    pub mode: FanModeId,
    pub arbiter_mode: FanArbiterMode,
    pub target_pct: u8,
    pub min_fan_pct: u8,
    pub ec_zero_auto_unsafe: bool,
    pub applied_fan_pct: [u8; 2],
    pub active_preset: Option<ManualFanPreset>,
    pub curve: FanCurveConfig,
    pub backend: FanBackendKind,
    pub writable: bool,
    pub watchdog_active: bool,
    pub preview_active: bool,
    pub last_eval_temp_c: Option<f32>,
    pub last_smoothed_temp_c: Option<f32>,
    pub hardware: HardwareState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FanCurveEvaluation {
    pub raw_pct: u8,
    pub target_pct: u8,
    pub min_fan_pct: u8,
    pub clamped_by_min: bool,
    pub clamped_by_safety: bool,
}

/// Evaluación determinista única de la curva (fuente de verdad para UI y backend).
pub fn evaluate_curve_point_for_hardware(
    points: &[FanCurvePoint],
    temp_c: f32,
    ec_zero_unsafe: bool,
) -> FanCurveEvaluation {
    let min_fan_pct = effective_min_fan_pct(ec_zero_unsafe);
    let raw_pct = interpolate_curve(points, temp_c);
    let target_pct = apply_safety_floor(raw_pct, temp_c, ec_zero_unsafe);
    let clamped_by_safety = temp_c.is_finite()
        && (temp_c >= EMERGENCY_TEMP_SAFETY_C
            || (temp_c >= HIGH_TEMP_SAFETY_C && raw_pct < HIGH_TEMP_SAFETY_FLOOR_PCT));
    let clamped_by_min = !clamped_by_safety && target_pct > raw_pct && target_pct == min_fan_pct;

    FanCurveEvaluation {
        raw_pct,
        target_pct,
        min_fan_pct,
        clamped_by_min,
        clamped_by_safety,
    }
}

#[tauri::command]
pub fn evaluate_fan_curve_target(
    points: Vec<FanCurvePoint>,
    temp_c: f32,
) -> FanCurveEvaluation {
    evaluate_curve_point_for_hardware(&points, temp_c, is_ec_zero_auto_unsafe())
}

/// Interpolación lineal pura entre puntos ordenados `(temp_c, fan_pct)`.
pub fn interpolate_curve(points: &[FanCurvePoint], temp_c: f32) -> u8 {
    if points.is_empty() {
        return 45;
    }
    let t = if temp_c.is_finite() { temp_c } else { 50.0 };

    if t <= points[0].temp_c as f32 {
        return points[0].fan_pct;
    }
    let last = &points[points.len() - 1];
    if t >= last.temp_c as f32 {
        return last.fan_pct;
    }

    for pair in points.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let ta = a.temp_c as f32;
        let tb = b.temp_c as f32;
        if t >= ta && t <= tb {
            let span = (tb - ta).max(0.001);
            let ratio = ((t - ta) / span).clamp(0.0, 1.0);
            let interp = a.fan_pct as f32 + ratio * (b.fan_pct as f32 - a.fan_pct as f32);
            return interp.round().clamp(0.0, 100.0) as u8;
        }
    }

    last.fan_pct
}

/// Piso de seguridad térmico ineludible: jamás permite 0% y fuerza alta velocidad bajo calor extremo.
pub fn apply_safety_floor(raw_pct: u8, raw_temp_c: f32, ec_zero_unsafe: bool) -> u8 {
    let t = if raw_temp_c.is_finite() {
        raw_temp_c
    } else {
        50.0
    };

    if t >= EMERGENCY_TEMP_SAFETY_C {
        return 100;
    }

    let min_floor = if t >= HIGH_TEMP_SAFETY_C {
        HIGH_TEMP_SAFETY_FLOOR_PCT
    } else if ec_zero_unsafe {
        MIN_EC_UNSAFE_PCT
    } else {
        MIN_SAFE_CURVE_PCT
    };

    raw_pct.clamp(min_floor, 100)
}

/// Calcula el porcentaje seguro para la audición temporal (`Probar 5 s`),
/// respetando siempre el bloqueo de `0,0` y los pisos de emergencia (>=85 °C / >=92 °C).
pub fn compute_preview_target_pct(
    requested_pct: u8,
    current_temp_c: f32,
    ec_zero_unsafe: bool,
) -> u8 {
    apply_safety_floor(requested_pct, current_temp_c, ec_zero_unsafe)
}

#[derive(Debug, Clone, PartialEq)]
pub struct CurveStepDecision {
    pub raw_max_temp_c: f32,
    pub smoothed_temp_c: f32,
    pub target_pct: u8,
    pub should_write: bool,
}

#[derive(Debug, Clone, Default)]
pub struct CurveRuntimeTracker {
    samples: VecDeque<(u64, f32)>,
    last_applied_pct: Option<u8>,
    last_applied_pair: Option<[u8; 2]>,
}

impl CurveRuntimeTracker {
    pub fn new() -> Self {
        Self {
            samples: VecDeque::with_capacity(12),
            last_applied_pct: None,
            last_applied_pair: None,
        }
    }

    pub fn reset(&mut self) {
        self.samples.clear();
        self.last_applied_pct = None;
        self.last_applied_pair = None;
    }

    pub fn set_applied_pct(&mut self, pct: u8) {
        self.last_applied_pct = Some(pct);
        self.last_applied_pair = Some([pct, pct]);
    }

    pub fn mark_applied(&mut self, pair: [u8; 2]) {
        self.last_applied_pct = Some(pair[0].max(pair[1]));
        self.last_applied_pair = Some(pair);
    }

    pub fn last_applied_pct(&self) -> Option<u8> {
        self.last_applied_pct
    }

    pub fn push_and_smooth(&mut self, now_ms: u64, raw_temp_c: f32, smoothing_secs: u8) -> f32 {
        let clamped_temp = if raw_temp_c.is_finite() && raw_temp_c > 0.0 {
            raw_temp_c.clamp(15.0, 125.0)
        } else {
            50.0
        };

        self.samples.push_back((now_ms, clamped_temp));

        let window_ms = (smoothing_secs as u64).saturating_mul(1000);
        if window_ms == 0 {
            while self.samples.len() > 1 {
                self.samples.pop_front();
            }
            return clamped_temp;
        }

        // Retiene muestras dentro de la ventana temporal configurada (6-8 s).
        let cutoff = now_ms.saturating_sub(window_ms);
        while self.samples.len() > 1 {
            if let Some(&(ts, _)) = self.samples.front() {
                if ts < cutoff {
                    self.samples.pop_front();
                    continue;
                }
            }
            break;
        }
        while self.samples.len() > 10 {
            self.samples.pop_front();
        }

        // Emergencia térmica (>= 92 °C): omite retardo de suavizado para actuar de inmediato
        if clamped_temp >= EMERGENCY_TEMP_SAFETY_C {
            return clamped_temp;
        }

        let sum: f32 = self.samples.iter().map(|&(_, v)| v).sum();
        sum / (self.samples.len().max(1) as f32)
    }

    pub fn evaluate_step(
        &mut self,
        now_ms: u64,
        cpu_temp_c: f32,
        gpu_temp_c: f32,
        dgpu_suspended: bool,
        config: &FanCurveConfig,
        ec_zero_unsafe: bool,
    ) -> CurveStepDecision {
        let valid_cpu = if cpu_temp_c.is_finite() && cpu_temp_c > 0.0 {
            cpu_temp_c
        } else {
            50.0
        };
        let valid_gpu = if !dgpu_suspended && gpu_temp_c.is_finite() && gpu_temp_c > 0.0 {
            gpu_temp_c
        } else {
            0.0
        };
        let raw_max_temp_c = valid_cpu.max(valid_gpu);

        let smoothed_temp_c = self.push_and_smooth(now_ms, raw_max_temp_c, config.smoothing_secs);
        let up_target = interpolate_curve(&config.points, smoothed_temp_c);

        let hysteresis_applied = match self.last_applied_pct {
            None => up_target,
            Some(prev) if up_target >= prev => up_target,
            Some(prev) => {
                // Al bajar temperatura, evalúa con desplazamiento +histéresis para sostener RPM
                // hasta que enfríe claramente por debajo del margen elegido.
                let hold_target = interpolate_curve(
                    &config.points,
                    smoothed_temp_c + config.hysteresis_c as f32,
                );
                prev.min(hold_target)
            }
        };

        let target_pct = apply_safety_floor(hysteresis_applied, raw_max_temp_c, ec_zero_unsafe);
        let min_floor = effective_min_fan_pct(ec_zero_unsafe);

        let should_write = match self.last_applied_pct {
            None => true,
            Some(prev) if target_pct == prev => false,
            Some(prev) => {
                if raw_max_temp_c >= HIGH_TEMP_SAFETY_C && target_pct > prev {
                    true
                } else if target_pct == 100 && prev < 100 {
                    true
                } else if target_pct == min_floor && prev > min_floor {
                    // Always allow settling cleanly back down to the curve's quiet floor once cooled.
                    true
                } else {
                    target_pct.abs_diff(prev) >= CURVE_WRITE_DEADBAND_PCT
                }
            }
        };

        CurveStepDecision {
            raw_max_temp_c,
            smoothed_temp_c,
            target_pct,
            should_write,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PreviewSavedState {
    pub mode: FanArbiterMode,
    pub last_written_pct: Option<[u8; 2]>,
    pub auto_marker_pct: Option<u8>,
    pub curve_tracker: CurveRuntimeTracker,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewRestoreWrite {
    AutoFull,
    AutoSafeStep(u8),
    DirectPct([u8; 2]),
}

/// Calcula de forma determinista el único comando de restauración al finalizar «Probar 5 s».
/// Restaura el objetivo exacto anterior sin reiniciar la ventana de suavizado ni disparar
/// escrituras transitorias de `platform_profile`, manteniendo intactos los pisos térmicos (>=85 °C / >=92 °C).
pub fn compute_preview_restore_write(
    saved: &PreviewSavedState,
    curve: &FanCurveConfig,
    current_max_temp_c: f32,
    ec_zero_unsafe: bool,
) -> (PreviewRestoreWrite, Option<[u8; 2]>) {
    match saved.mode {
        FanArbiterMode::Curve => {
            let prior_pct = saved
                .curve_tracker
                .last_applied_pct()
                .or_else(|| saved.last_written_pct.map(|p| p[0]))
                .unwrap_or_else(|| interpolate_curve(&curve.points, current_max_temp_c));
            let safe_pct = apply_safety_floor(prior_pct, current_max_temp_c, ec_zero_unsafe);
            (
                PreviewRestoreWrite::DirectPct([safe_pct, safe_pct]),
                Some([safe_pct, safe_pct]),
            )
        }
        FanArbiterMode::Manual { percent, .. } => {
            let [raw_c, raw_g] = saved.last_written_pct.unwrap_or([percent, percent]);
            let safe_c = apply_safety_floor(raw_c, current_max_temp_c, ec_zero_unsafe);
            let safe_g = apply_safety_floor(raw_g, current_max_temp_c, ec_zero_unsafe);
            (
                PreviewRestoreWrite::DirectPct([safe_c, safe_g]),
                Some([safe_c, safe_g]),
            )
        }
        FanArbiterMode::MaxFan => (
            PreviewRestoreWrite::DirectPct([MAX_FAN_PCT, MAX_FAN_PCT]),
            Some([MAX_FAN_PCT, MAX_FAN_PCT]),
        ),
        FanArbiterMode::Auto => {
            if ec_zero_unsafe {
                if let Some(prior_auto_pct) = saved.auto_marker_pct {
                    let safe_pct =
                        apply_safety_floor(prior_auto_pct, current_max_temp_c, true);
                    return (PreviewRestoreWrite::AutoSafeStep(safe_pct), None);
                }
            }
            (PreviewRestoreWrite::AutoFull, None)
        }
    }
}

#[derive(Debug, Clone)]
pub struct FanArbiterState {
    pub revision: u64,
    pub mode: FanArbiterMode,
    pub last_written_pct: Option<[u8; 2]>,
    pub curve: FanCurveConfig,
    pub curve_tracker: CurveRuntimeTracker,
    pub last_eval_temp_c: Option<f32>,
    pub last_smoothed_temp_c: Option<f32>,
    pub preview_active: bool,
    pub preview_gen: u64,
    pub preview_saved_state: Option<PreviewSavedState>,
}

impl FanArbiterState {
    fn new() -> Self {
        let min_pct = effective_min_fan_pct(is_ec_zero_auto_unsafe());
        let curve = load_persisted_fan_curve_config()
            .map(|cfg| sanitize_curve_config_with_min(cfg, min_pct))
            .unwrap_or_else(|| sanitize_curve_config_with_min(FanCurveConfig::default(), min_pct));
        Self {
            revision: 1,
            mode: FanArbiterMode::Auto,
            last_written_pct: None,
            curve,
            curve_tracker: CurveRuntimeTracker::new(),
            last_eval_temp_c: None,
            last_smoothed_temp_c: None,
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        }
    }

    pub fn transition_mode(&mut self, next: FanArbiterMode, written_pct: Option<[u8; 2]>) {
        if self.mode != next {
            self.curve_tracker.reset();
            self.last_smoothed_temp_c = None;
        }
        self.mode = next;
        self.last_written_pct = written_pct;
        // Cualquier cambio explícito de modo anula una prueba temporal en curso
        self.preview_active = false;
        self.preview_saved_state = None;
        self.preview_gen = self.preview_gen.wrapping_add(1);
        self.revision = self.revision.wrapping_add(1);
        if let Some([p, _]) = written_pct {
            if matches!(next, FanArbiterMode::Curve) {
                self.curve_tracker.set_applied_pct(p);
            }
        }
    }

    /// Aplica una nueva curva/preajuste de forma atómica preservando el modo `Curve` activo
    /// cuando ya estaba encendido o cuando se solicita activarlo, sin paso intermedio a `Auto`.
    pub fn commit_curve_config(
        &mut self,
        sanitized: FanCurveConfig,
        activate_curve: bool,
        applied: Option<(u8, CurveRuntimeTracker, f32, f32)>,
    ) {
        self.curve = sanitized;
        if activate_curve || self.mode == FanArbiterMode::Curve {
            self.mode = FanArbiterMode::Curve;
            self.preview_active = false;
            self.preview_saved_state = None;
            self.preview_gen = self.preview_gen.wrapping_add(1);
            if let Some((target_pct, tracker, eval_temp, smoothed_temp)) = applied {
                self.last_written_pct = Some([target_pct, target_pct]);
                self.curve_tracker = tracker;
                self.last_eval_temp_c = Some(eval_temp);
                self.last_smoothed_temp_c = Some(smoothed_temp);
            } else {
                self.curve_tracker.reset();
                self.last_smoothed_temp_c = None;
            }
        } else {
            self.curve_tracker.reset();
            self.last_smoothed_temp_c = None;
        }
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn begin_preview(&mut self, safe_pct: u8, current_auto_pct: Option<u8>) -> u64 {
        if !self.preview_active {
            self.preview_saved_state = Some(PreviewSavedState {
                mode: self.mode,
                last_written_pct: self.last_written_pct,
                auto_marker_pct: current_auto_pct,
                curve_tracker: self.curve_tracker.clone(),
            });
        }
        self.preview_active = true;
        self.preview_gen = self.preview_gen.wrapping_add(1);
        self.last_written_pct = Some([safe_pct, safe_pct]);
        self.revision = self.revision.wrapping_add(1);
        self.preview_gen
    }

    pub fn peek_preview_restore(&self, expected_gen: Option<u64>) -> Option<(u64, PreviewSavedState, FanCurveConfig)> {
        if !self.preview_active {
            return None;
        }
        if let Some(gen) = expected_gen {
            if self.preview_gen != gen {
                return None;
            }
        }
        let saved = self.preview_saved_state.clone()?;
        Some((self.preview_gen, saved, self.curve.clone()))
    }

    pub fn finish_preview_restore(
        &mut self,
        expected_gen: u64,
        saved: PreviewSavedState,
        restored_written_pct: Option<[u8; 2]>,
    ) -> bool {
        if !self.preview_active || self.preview_gen != expected_gen {
            return false;
        }
        self.preview_active = false;
        self.preview_saved_state = None;
        self.preview_gen = self.preview_gen.wrapping_add(1);
        self.mode = saved.mode;
        self.last_written_pct = restored_written_pct;
        self.curve_tracker = saved.curve_tracker;
        if let (FanArbiterMode::Curve, Some([p, _])) = (self.mode, restored_written_pct) {
            self.curve_tracker.set_applied_pct(p);
        }
        self.revision = self.revision.wrapping_add(1);
        true
    }

    /// Detiene cualquier curva de software o audición temporal activa al salir de Klementine,
    /// indicando si el hardware debe restaurarse a `fan-auto` (respetando siempre el watchdog térmico).
    pub fn prepare_exit_teardown(&mut self, watchdog_active: bool) -> bool {
        let needs_auto_restore =
            should_restore_fan_auto_on_exit(self.mode, self.preview_active, watchdog_active);
        if self.preview_active || matches!(self.mode, FanArbiterMode::Curve) {
            self.transition_mode(FanArbiterMode::Auto, None);
        }
        needs_auto_restore
    }
}

fn fan_apply_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Default)]
struct CurveWriteGate {
    last_target: Option<[u8; 2]>,
    last_write_at: Option<Instant>,
}

fn shared_curve_write_gate() -> &'static Mutex<CurveWriteGate> {
    static GATE: OnceLock<Mutex<CurveWriteGate>> = OnceLock::new();
    GATE.get_or_init(|| Mutex::new(CurveWriteGate::default()))
}

fn automatic_write_allowed(
    previous: Option<[u8; 2]>,
    target: [u8; 2],
    cooldown_elapsed: bool,
    max_temp_c: f32,
) -> bool {
    let Some(previous) = previous else {
        return true;
    };
    if target == previous {
        return false;
    }
    if cooldown_elapsed {
        return true;
    }
    let only_increases = target[0] >= previous[0]
        && target[1] >= previous[1]
        && (target[0] > previous[0] || target[1] > previous[1]);
    max_temp_c.is_finite()
        && (max_temp_c >= HIGH_TEMP_SAFETY_C || max_temp_c > CURVE_WRITE_BYPASS_TEMP_C)
        && only_increases
}

#[cfg(test)]
fn reset_curve_write_gate() {
    if let Ok(mut gate) = shared_curve_write_gate().lock() {
        *gate = CurveWriteGate::default();
    }
}

pub(crate) fn record_fan_write_gate_auto(applied: [u8; 2]) {
    if let Ok(mut gate) = shared_curve_write_gate().lock() {
        if applied == [0, 0] {
            gate.last_target = None;
            gate.last_write_at = None;
        } else {
            gate.last_target = Some(applied);
            gate.last_write_at = Some(Instant::now());
        }
    }
}

/// Gate para ticks automáticos en segundo plano (curva de usuario / Safe Auto):
/// evita escrituras redundantes y aplica el cooldown de 30 s (salvo subidas > 72 °C o >= 85 °C)
/// para mantener PipeWire libre de tics de audio en `linuwu_sense`.
pub fn with_automatic_fan_write_gate<F>(
    requested: [u8; 2],
    max_temp_c: f32,
    write: F,
) -> Result<([u8; 2], bool), String>
where
    F: FnOnce([u8; 2]) -> Result<(), String>,
{
    let target = [requested[0].min(100), requested[1].min(100)];
    let mut gate = shared_curve_write_gate()
        .lock()
        .map_err(|_| "Error interno accediendo al bloqueo de escritura de la curva.".to_string())?;

    if let Some(previous) = gate.last_target {
        let cooldown_elapsed = gate
            .last_write_at
            .is_none_or(|last| last.elapsed() >= Duration::from_millis(CURVE_WRITE_COOLDOWN_MS));
        if !automatic_write_allowed(Some(previous), target, cooldown_elapsed, max_temp_c) {
            return Ok((previous, false));
        }
    }

    write(target)?;
    gate.last_target = Some(target);
    gate.last_write_at = Some(Instant::now());
    Ok((target, true))
}

/// Escritura explícita solicitada por el usuario o por una emergencia del watchdog:
/// jamás queda bloqueada por el cooldown de 30 s, pero evita escribir si el hardware y el
/// marcador ya coinciden con `requested` (salvo cuando `force_write` exige sincronizar marcador).
pub fn with_explicit_fan_write<F>(
    requested: [u8; 2],
    force_write: bool,
    write: F,
) -> Result<([u8; 2], bool), String>
where
    F: FnOnce([u8; 2]) -> Result<(), String>,
{
    let target = [requested[0].min(100), requested[1].min(100)];
    let mut gate = shared_curve_write_gate()
        .lock()
        .map_err(|_| "Error interno accediendo al bloqueo de escritura de la curva.".to_string())?;

    if !force_write && gate.last_target == Some(target) {
        return Ok((target, false));
    }

    write(target)?;
    gate.last_target = Some(target);
    gate.last_write_at = Some(Instant::now());
    Ok((target, true))
}

fn needs_manual_marker_sync(target: [u8; 2]) -> bool {
    !matches!(read_active_fan_marker(), Some(FanMarkerKind::Manual(p)) if p == target)
}

fn apply_curve_target_automatic_blocking(
    requested_pct: u8,
    max_temp_c: f32,
) -> Result<([u8; 2], bool), String> {
    with_automatic_fan_write_gate([requested_pct, requested_pct], max_temp_c, |[cpu, gpu]| {
        apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
    })
}

fn apply_curve_target_explicit_blocking(requested_pct: u8) -> Result<([u8; 2], bool), String> {
    let target = [requested_pct, requested_pct];
    let force = needs_manual_marker_sync(target);
    with_explicit_fan_write(target, force, |[cpu, gpu]| {
        apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
    })
}

fn cached_dedicated_gpu() -> Option<&'static DetectedGpu> {
    static DEDICATED_GPU: OnceLock<Option<DetectedGpu>> = OnceLock::new();
    DEDICATED_GPU
        .get_or_init(|| {
            collect_system_profile()
                .gpus
                .into_iter()
                .find(|g| g.kind == "dedicated")
        })
        .as_ref()
}

pub fn shared_fan_arbiter() -> &'static Mutex<FanArbiterState> {
    static ARBITER: OnceLock<Mutex<FanArbiterState>> = OnceLock::new();
    ARBITER.get_or_init(|| Mutex::new(FanArbiterState::new()))
}

pub fn is_arbiter_in_auto_mode() -> bool {
    shared_fan_arbiter()
        .lock()
        .ok()
        .is_none_or(|g| g.mode == FanArbiterMode::Auto)
}

pub fn is_arbiter_in_curve_mode() -> bool {
    if is_fan_shutdown_requested() {
        return false;
    }
    shared_fan_arbiter()
        .lock()
        .ok()
        .is_some_and(|g| g.mode == FanArbiterMode::Curve && !g.preview_active)
}

fn try_lock_within<T>(
    mutex: &Mutex<T>,
    max_wait: Duration,
) -> Option<std::sync::MutexGuard<'_, T>> {
    let deadline = Instant::now() + max_wait;
    loop {
        match mutex.try_lock() {
            Ok(guard) => return Some(guard),
            Err(std::sync::TryLockError::Poisoned(e)) => return Some(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(8));
            }
        }
    }
}

fn run_helper_with_short_timeout(args: &[&str], timeout: Duration) -> bool {
    let Ok(mut child) = Command::new("pkexec")
        .arg(HELPER_BIN_PATH)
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
            Ok(Some(st)) => return st.success(),
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                std::thread::sleep(Duration::from_millis(12));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Detiene la curva térmica sin riesgo de deadlock de `Mutex` y restaura `fan-auto` con timeout corto
/// si la curva de usuario o una prueba temporal estaban activas (respetando `km-thermal-watchdog`).
pub fn teardown_fan_control_on_exit_blocking(timeout: Duration) {
    let start = Instant::now();
    request_fan_shutdown();

    let watchdog_active = try_lock_within(shared_thermal_watchdog(), Duration::from_millis(80))
        .is_some_and(|w| w.is_active());

    let needs_auto_restore = match try_lock_within(shared_fan_arbiter(), Duration::from_millis(120))
    {
        Some(mut guard) => guard.prepare_exit_teardown(watchdog_active),
        None => false,
    };

    if !needs_auto_restore {
        return;
    }

    let (backend, writable) = detect_fan_backend();
    if !writable {
        return;
    }

    let _apply_guard = try_lock_within(fan_apply_lock(), Duration::from_millis(120));
    let remaining = timeout.saturating_sub(start.elapsed());
    if remaining.is_zero() {
        return;
    }

    if resolve_acer_sense_dir().is_some() || matches!(backend, FanBackendKind::LinuwuSense) {
        if !can_run_noninteractive_helper() {
            return;
        }
        let supports_v13 = std::fs::read_to_string(HELPER_BIN_PATH)
            .ok()
            .is_some_and(|s| s.contains("fan-auto") && s.contains("fan-watchdog"));
        if supports_v13 {
            let _ = run_helper_with_short_timeout(&["fan-auto", "balanced"], remaining);
            record_fan_write_gate_auto([0, 0]);
        } else if is_ec_zero_auto_unsafe() {
            let pct = compute_safe_auto_fan_pct(read_quick_cpu_temp_c(), None);
            let pct_s = pct.to_string();
            let _ = run_helper_with_short_timeout(&["fan-speed", &pct_s, &pct_s], remaining);
            record_fan_write_gate_auto([pct, pct]);
        } else {
            let _ = run_helper_with_short_timeout(&["fan-speed", "0", "0"], remaining);
            record_fan_write_gate_auto([0, 0]);
        }
        log_fan_transition(
            "exit_teardown",
            "auto",
            "none",
            read_quick_cpu_temp_c(),
            0,
            [0, 0],
        );
        return;
    }

    let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
    let _ = std::thread::Builder::new()
        .name("km-fan-auto-restore".to_string())
        .spawn(move || {
            let _ = apply_fan_auto_any_backend_blocking("balanced");
            let _ = tx.send(());
        });
    let _ = rx.recv_timeout(remaining);
}

/// Resuelve el estado lógico de ventilación consultando primero el árbitro autoritativo
/// y respetando cualquier cambio externo real en sysfs.
pub fn resolve_authoritative_fan_state(
    raw_sysfs_pct: [u8; 2],
    marker: Option<FanMarkerKind>,
    has_linuwu: bool,
) -> (FanModeId, [u8; 2], bool) {
    let arbiter = shared_fan_arbiter().lock().ok();
    if let Some(state) = arbiter {
        match state.mode {
            FanArbiterMode::Curve => {
                let pct = state
                    .curve_tracker
                    .last_applied_pct()
                    .or_else(|| state.last_written_pct.map(|p| p[0]))
                    .unwrap_or(raw_sysfs_pct[0]);
                return (FanModeId::Curve, [pct, pct], false);
            }
            FanArbiterMode::MaxFan => {
                // Si el usuario o un script externo bajó fan_speed fuera de Klementine, respeta sysfs
                if has_linuwu
                    && state.last_written_pct.is_some()
                    && raw_sysfs_pct != [100, 100]
                    && marker != Some(FanMarkerKind::Watchdog(raw_sysfs_pct))
                {
                    return fallback_sysfs_classify(raw_sysfs_pct, marker);
                }
                return (FanModeId::Max, [100, 100], true);
            }
            FanArbiterMode::Manual { percent, preset } => {
                let expected = state.last_written_pct.unwrap_or([percent, percent]);
                if has_linuwu && state.last_written_pct.is_some() && raw_sysfs_pct != expected {
                    // Respetar intervención de watchdog o cambio externo real
                    return fallback_sysfs_classify(raw_sysfs_pct, marker);
                }
                let mode_id = FanArbiterMode::Manual { percent, preset }.to_fan_mode_id();
                return (mode_id, expected, percent >= 100);
            }
            FanArbiterMode::Auto => {
                // En Auto, delega a la resolución segura existente (protección auto:25,25 en ANV15)
                if let Some(FanMarkerKind::Auto(expected_pct)) = marker {
                    if raw_sysfs_pct == expected_pct {
                        return (FanModeId::Auto, [0, 0], false);
                    }
                }
                if !has_linuwu {
                    return (FanModeId::Auto, [0, 0], false);
                }
                return fallback_sysfs_classify(raw_sysfs_pct, marker);
            }
        }
    }

    fallback_sysfs_classify(raw_sysfs_pct, marker)
}

fn fallback_sysfs_classify(
    raw_sysfs_pct: [u8; 2],
    marker: Option<FanMarkerKind>,
) -> (FanModeId, [u8; 2], bool) {
    if let Some(FanMarkerKind::Auto(expected_pct)) = marker {
        if raw_sysfs_pct == expected_pct {
            return (FanModeId::Auto, [0, 0], false);
        }
    }
    let max_fan = raw_sysfs_pct == [100, 100];
    let mode = match raw_sysfs_pct {
        [0, 0] => FanModeId::Auto,
        [50, 50] | [55, 55] => FanModeId::Breeze,
        [85, 85] => FanModeId::Turbo,
        [100, 100] => FanModeId::Max,
        _ => FanModeId::Manual,
    };
    (mode, raw_sysfs_pct, max_fan)
}

pub fn sync_arbiter_from_power_mode(mode: PowerModeId) {
    if let Ok(mut guard) = shared_fan_arbiter().lock() {
        match mode {
            PowerModeId::Quiet | PowerModeId::Balanced => {
                guard.transition_mode(FanArbiterMode::Auto, None);
            }
            PowerModeId::Turbo => {
                guard.transition_mode(
                    FanArbiterMode::Manual {
                        percent: 80,
                        preset: Some(ManualFanPreset::Turbo),
                    },
                    Some([80, 80]),
                );
            }
        }
    }
}

pub fn sync_arbiter_from_manual_pair(cpu_pct: u8, gpu_pct: u8) {
    if let Ok(mut guard) = shared_fan_arbiter().lock() {
        if cpu_pct == 0 && gpu_pct == 0 {
            guard.transition_mode(FanArbiterMode::Auto, None);
        } else if cpu_pct == 100 && gpu_pct == 100 {
            guard.transition_mode(FanArbiterMode::MaxFan, Some([100, 100]));
        } else {
            let avg = ((cpu_pct as u16 + gpu_pct as u16) / 2) as u8;
            let preset = if cpu_pct == gpu_pct && (cpu_pct == BREEZE_FAN_PCT || cpu_pct == 50) {
                Some(ManualFanPreset::Breeze)
            } else if cpu_pct == gpu_pct && cpu_pct == TURBO_FAN_PCT {
                Some(ManualFanPreset::Turbo)
            } else {
                Some(ManualFanPreset::Custom)
            };
            guard.transition_mode(
                FanArbiterMode::Manual {
                    percent: avg,
                    preset,
                },
                Some([cpu_pct, gpu_pct]),
            );
        }
    }
}

pub fn build_fan_arbiter_snapshot() -> FanArbiterSnapshot {
    let (backend, writable) = detect_fan_backend();
    let watchdog_active = shared_thermal_watchdog()
        .lock()
        .ok()
        .is_some_and(|w| w.is_active());
    let ec_zero_auto_unsafe = is_ec_zero_auto_unsafe();
    let min_fan_pct = effective_min_fan_pct(ec_zero_auto_unsafe);
    let hardware = read_hardware_state();
    let cached_applied = read_cached_sysfs_fan_pct(Duration::from_secs(5));

    let (
        revision,
        arbiter_mode,
        target_pct,
        applied_fan_pct,
        curve,
        last_eval_temp_c,
        last_smoothed_temp_c,
        preview_active,
    ) = shared_fan_arbiter()
        .lock()
        .map(|g| {
            let pct = if g.preview_active {
                g.last_written_pct
                    .map(|p| p[0])
                    .unwrap_or(hardware.fan_speed_pct[0])
            } else {
                match g.mode {
                    FanArbiterMode::Auto => 0,
                    FanArbiterMode::MaxFan => 100,
                    FanArbiterMode::Manual { percent, .. } => percent,
                    FanArbiterMode::Curve => g
                        .curve_tracker
                        .last_applied_pct()
                        .or_else(|| g.last_written_pct.map(|p| p[0]))
                        .unwrap_or(hardware.fan_speed_pct[0]),
                }
            };
            let applied = match g.mode {
                FanArbiterMode::Auto if !g.preview_active => {
                    cached_applied.unwrap_or(hardware.fan_speed_pct)
                }
                _ => g
                    .last_written_pct
                    .or(cached_applied)
                    .unwrap_or([pct, pct]),
            };
            (
                g.revision,
                g.mode,
                pct,
                applied,
                g.curve.clone(),
                g.last_eval_temp_c,
                g.last_smoothed_temp_c,
                g.preview_active,
            )
        })
        .unwrap_or((
            1,
            FanArbiterMode::Auto,
            0,
            cached_applied.unwrap_or([0, 0]),
            FanCurveConfig::default(),
            None,
            None,
            false,
        ));

    FanArbiterSnapshot {
        revision,
        mode: arbiter_mode.to_fan_mode_id(),
        arbiter_mode,
        target_pct,
        min_fan_pct,
        ec_zero_auto_unsafe,
        applied_fan_pct,
        active_preset: arbiter_mode.preset_metadata(),
        curve,
        backend,
        writable,
        watchdog_active,
        preview_active,
        last_eval_temp_c,
        last_smoothed_temp_c,
        hardware,
    }
}

pub fn apply_arbiter_mode_blocking(
    mode: FanArbiterMode,
    current_cpu_temp_c: f32,
    current_gpu_temp_c: f32,
    dgpu_suspended: bool,
) -> Result<FanArbiterSnapshot, String> {
    let _apply_guard = fan_apply_lock().lock().unwrap_or_else(|e| e.into_inner());
    let (_backend, writable) = detect_fan_backend();
    if !writable {
        return Err(
            "Este equipo no permite controlar la velocidad de los ventiladores.".to_string(),
        );
    }

    match mode {
        FanArbiterMode::Auto => {
            // Immediately disengage any active curve/preview/manual lock and hand control to Auto.
            let written = apply_fan_auto_any_backend_blocking("balanced")?;
            record_watchdog_user_intent(SavedFanTarget::Auto);
            if let Ok(mut guard) = shared_fan_arbiter().lock() {
                guard.transition_mode(FanArbiterMode::Auto, None);
            }
            log_fan_transition(
                "set_mode",
                "auto",
                if is_ec_zero_auto_unsafe() {
                    "safe_auto"
                } else {
                    "ec_auto"
                },
                current_cpu_temp_c,
                written[0],
                written,
            );
        }
        FanArbiterMode::MaxFan => {
            let max_temp = if dgpu_suspended {
                current_cpu_temp_c
            } else {
                current_cpu_temp_c.max(current_gpu_temp_c)
            };
            let force = needs_manual_marker_sync([MAX_FAN_PCT, MAX_FAN_PCT]);
            let (applied, _) = with_explicit_fan_write([MAX_FAN_PCT, MAX_FAN_PCT], force, |[cpu, gpu]| {
                apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
            })?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied));
            if let Ok(mut guard) = shared_fan_arbiter().lock() {
                guard.transition_mode(FanArbiterMode::MaxFan, Some(applied));
            }
            log_fan_transition("set_mode", "max", "max", max_temp, applied[0], applied);
        }
        FanArbiterMode::Manual { percent, preset } => {
            let safe_pct = percent.clamp(effective_min_fan_pct(is_ec_zero_auto_unsafe()), 100);
            let max_temp = if dgpu_suspended {
                current_cpu_temp_c
            } else {
                current_cpu_temp_c.max(current_gpu_temp_c)
            };
            let target = [safe_pct, safe_pct];
            let force = needs_manual_marker_sync(target);
            let (applied, _) = with_explicit_fan_write(target, force, |[cpu, gpu]| {
                apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
            })?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied));
            if let Ok(mut guard) = shared_fan_arbiter().lock() {
                guard.transition_mode(
                    FanArbiterMode::Manual {
                        percent: applied[0],
                        preset,
                    },
                    Some(applied),
                );
            }
            let preset_name = match preset {
                Some(ManualFanPreset::Breeze) => "breeze",
                Some(ManualFanPreset::Turbo) => "turbo",
                Some(ManualFanPreset::Custom) | None => "custom",
            };
            log_fan_transition(
                "set_mode",
                "manual",
                preset_name,
                max_temp,
                applied[0],
                applied,
            );
        }
        FanArbiterMode::Curve => {
            let ec_unsafe = is_ec_zero_auto_unsafe();
            let min_pct = effective_min_fan_pct(ec_unsafe);
            let curve_cfg = shared_fan_arbiter()
                .lock()
                .map(|g| sanitize_curve_config_with_min(g.curve.clone(), min_pct))
                .unwrap_or_else(|_| sanitize_curve_config_with_min(FanCurveConfig::default(), min_pct));

            let mut tracker = CurveRuntimeTracker::new();
            let decision = tracker.evaluate_step(
                0,
                current_cpu_temp_c,
                current_gpu_temp_c,
                dgpu_suspended,
                &curve_cfg,
                ec_unsafe,
            );
            let (applied_pair, _) = apply_curve_target_explicit_blocking(decision.target_pct)?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied_pair));
            tracker.mark_applied(applied_pair);

            if let Ok(mut guard) = shared_fan_arbiter().lock() {
                guard.curve = curve_cfg.clone();
                guard.mode = FanArbiterMode::Curve;
                guard.last_written_pct = Some(applied_pair);
                guard.curve_tracker = tracker;
                guard.last_eval_temp_c = Some(decision.raw_max_temp_c);
                guard.last_smoothed_temp_c = Some(decision.smoothed_temp_c);
                guard.preview_active = false;
                guard.preview_saved_state = None;
                guard.preview_gen = guard.preview_gen.wrapping_add(1);
                guard.revision = guard.revision.wrapping_add(1);
            }
            log_fan_transition(
                "set_mode",
                "curve",
                curve_cfg.preset.as_str(),
                decision.raw_max_temp_c,
                applied_pair[0],
                applied_pair,
            );
        }
    }

    Ok(build_fan_arbiter_snapshot())
}

pub fn apply_manual_pair_blocking(
    cpu_pct: u8,
    gpu_pct: u8,
    cpu_temp_c: f32,
) -> Result<FanArbiterSnapshot, String> {
    let _apply_guard = fan_apply_lock().lock().unwrap_or_else(|e| e.into_inner());
    let (_backend, writable) = detect_fan_backend();
    if !writable {
        return Err(
            "Este equipo no permite controlar la velocidad de los ventiladores.".to_string(),
        );
    }

    let min_pct = effective_min_fan_pct(is_ec_zero_auto_unsafe());
    let target = [cpu_pct.clamp(min_pct, 100), gpu_pct.clamp(min_pct, 100)];
    let force = needs_manual_marker_sync(target);
    let (applied, _) = with_explicit_fan_write(target, force, |[cpu, gpu]| {
        apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
    })?;
    record_watchdog_user_intent(SavedFanTarget::Manual(applied));
    sync_arbiter_from_manual_pair(applied[0], applied[1]);
    log_fan_transition(
        "manual_pair",
        if applied == [100, 100] { "max" } else { "manual" },
        "custom",
        cpu_temp_c,
        applied[0].max(applied[1]),
        applied,
    );
    Ok(build_fan_arbiter_snapshot())
}

pub fn apply_power_mode_fans_blocking(
    mode: PowerModeId,
    profile_hint: &str,
    cpu_temp_c: f32,
) -> Result<(), String> {
    let _apply_guard = fan_apply_lock().lock().unwrap_or_else(|e| e.into_inner());
    match mode {
        PowerModeId::Quiet | PowerModeId::Balanced => {
            let written = apply_fan_auto_any_backend_blocking(profile_hint)?;
            record_watchdog_user_intent(SavedFanTarget::Auto);
            sync_arbiter_from_power_mode(mode);
            log_fan_transition(
                "power_mode",
                "auto",
                mode.as_str(),
                cpu_temp_c,
                written[0],
                written,
            );
        }
        PowerModeId::Turbo => {
            let target = [80, 80];
            let force = needs_manual_marker_sync(target);
            let (applied, _) = with_explicit_fan_write(target, force, |[cpu, gpu]| {
                apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
            })?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied));
            sync_arbiter_from_power_mode(mode);
            log_fan_transition(
                "power_mode",
                "manual",
                "turbo",
                cpu_temp_c,
                applied[0],
                applied,
            );
        }
    }
    Ok(())
}

/// Evalúa un tick del motor de curva térmica cuando el árbitro está en modo `Curve`.
/// Respeta siempre el watchdog térmico de emergencia y jamás escribe si no cambió el objetivo.
pub fn step_user_curve_blocking(
    now_ms: u64,
    cpu_temp_c: f32,
    gpu_temp_c: f32,
    dgpu_suspended: bool,
    include_snapshot: bool,
) -> Option<FanArbiterSnapshot> {
    if is_fan_shutdown_requested() {
        return None;
    }
    let Ok(_apply_guard) = fan_apply_lock().try_lock() else {
        return None;
    };
    if !is_arbiter_in_curve_mode() {
        return None;
    }

    // Si el watchdog térmico de emergencia está activo, la curva cede por completo.
    if let Ok(wd) = shared_thermal_watchdog().lock() {
        if wd.is_active() {
            return None;
        }
    }

    let (_backend, writable) = detect_fan_backend();
    if !writable {
        return None;
    }

    let ec_unsafe = is_ec_zero_auto_unsafe();
    let (decision, preset_name) = {
        let mut guard = shared_fan_arbiter().lock().ok()?;
        if guard.mode != FanArbiterMode::Curve || guard.preview_active {
            return None;
        }
        let curve = guard.curve.clone();
        let d = guard.curve_tracker.evaluate_step(
            now_ms,
            cpu_temp_c,
            gpu_temp_c,
            dgpu_suspended,
            &curve,
            ec_unsafe,
        );
        guard.last_eval_temp_c = Some(d.raw_max_temp_c);
        guard.last_smoothed_temp_c = Some(d.smoothed_temp_c);
        (d, curve.preset.as_str())
    };

    if !decision.should_write || is_fan_shutdown_requested() {
        return None;
    }

    if let Ok((applied_pair, written)) =
        apply_curve_target_automatic_blocking(decision.target_pct, decision.raw_max_temp_c)
    {
        if !written {
            return None;
        }
        record_watchdog_user_intent(SavedFanTarget::Manual(applied_pair));
        if let Ok(mut guard) = shared_fan_arbiter().lock() {
            if guard.mode == FanArbiterMode::Curve && !guard.preview_active {
                guard.curve_tracker.mark_applied(applied_pair);
                guard.last_written_pct = Some(applied_pair);
                guard.revision = guard.revision.wrapping_add(1);
            }
        }
        log_fan_transition(
            "curve_step",
            "curve",
            preset_name,
            decision.raw_max_temp_c,
            applied_pair[0],
            applied_pair,
        );
        return include_snapshot.then(build_fan_arbiter_snapshot);
    }

    None
}

fn restore_preview_blocking(expected_gen: Option<u64>) -> Result<Option<FanArbiterSnapshot>, String> {
    if is_fan_shutdown_requested() {
        return Ok(None);
    }
    let _apply_guard = fan_apply_lock().lock().unwrap_or_else(|e| e.into_inner());
    if is_fan_shutdown_requested() {
        return Ok(None);
    }
    let Some((active_gen, saved, curve_cfg)) = shared_fan_arbiter()
        .lock()
        .ok()
        .and_then(|g| g.peek_preview_restore(expected_gen))
    else {
        return Ok(None);
    };

    let cpu_temp = crate::hardware::read_quick_cpu_temp_c();
    let (gpu_temp, dgpu_suspended) = if matches!(saved.mode, FanArbiterMode::Curve) {
        crate::metrics::read_quick_dgpu_temp_if_awake(cached_dedicated_gpu())
    } else {
        (0.0, true)
    };
    let max_temp = if !dgpu_suspended && gpu_temp.is_finite() && gpu_temp > 0.0 {
        cpu_temp.max(gpu_temp)
    } else {
        cpu_temp
    };
    let ec_unsafe = is_ec_zero_auto_unsafe();

    let (write_op, mut next_written_pct) =
        compute_preview_restore_write(&saved, &curve_cfg, max_temp, ec_unsafe);

    let logged_written = match write_op {
        PreviewRestoreWrite::AutoFull => {
            record_watchdog_user_intent(SavedFanTarget::Auto);
            apply_fan_auto_any_backend_blocking("balanced")?
        }
        PreviewRestoreWrite::AutoSafeStep(pct) => {
            record_watchdog_user_intent(SavedFanTarget::Auto);
            let _ = apply_auto_curve_step_blocking(pct, max_temp, true)?;
            [pct, pct]
        }
        PreviewRestoreWrite::DirectPct([cpu_pct, gpu_pct])
            if matches!(saved.mode, FanArbiterMode::Curve) =>
        {
            let (applied_pair, _) = apply_curve_target_explicit_blocking(cpu_pct.max(gpu_pct))?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied_pair));
            next_written_pct = Some(applied_pair);
            applied_pair
        }
        PreviewRestoreWrite::DirectPct([cpu_pct, gpu_pct]) => {
            let target = [cpu_pct, gpu_pct];
            let force = needs_manual_marker_sync(target);
            let (applied, _) = with_explicit_fan_write(target, force, |[cpu, gpu]| {
                apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
            })?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied));
            next_written_pct = Some(applied);
            applied
        }
    };

    let restored_mode_name = match saved.mode {
        FanArbiterMode::Auto => "auto",
        FanArbiterMode::Curve => "curve",
        FanArbiterMode::Manual { .. } => "manual",
        FanArbiterMode::MaxFan => "max",
    };
    let committed = shared_fan_arbiter()
        .lock()
        .ok()
        .is_some_and(|mut g| g.finish_preview_restore(active_gen, saved, next_written_pct));

    if committed {
        log_fan_transition(
            "preview_restore",
            restored_mode_name,
            curve_cfg.preset.as_str(),
            max_temp,
            logged_written[0],
            logged_written,
        );
        Ok(Some(build_fan_arbiter_snapshot()))
    } else {
        Ok(None)
    }
}

pub fn emit_fan_arbiter_update(app: &AppHandle, snapshot: &FanArbiterSnapshot) {
    let _ = app.emit("klementine://fan-arbiter-changed", snapshot.clone());
    let _ = app.emit("klementine://hardware-changed", snapshot.hardware.clone());
}

#[tauri::command]
pub async fn get_fan_arbiter_state() -> Result<FanArbiterSnapshot, String> {
    tauri::async_runtime::spawn_blocking(build_fan_arbiter_snapshot)
        .await
        .map_err(|e| format!("Error leyendo estado de ventilación: {e}"))
}

#[tauri::command]
pub async fn set_fan_arbiter_mode(
    app: AppHandle,
    request: SetFanArbiterModeRequest,
) -> Result<FanArbiterSnapshot, String> {
    let mode = request.into_arbiter_mode()?;

    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let cpu_temp = crate::hardware::read_quick_cpu_temp_c();
        let (gpu_temp, dgpu_suspended) = if matches!(mode, FanArbiterMode::Curve) {
            crate::metrics::read_quick_dgpu_temp_if_awake(cached_dedicated_gpu())
        } else {
            (0.0, true)
        };
        apply_arbiter_mode_blocking(mode, cpu_temp, gpu_temp, dgpu_suspended)
    })
    .await
    .map_err(|e| format!("Error ajustando modo de ventilación: {e}"))??;

    crate::apply_hardware_state_to_runtime(&app, &snapshot.hardware);
    emit_fan_arbiter_update(&app, &snapshot);
    Ok(snapshot)
}

fn preview_restore_pending(expected_gen: u64) -> bool {
    shared_fan_arbiter()
        .lock()
        .ok()
        .is_some_and(|g| g.preview_active && g.preview_gen == expected_gen)
}

#[tauri::command]
pub async fn save_fan_curve_config(
    app: AppHandle,
    config: FanCurveConfig,
    activate_curve: Option<bool>,
) -> Result<FanArbiterSnapshot, String> {
    let should_activate = activate_curve.unwrap_or(false);

    let snapshot = tauri::async_runtime::spawn_blocking(move || -> Result<FanArbiterSnapshot, String> {
        let _apply_guard = fan_apply_lock().lock().unwrap_or_else(|e| e.into_inner());
        let ec_unsafe = is_ec_zero_auto_unsafe();
        let sanitized = sanitize_curve_config_with_min(config, effective_min_fan_pct(ec_unsafe));
        persist_fan_curve_config(&sanitized)?;

        let was_curve = shared_fan_arbiter()
            .lock()
            .map(|g| g.mode == FanArbiterMode::Curve)
            .unwrap_or(false);

        if should_activate || was_curve {
            let (_backend, writable) = detect_fan_backend();
            if !writable {
                return Err(
                    "Este equipo no permite controlar la velocidad de los ventiladores."
                        .to_string(),
                );
            }

            let cpu_temp = crate::hardware::read_quick_cpu_temp_c();
            let (gpu_temp, dgpu_suspended) =
                crate::metrics::read_quick_dgpu_temp_if_awake(cached_dedicated_gpu());

            let mut tracker = CurveRuntimeTracker::new();
            let decision = tracker.evaluate_step(
                0,
                cpu_temp,
                gpu_temp,
                dgpu_suspended,
                &sanitized,
                ec_unsafe,
            );
            let (applied_pair, _) = apply_curve_target_explicit_blocking(decision.target_pct)?;
            record_watchdog_user_intent(SavedFanTarget::Manual(applied_pair));
            tracker.mark_applied(applied_pair);

            let preset_name = sanitized.preset.as_str();
            let mut guard = shared_fan_arbiter()
                .lock()
                .map_err(|_| "Error interno accediendo al controlador de ventilación.".to_string())?;
            guard.commit_curve_config(
                sanitized,
                true,
                Some((
                    applied_pair[0],
                    tracker,
                    decision.raw_max_temp_c,
                    decision.smoothed_temp_c,
                )),
            );
            drop(guard);
            log_fan_transition(
                "save_curve",
                "curve",
                preset_name,
                decision.raw_max_temp_c,
                applied_pair[0],
                applied_pair,
            );
        } else {
            let mut guard = shared_fan_arbiter()
                .lock()
                .map_err(|_| "Error interno accediendo al controlador de ventilación.".to_string())?;
            guard.commit_curve_config(sanitized, false, None);
        }

        Ok(build_fan_arbiter_snapshot())
    })
    .await
    .map_err(|e| format!("Error guardando curva térmica: {e}"))??;

    crate::apply_hardware_state_to_runtime(&app, &snapshot.hardware);
    emit_fan_arbiter_update(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn preview_fan_speed(
    app: AppHandle,
    percent: u8,
    duration_secs: Option<u8>,
) -> Result<FanArbiterSnapshot, String> {
    let secs = duration_secs.unwrap_or(5).clamp(1, 10) as u64;

    let (preview_gen, snapshot) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(u64, FanArbiterSnapshot), String> {
            let _apply_guard = fan_apply_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (_backend, writable) = detect_fan_backend();
            if !writable {
                return Err(
                    "Este equipo no permite controlar la velocidad de los ventiladores."
                        .to_string(),
                );
            }

            let cpu_temp = crate::hardware::read_quick_cpu_temp_c();
            let (gpu_temp, dgpu_suspended) =
                crate::metrics::read_quick_dgpu_temp_if_awake(cached_dedicated_gpu());
            let max_temp = if !dgpu_suspended && gpu_temp.is_finite() && gpu_temp > 0.0 {
                cpu_temp.max(gpu_temp)
            } else {
                cpu_temp
            };

            let current_auto_pct = read_current_auto_marker_pct();
            let safe_pct = compute_preview_target_pct(percent, max_temp, is_ec_zero_auto_unsafe());
            let target = [safe_pct, safe_pct];
            let force = needs_manual_marker_sync(target);
            let (preview_pair, _) = with_explicit_fan_write(target, force, |[cpu, gpu]| {
                apply_fan_pct_any_backend_blocking(cpu, gpu).map(|_| ())
            })?;
            let safe_pct = preview_pair[0];
            record_watchdog_user_intent(SavedFanTarget::Manual([safe_pct, safe_pct]));

            let gen = {
                let mut guard = shared_fan_arbiter()
                    .lock()
                    .map_err(|_| "Error interno accediendo al controlador de ventilación.".to_string())?;
                guard.begin_preview(safe_pct, current_auto_pct)
            };
            log_fan_transition(
                "preview_start",
                "preview",
                "test5s",
                max_temp,
                safe_pct,
                preview_pair,
            );

            Ok((gen, build_fan_arbiter_snapshot()))
        })
        .await
        .map_err(|e| format!("Error iniciando la prueba de ventiladores: {e}"))??;

    crate::apply_hardware_state_to_runtime(&app, &snapshot.hardware);
    emit_fan_arbiter_update(&app, &snapshot);

    // Restaura automáticamente el modo exacto anterior tras los segundos indicados sin picos transitorios
    let app_restore = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(secs)).await;
        if preview_restore_pending(preview_gen) {
            let restored = tauri::async_runtime::spawn_blocking(move || {
                restore_preview_blocking(Some(preview_gen)).ok().flatten()
            })
            .await
            .ok()
            .flatten();

            if let Some(snap) = restored {
                crate::apply_hardware_state_to_runtime(&app_restore, &snap.hardware);
                emit_fan_arbiter_update(&app_restore, &snap);
            }
        }
    });

    Ok(snapshot)
}

#[tauri::command]
pub async fn cancel_fan_preview(app: AppHandle) -> Result<FanArbiterSnapshot, String> {
    let snapshot =
        tauri::async_runtime::spawn_blocking(|| -> Result<FanArbiterSnapshot, String> {
            if let Some(restored) = restore_preview_blocking(None)? {
                Ok(restored)
            } else {
                Ok(build_fan_arbiter_snapshot())
            }
        })
        .await
        .map_err(|e| format!("Error deteniendo la prueba de ventiladores: {e}"))??;

    crate::apply_hardware_state_to_runtime(&app, &snapshot.hardware);
    emit_fan_arbiter_update(&app, &snapshot);
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolates_curve_linearly_across_and_beyond_bounds() {
        let pts = vec![
            FanCurvePoint { temp_c: 40, fan_pct: 30 },
            FanCurvePoint { temp_c: 60, fan_pct: 50 },
            FanCurvePoint { temp_c: 80, fan_pct: 90 },
        ];

        assert_eq!(interpolate_curve(&pts, 25.0), 30);
        assert_eq!(interpolate_curve(&pts, 40.0), 30);
        assert_eq!(interpolate_curve(&pts, 50.0), 40);
        assert_eq!(interpolate_curve(&pts, 60.0), 50);
        assert_eq!(interpolate_curve(&pts, 70.0), 70);
        assert_eq!(interpolate_curve(&pts, 80.0), 90);
        assert_eq!(interpolate_curve(&pts, 95.0), 90);
    }

    #[test]
    fn enforces_hard_safety_floor_and_never_allows_zero() {
        assert_eq!(apply_safety_floor(0, 45.0, false), MIN_SAFE_CURVE_PCT);
        assert_eq!(apply_safety_floor(0, 45.0, true), MIN_EC_UNSAFE_PCT);
        assert_eq!(apply_safety_floor(15, 50.0, true), MIN_EC_UNSAFE_PCT);
        // >= 85 °C forces high cooling (>= 85%)
        assert_eq!(apply_safety_floor(50, 85.0, true), HIGH_TEMP_SAFETY_FLOOR_PCT);
        assert_eq!(apply_safety_floor(92, 86.0, true), 92);
        // >= 92 °C forces 100% emergency cooling
        assert_eq!(apply_safety_floor(40, 92.0, false), 100);
        assert_eq!(apply_safety_floor(70, 96.0, true), 100);
    }

    #[test]
    fn applies_downward_hysteresis_without_blocking_ramp_up() {
        let cfg = FanCurveConfig {
            preset: FanCurvePresetId::Equilibrada,
            points: vec![
                FanCurvePoint { temp_c: 40, fan_pct: 30 },
                FanCurvePoint { temp_c: 60, fan_pct: 50 },
                FanCurvePoint { temp_c: 80, fan_pct: 90 },
            ],
            hysteresis_c: 4,
            smoothing_secs: 0,
        };

        let mut tracker = CurveRuntimeTracker::new();

        // Initial apply at 70 °C -> 70%
        let d1 = tracker.evaluate_step(0, 70.0, 0.0, true, &cfg, true);
        assert_eq!(d1.target_pct, 70);
        assert!(d1.should_write);
        tracker.mark_applied([d1.target_pct, d1.target_pct]);

        // Ramp up immediately at 76 °C -> exact 82% (no forced 10% rounding)
        let d2 = tracker.evaluate_step(2_000, 76.0, 0.0, true, &cfg, true);
        assert_eq!(d2.target_pct, 82);
        assert!(d2.should_write);
        tracker.mark_applied([d2.target_pct, d2.target_pct]);

        // Small drop from 76 °C to 73 °C stays held by +4 °C downward hysteresis (73+4=77 -> >=82)
        let d3 = tracker.evaluate_step(4_000, 73.0, 0.0, true, &cfg, true);
        assert_eq!(d3.target_pct, 82);
        assert!(!d3.should_write);

        // Cooling further to 66 °C (66+4=70 -> 70%) drops cleanly (>= 5% deadband)
        let d4 = tracker.evaluate_step(6_000, 66.0, 0.0, true, &cfg, true);
        assert_eq!(d4.target_pct, 70);
        assert!(d4.should_write);
    }

    #[test]
    fn automatic_write_gate_enforces_cooldown_while_explicit_write_applies_immediately() {
        assert_eq!(CURVE_WRITE_COOLDOWN_MS, 30_000);
        assert!(automatic_write_allowed(None, [25, 25], false, 40.0));
        assert!(!automatic_write_allowed(Some([25, 25]), [25, 25], true, 90.0));
        assert!(!automatic_write_allowed(Some([40, 40]), [25, 25], false, 90.0));
        assert!(!automatic_write_allowed(Some([30, 30]), [40, 40], false, 72.0));
        assert!(automatic_write_allowed(Some([30, 30]), [40, 40], false, 72.1));
        assert!(automatic_write_allowed(Some([40, 40]), [25, 25], true, 40.0));

        reset_curve_write_gate();
        let mut writes = Vec::new();

        // First automatic write at 35% writes exact 35% (no 10% rounding to 40%).
        let first = with_automatic_fan_write_gate([35, 35], 60.0, |target| {
            writes.push(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(first, ([35, 35], true));

        // Automatic downward step within 30s cooldown is held.
        let blocked_down = with_automatic_fan_write_gate([25, 25], 50.0, |target| {
            writes.push(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(blocked_down, ([35, 35], false));

        // Automatic upward step at <=72°C within 30s cooldown is held.
        let blocked_at_threshold = with_automatic_fan_write_gate([50, 50], 72.0, |target| {
            writes.push(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(blocked_at_threshold, ([35, 35], false));

        // Hot upward step (>72°C) bypasses cooldown immediately.
        let emergency_ramp = with_automatic_fan_write_gate([50, 50], 72.1, |target| {
            writes.push(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(emergency_ramp, ([50, 50], true));

        // Explicit user change (e.g. switching to Silenciosa / Manual / Auto) bypasses 30s cooldown!
        let explicit_down = with_explicit_fan_write([25, 25], false, |target| {
            writes.push(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(explicit_down, ([25, 25], true));

        // Explicit no-op write is deduplicated unless force_write=true.
        let explicit_noop = with_explicit_fan_write([25, 25], false, |target| {
            writes.push(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(explicit_noop, ([25, 25], false));

        assert_eq!(writes, vec![[35, 35], [50, 50], [25, 25]]);
        reset_curve_write_gate();
    }

    #[test]
    fn curve_steps_down_cleanly_when_cooling_below_sixty_degrees() {
        let cfg = FanCurveConfig {
            preset: FanCurvePresetId::Silenciosa,
            points: default_points_for_preset(FanCurvePresetId::Silenciosa),
            hysteresis_c: 5,
            smoothing_secs: 0,
        };
        let mut tracker = CurveRuntimeTracker::new();
        // Regression test: previously at 70%, then cools to 43 °C (below 60 °C).
        // Must NEVER remain stuck at 70%!
        tracker.mark_applied([70, 70]);

        let cool = tracker.evaluate_step(0, 43.0, 0.0, true, &cfg, true);
        assert_eq!(cool.target_pct, 25);
        assert!(cool.should_write);
        tracker.mark_applied([cool.target_pct, cool.target_pct]);

        // Once settled at 25%, desktop fluctuations (43°C -> 59°C) keep target at 25% with zero writes.
        let idle = tracker.evaluate_step(2_000, 59.0, 0.0, true, &cfg, true);
        assert_eq!(idle.target_pct, 25);
        assert!(!idle.should_write);
    }

    #[test]
    fn backend_curve_evaluation_is_single_source_of_truth() {
        let silent = default_points_for_preset(FanCurvePresetId::Silenciosa);
        // On nitro_v4 (ec_zero_unsafe=true), min floor is 25% explicitly reported
        let eval_59_nv4 = evaluate_curve_point_for_hardware(&silent, 59.0, true);
        assert_eq!(eval_59_nv4.raw_pct, 23);
        assert_eq!(eval_59_nv4.target_pct, 25);
        assert_eq!(eval_59_nv4.min_fan_pct, 25);
        assert!(eval_59_nv4.clamped_by_min);
        assert!(!eval_59_nv4.clamped_by_safety);

        // On standard EC (ec_zero_unsafe=false), 23% passes through untouched
        let eval_59_std = evaluate_curve_point_for_hardware(&silent, 59.0, false);
        assert_eq!(eval_59_std.raw_pct, 23);
        assert_eq!(eval_59_std.target_pct, 23);
        assert_eq!(eval_59_std.min_fan_pct, 20);
        assert!(!eval_59_std.clamped_by_min);

        // High-temp safety floor at >=85°C is transparently reported
        let eval_86 = evaluate_curve_point_for_hardware(&silent, 86.0, true);
        assert_eq!(eval_86.target_pct, HIGH_TEMP_SAFETY_FLOOR_PCT);
        assert!(eval_86.clamped_by_safety);
    }

    #[test]
    fn smooths_brief_cpu_spikes_and_bypasses_smoothing_on_emergency_heat() {
        let cfg = FanCurveConfig {
            preset: FanCurvePresetId::Equilibrada,
            points: vec![
                FanCurvePoint { temp_c: 40, fan_pct: 30 },
                FanCurvePoint { temp_c: 60, fan_pct: 50 },
                FanCurvePoint { temp_c: 80, fan_pct: 90 },
            ],
            hysteresis_c: 4,
            smoothing_secs: 6,
        };

        let mut tracker = CurveRuntimeTracker::new();
        let d1 = tracker.evaluate_step(0, 50.0, 0.0, true, &cfg, true);
        assert_eq!(d1.target_pct, 40);
        tracker.mark_applied([d1.target_pct, d1.target_pct]);

        let _ = tracker.evaluate_step(2_000, 50.0, 0.0, true, &cfg, true);
        // 1-second brief spike to 74 °C averaged with two 50 °C readings -> ~58 °C (not 74 °C!)
        let d_spike = tracker.evaluate_step(4_000, 74.0, 0.0, true, &cfg, true);
        assert!(d_spike.smoothed_temp_c < 62.0);
        assert!(d_spike.target_pct < 55);
        tracker.mark_applied([d_spike.target_pct, d_spike.target_pct]);

        // Emergency heat (>= 92 °C) bypasses smoothing immediately and forces 100%
        let d_emerg = tracker.evaluate_step(6_000, 93.0, 0.0, true, &cfg, true);
        assert_eq!(d_emerg.target_pct, 100);
        assert!(d_emerg.should_write);
    }

    #[test]
    fn evaluates_max_of_cpu_and_active_gpu_temp() {
        let cfg = FanCurveConfig::default();
        let mut tracker = CurveRuntimeTracker::new();

        // Suspended GPU temp is ignored
        let d_susp = tracker.evaluate_step(0, 45.0, 88.0, true, &cfg, true);
        assert!(d_susp.raw_max_temp_c <= 46.0);

        // Active GPU temp higher than CPU dominates evaluation (Equilibrada: 75°C->50%, 85°C->75% => 80°C->63%)
        let mut tracker2 = CurveRuntimeTracker::new();
        let d_active = tracker2.evaluate_step(0, 48.0, 80.0, false, &cfg, true);
        assert!((d_active.raw_max_temp_c - 80.0).abs() < 0.1);
        assert_eq!(d_active.target_pct, 63);
    }

    #[test]
    fn calibrated_laptop_curve_presets_match_expected_quiet_balanced_gaming_points() {
        let silent = default_points_for_preset(FanCurvePresetId::Silenciosa);
        assert_eq!(
            silent,
            vec![
                FanCurvePoint { temp_c: 45, fan_pct: 20 },
                FanCurvePoint { temp_c: 65, fan_pct: 24 },
                FanCurvePoint { temp_c: 75, fan_pct: 38 },
                FanCurvePoint { temp_c: 85, fan_pct: 62 },
                FanCurvePoint { temp_c: 92, fan_pct: 88 },
            ]
        );
        // At normal 60°C desktop temp on an i9 laptop, Silenciosa stays quiet (~23%, floored to 25% on EC zero-unsafe)
        assert_eq!(interpolate_curve(&silent, 60.0), 23);
        assert_eq!(apply_safety_floor(interpolate_curve(&silent, 60.0), 60.0, true), 25);
        // Hard emergency floors still protect Silenciosa at >=85°C / >=92°C
        assert_eq!(
            apply_safety_floor(interpolate_curve(&silent, 85.0), 85.0, true),
            HIGH_TEMP_SAFETY_FLOOR_PCT
        );
        assert_eq!(apply_safety_floor(interpolate_curve(&silent, 92.0), 92.0, true), 100);

        let balanced = default_points_for_preset(FanCurvePresetId::Equilibrada);
        assert_eq!(
            balanced,
            vec![
                FanCurvePoint { temp_c: 45, fan_pct: 25 },
                FanCurvePoint { temp_c: 62, fan_pct: 32 },
                FanCurvePoint { temp_c: 75, fan_pct: 50 },
                FanCurvePoint { temp_c: 85, fan_pct: 75 },
                FanCurvePoint { temp_c: 92, fan_pct: 95 },
            ]
        );
        assert_eq!(interpolate_curve(&balanced, 62.0), 32);

        let gaming = default_points_for_preset(FanCurvePresetId::Gaming);
        assert_eq!(
            gaming,
            vec![
                FanCurvePoint { temp_c: 45, fan_pct: 35 },
                FanCurvePoint { temp_c: 65, fan_pct: 55 },
                FanCurvePoint { temp_c: 78, fan_pct: 80 },
                FanCurvePoint { temp_c: 88, fan_pct: 100 },
            ]
        );
        assert_eq!(interpolate_curve(&gaming, 65.0), 55);
        assert_eq!(interpolate_curve(&gaming, 88.0), 100);
    }

    #[test]
    fn atomic_curve_preset_switch_preserves_curve_mode_and_advances_revision() {
        let mut state = FanArbiterState {
            revision: 1,
            mode: FanArbiterMode::Curve,
            last_written_pct: Some([32, 32]),
            curve: FanCurveConfig::default(),
            curve_tracker: CurveRuntimeTracker::new(),
            last_eval_temp_c: Some(60.0),
            last_smoothed_temp_c: Some(60.0),
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        };
        state.curve_tracker.set_applied_pct(32);

        let silent_cfg = FanCurveConfig {
            preset: FanCurvePresetId::Silenciosa,
            points: default_points_for_preset(FanCurvePresetId::Silenciosa),
            hysteresis_c: 5,
            smoothing_secs: 7,
        };
        let mut tracker = CurveRuntimeTracker::new();
        let d = tracker.evaluate_step(0, 60.0, 0.0, true, &silent_cfg, true);
        assert_eq!(d.target_pct, 25);
        tracker.mark_applied([d.target_pct, d.target_pct]);

        let rev_before = state.revision;
        state.commit_curve_config(
            silent_cfg.clone(),
            true,
            Some((d.target_pct, tracker, 60.0, 60.0)),
        );

        assert_eq!(state.mode, FanArbiterMode::Curve);
        assert_eq!(state.curve.preset, FanCurvePresetId::Silenciosa);
        assert_eq!(state.last_written_pct, Some([25, 25]));
        assert_eq!(state.curve_tracker.last_applied_pct(), Some(25));
        assert!(state.revision > rev_before);
    }

    #[test]
    fn arbiter_mode_transitions_preserve_preset_metadata() {
        let mut state = FanArbiterState {
            revision: 1,
            mode: FanArbiterMode::Auto,
            last_written_pct: None,
            curve: FanCurveConfig::default(),
            curve_tracker: CurveRuntimeTracker::new(),
            last_eval_temp_c: None,
            last_smoothed_temp_c: None,
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        };

        let breeze = SetFanArbiterModeRequest {
            mode: "breeze".to_string(),
            percent: None,
        }
        .into_arbiter_mode()
        .unwrap();
        state.transition_mode(breeze, Some([55, 55]));
        assert_eq!(state.mode.to_fan_mode_id(), FanModeId::Breeze);
        assert_eq!(state.mode.preset_metadata(), Some(ManualFanPreset::Breeze));

        let turbo = SetFanArbiterModeRequest {
            mode: "turbo".to_string(),
            percent: None,
        }
        .into_arbiter_mode()
        .unwrap();
        state.transition_mode(turbo, Some([85, 85]));
        assert_eq!(state.mode.to_fan_mode_id(), FanModeId::Turbo);
        assert_eq!(state.mode.preset_metadata(), Some(ManualFanPreset::Turbo));

        let curve = SetFanArbiterModeRequest {
            mode: "curve".to_string(),
            percent: None,
        }
        .into_arbiter_mode()
        .unwrap();
        state.transition_mode(curve, Some([48, 48]));
        assert_eq!(state.mode.to_fan_mode_id(), FanModeId::Curve);
        assert_eq!(state.curve_tracker.last_applied_pct(), Some(48));

        let max = SetFanArbiterModeRequest {
            mode: "max".to_string(),
            percent: None,
        }
        .into_arbiter_mode()
        .unwrap();
        state.transition_mode(max, Some([100, 100]));
        assert_eq!(state.mode.to_fan_mode_id(), FanModeId::Max);
    }

    #[test]
    fn preview_enforces_zero_block_and_emergency_thermal_floors() {
        // 0% is always blocked (>=20% standard, >=25% on EC zero-unsafe laptops)
        assert_eq!(compute_preview_target_pct(0, 48.0, false), MIN_SAFE_CURVE_PCT);
        assert_eq!(compute_preview_target_pct(0, 48.0, true), MIN_EC_UNSAFE_PCT);
        assert_eq!(compute_preview_target_pct(10, 55.0, true), MIN_EC_UNSAFE_PCT);

        // Normal preview speed passes through cleanly when cool
        assert_eq!(compute_preview_target_pct(52, 55.0, true), 52);

        // High heat >= 85 °C enforces >= 85% floor even if user tests a quiet point
        assert_eq!(
            compute_preview_target_pct(35, 85.0, true),
            HIGH_TEMP_SAFETY_FLOOR_PCT
        );
        assert_eq!(compute_preview_target_pct(90, 86.0, true), 90);

        // Emergency heat >= 92 °C forces 100% regardless of requested preview speed
        assert_eq!(compute_preview_target_pct(30, 92.0, false), 100);
        assert_eq!(compute_preview_target_pct(60, 95.0, true), 100);
    }

    #[test]
    fn preview_restores_exact_prior_target_without_transient_spike_and_guards_generation() {
        let mut tracker = CurveRuntimeTracker::new();
        let cfg = FanCurveConfig {
            preset: FanCurvePresetId::Silenciosa,
            points: default_points_for_preset(FanCurvePresetId::Silenciosa),
            hysteresis_c: 5,
            smoothing_secs: 7,
        };
        let d0 = tracker.evaluate_step(0, 58.0, 0.0, true, &cfg, true);
        assert_eq!(d0.target_pct, 25);
        tracker.mark_applied([25, 25]);

        let mut state = FanArbiterState {
            revision: 1,
            mode: FanArbiterMode::Curve,
            last_written_pct: Some([25, 25]),
            curve: cfg.clone(),
            curve_tracker: tracker,
            last_eval_temp_c: Some(58.0),
            last_smoothed_temp_c: Some(58.0),
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        };

        // Start 5s audition at 75% while in quiet Curve mode (25%)
        let gen1 = state.begin_preview(75, None);
        assert!(state.preview_active);
        assert_eq!(state.last_written_pct, Some([75, 75]));

        // Chained audition keeps original pre-preview saved state (Curve @ 25%)
        let gen2 = state.begin_preview(88, None);
        assert_ne!(gen1, gen2);
        assert!(state.peek_preview_restore(Some(gen1)).is_none());

        // Even if a transient 79°C coretemp reading occurs at restore moment, restore returns
        // the exact pre-preview 25% smoothly, while >=85°C still enforces 85%
        let (active_gen, saved, curve_snap) = state.peek_preview_restore(Some(gen2)).unwrap();
        assert_eq!(active_gen, gen2);
        let (write_normal, written_normal) =
            compute_preview_restore_write(&saved, &curve_snap, 79.0, true);
        assert_eq!(write_normal, PreviewRestoreWrite::DirectPct([25, 25]));
        assert_eq!(written_normal, Some([25, 25]));

        let (write_hot, _) = compute_preview_restore_write(&saved, &curve_snap, 86.0, true);
        assert_eq!(
            write_hot,
            PreviewRestoreWrite::DirectPct([HIGH_TEMP_SAFETY_FLOOR_PCT, HIGH_TEMP_SAFETY_FLOOR_PCT])
        );

        let (write_emerg, _) = compute_preview_restore_write(&saved, &curve_snap, 93.0, true);
        assert_eq!(write_emerg, PreviewRestoreWrite::DirectPct([100, 100]));

        assert!(state.finish_preview_restore(active_gen, saved, written_normal));
        assert!(!state.preview_active);
        assert_eq!(state.mode, FanArbiterMode::Curve);
        assert_eq!(state.last_written_pct, Some([25, 25]));
        assert_eq!(state.curve_tracker.last_applied_pct(), Some(25));

        // Auto mode on EC zero-unsafe hardware restores exact prior safe auto step without platform_profile surge
        state.transition_mode(FanArbiterMode::Auto, None);
        let gen3 = state.begin_preview(80, Some(35));
        let (g3, saved_auto, c3) = state.peek_preview_restore(Some(gen3)).unwrap();
        let (auto_write, auto_written) = compute_preview_restore_write(&saved_auto, &c3, 62.0, true);
        assert_eq!(auto_write, PreviewRestoreWrite::AutoSafeStep(35));
        assert_eq!(auto_written, None);
        assert!(state.finish_preview_restore(g3, saved_auto, auto_written));
        assert_eq!(state.mode, FanArbiterMode::Auto);

        // Explicit mode change during active preview invalidates pending timer
        let gen4 = state.begin_preview(90, Some(25));
        state.transition_mode(
            FanArbiterMode::Manual {
                percent: 50,
                preset: Some(ManualFanPreset::Custom),
            },
            Some([50, 50]),
        );
        assert!(!state.preview_active);
        assert!(state.peek_preview_restore(Some(gen4)).is_none());
    }

    #[test]
    fn exit_teardown_stops_curve_and_preview_while_preserving_watchdog_safety() {
        // Active software Curve restores fan-auto and transitions arbiter cleanly to Auto
        let mut curve_state = FanArbiterState {
            revision: 1,
            mode: FanArbiterMode::Curve,
            last_written_pct: Some([28, 28]),
            curve: FanCurveConfig::default(),
            curve_tracker: CurveRuntimeTracker::new(),
            last_eval_temp_c: Some(54.0),
            last_smoothed_temp_c: Some(54.0),
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        };
        assert!(curve_state.prepare_exit_teardown(false));
        assert_eq!(curve_state.mode, FanArbiterMode::Auto);
        assert!(!curve_state.preview_active);

        // If emergency thermal watchdog is active, preserve watchdog floor instead of overwriting with fan-auto
        let mut hot_curve_state = FanArbiterState {
            revision: 1,
            mode: FanArbiterMode::Curve,
            last_written_pct: Some([50, 50]),
            curve: FanCurveConfig::default(),
            curve_tracker: CurveRuntimeTracker::new(),
            last_eval_temp_c: Some(82.0),
            last_smoothed_temp_c: Some(82.0),
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        };
        assert!(!hot_curve_state.prepare_exit_teardown(true));
        assert_eq!(hot_curve_state.mode, FanArbiterMode::Auto);

        // Active 5s preview cancels pending preview timer and restores fan-auto on exit
        let mut preview_state = FanArbiterState {
            revision: 1,
            mode: FanArbiterMode::Auto,
            last_written_pct: None,
            curve: FanCurveConfig::default(),
            curve_tracker: CurveRuntimeTracker::new(),
            last_eval_temp_c: None,
            last_smoothed_temp_c: None,
            preview_active: false,
            preview_gen: 0,
            preview_saved_state: None,
        };
        let gen = preview_state.begin_preview(85, Some(25));
        assert!(preview_state.prepare_exit_teardown(false));
        assert!(!preview_state.preview_active);
        assert!(preview_state.peek_preview_restore(Some(gen)).is_none());

        // Plain Auto or explicit Manual/MaxFan without active preview requires no helper call on quit
        assert!(!should_restore_fan_auto_on_exit(FanArbiterMode::Auto, false, false));
        assert!(!should_restore_fan_auto_on_exit(FanArbiterMode::MaxFan, false, false));
        assert!(!should_restore_fan_auto_on_exit(
            FanArbiterMode::Manual {
                percent: 55,
                preset: Some(ManualFanPreset::Breeze),
            },
            false,
            false
        ));
    }
}
