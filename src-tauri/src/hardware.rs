use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

const HELPER_PATH: &str = "/usr/local/bin/klementine-helper";
const POLKIT_POLICY_PATH: &str = "/usr/share/polkit-1/actions/org.cachyos.klementine.policy";
const NITRO_SENSE_DIR: &str = "/sys/devices/platform/acer-wmi/nitro_sense";
const PREDATOR_SENSE_DIR: &str = "/sys/devices/platform/acer-wmi/predator_sense";
const ACER_HWMON_BASE: &str = "/sys/devices/platform/acer-wmi/hwmon";
const PLATFORM_PROFILE_PATH: &str = "/sys/firmware/acpi/platform_profile";
const LINUWU_NITRO_V4_PARAM: &str = "/sys/module/linuwu_sense/parameters/nitro_v4";
const DMI_PRODUCT_NAME_PATH: &str = "/sys/devices/virtual/dmi/id/product_name";
const FAN_MODE_MARKER_PATH: &str = "/run/klementine/fan_mode";

pub const THERMAL_WATCHDOG_ALERT_MSG: &str =
    "Protección térmica activada: se detectaron 0 RPM bajo calor";

pub const WATCHDOG_CPU_TRIGGER_C: f32 = 78.0;
pub const WATCHDOG_GPU_TRIGGER_C: f32 = 75.0;
pub const WATCHDOG_CPU_ESCALATE_C: f32 = 86.0;
pub const WATCHDOG_GPU_ESCALATE_C: f32 = 83.0;
pub const WATCHDOG_RECOVERY_CPU_C: f32 = 62.0;
pub const WATCHDOG_RECOVERY_GPU_C: f32 = 60.0;
pub const WATCHDOG_TRIGGER_HOLD_MS: u64 = 6_000;
pub const WATCHDOG_RECOVERY_HOLD_MS: u64 = 15_000;
pub const WATCHDOG_FLOOR_BASE_PCT: u8 = 50;
pub const WATCHDOG_FLOOR_HIGH_PCT: u8 = 75;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PowerModeId {
    Quiet,
    Balanced,
    Turbo,
}

impl PowerModeId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Quiet => "quiet",
            Self::Balanced => "balanced",
            Self::Turbo => "turbo",
        }
    }

    pub fn es_label(self) -> &'static str {
        match self {
            Self::Quiet => "Silencio",
            Self::Balanced => "Equilibrado",
            Self::Turbo => "Turbo",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FanModeId {
    Auto,
    Breeze,
    Turbo,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CpuLimitMode {
    Eco,
    Gaming,
    Turbo,
    Custom,
}

impl CpuLimitMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Eco => "eco",
            Self::Gaming => "gaming",
            Self::Turbo => "turbo",
            Self::Custom => "custom",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareState {
    pub battery_limiter: bool,
    pub max_fan: bool,
    pub fan_mode: FanModeId,
    pub fan_speed_pct: [u8; 2],
    pub power_mode: PowerModeId,
    pub cpu_epp: String,
    pub cpu_max_perf_pct: u8,
    pub cpu_limit_mode: CpuLimitMode,
    pub nitro_sense_available: bool,
    pub helper_installed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FanMarkerKind {
    Auto([u8; 2]),
    Manual([u8; 2]),
    Watchdog([u8; 2]),
}

/// Respaldo en memoria cuando el helper en disco aún es v1.2.0 (< 1.3.0) y no escribe `/run/klementine/fan_mode`.
fn local_fan_marker_store() -> &'static Mutex<Option<FanMarkerKind>> {
    static STORE: OnceLock<Mutex<Option<FanMarkerKind>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(None))
}

fn set_local_fan_marker(marker: Option<FanMarkerKind>) {
    if let Ok(mut guard) = local_fan_marker_store().lock() {
        *guard = marker;
    }
}

fn get_local_fan_marker() -> Option<FanMarkerKind> {
    local_fan_marker_store().lock().ok().and_then(|g| *g)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SavedFanTarget {
    Auto,
    Manual([u8; 2]),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchdogAction {
    Activate {
        floor_pct: u8,
        alert_message: &'static str,
    },
    Escalate {
        floor_pct: u8,
    },
    Release {
        restore_target: SavedFanTarget,
    },
}

#[derive(Debug, Clone)]
pub struct ThermalWatchdog {
    zero_rpm_hot_since_ms: Option<u64>,
    cool_since_ms: Option<u64>,
    active_floor_pct: Option<u8>,
    desired_target: SavedFanTarget,
}

impl Default for ThermalWatchdog {
    fn default() -> Self {
        Self::new()
    }
}

impl ThermalWatchdog {
    pub fn new() -> Self {
        Self {
            zero_rpm_hot_since_ms: None,
            cool_since_ms: None,
            active_floor_pct: None,
            desired_target: SavedFanTarget::Auto,
        }
    }

    pub fn is_active(&self) -> bool {
        self.active_floor_pct.is_some()
    }

    #[cfg(test)]
    pub fn active_floor_pct(&self) -> Option<u8> {
        self.active_floor_pct
    }

    /// Registra la intención explícita del usuario al cambiar modo de ventiladores o perfil de energía.
    pub fn record_user_target(&mut self, target: SavedFanTarget) {
        self.desired_target = target;
        if let (Some(floor), SavedFanTarget::Manual([cpu, gpu])) = (self.active_floor_pct, target) {
            if cpu >= floor && gpu >= floor {
                // El usuario eligió manualmente una refrigeración igual o superior al piso de emergencia.
                self.active_floor_pct = None;
                self.zero_rpm_hot_since_ms = None;
                self.cool_since_ms = None;
            }
        }
    }

    /// Evalúa una muestra térmica y de RPM en `now_ms`.
    /// Regla ineludible:
    /// - Si CPU > 78 °C (o GPU activa > 75 °C) y los ventiladores leen 0 RPM de forma continua > 6s -> piso seguro 50,50 (o 75,75 si > 86 °C).
    /// - Si ya está activo y supera 86 °C (o GPU > 83 °C) -> escala a 75,75.
    /// - Histéresis de salida: temperatura < 62 °C (y GPU < 60 °C o en reposo) sostenida durante >= 15s -> restaura el modo elegido.
    pub fn evaluate(
        &mut self,
        now_ms: u64,
        cpu_temp_c: f32,
        gpu_temp_c: f32,
        dgpu_suspended: bool,
        fans_rpm: &[u32],
        current_logical_target: SavedFanTarget,
    ) -> Option<WatchdogAction> {
        let cpu_hot = cpu_temp_c.is_finite() && cpu_temp_c > WATCHDOG_CPU_TRIGGER_C;
        let gpu_hot =
            !dgpu_suspended && gpu_temp_c.is_finite() && gpu_temp_c > WATCHDOG_GPU_TRIGGER_C;
        let high_heat = (cpu_temp_c.is_finite() && cpu_temp_c > WATCHDOG_CPU_ESCALATE_C)
            || (!dgpu_suspended
                && gpu_temp_c.is_finite()
                && gpu_temp_c > WATCHDOG_GPU_ESCALATE_C);

        if let Some(current_floor) = self.active_floor_pct {
            // 1. Escalado inmediato a 75,75 si el calor sube de 86 °C (o si sigue a 0 RPM)
            if high_heat && current_floor < WATCHDOG_FLOOR_HIGH_PCT {
                self.active_floor_pct = Some(WATCHDOG_FLOOR_HIGH_PCT);
                self.cool_since_ms = None;
                return Some(WatchdogAction::Escalate {
                    floor_pct: WATCHDOG_FLOOR_HIGH_PCT,
                });
            }

            // 2. Comprobación de margen frío con histéresis (< 62 °C durante 15s continuos)
            let cpu_cool = cpu_temp_c.is_finite() && cpu_temp_c < WATCHDOG_RECOVERY_CPU_C;
            let gpu_cool = dgpu_suspended
                || !gpu_temp_c.is_finite()
                || gpu_temp_c <= 0.0
                || gpu_temp_c < WATCHDOG_RECOVERY_GPU_C;

            if cpu_cool && gpu_cool {
                match self.cool_since_ms {
                    None => {
                        self.cool_since_ms = Some(now_ms);
                    }
                    Some(since) => {
                        if now_ms.saturating_sub(since) >= WATCHDOG_RECOVERY_HOLD_MS {
                            let restore_target = self.desired_target;
                            self.active_floor_pct = None;
                            self.cool_since_ms = None;
                            self.zero_rpm_hot_since_ms = None;
                            return Some(WatchdogAction::Release { restore_target });
                        }
                    }
                }
            } else {
                self.cool_since_ms = None;
            }

            return None;
        }

        // Modo vigilancia pasiva: sincroniza objetivo deseado actual mientras no hay intervención
        self.desired_target = current_logical_target;

        if fans_rpm.is_empty() {
            self.zero_rpm_hot_since_ms = None;
            return None;
        }

        let all_zero = fans_rpm.iter().all(|&rpm| rpm == 0);
        let cpu_fan_stalled = cpu_hot && fans_rpm.first().copied() == Some(0);
        let gpu_fan_stalled = gpu_hot && fans_rpm.get(1).copied() == Some(0);
        let stalled_under_heat = (cpu_hot || gpu_hot) && (all_zero || cpu_fan_stalled || gpu_fan_stalled);

        if !stalled_under_heat {
            self.zero_rpm_hot_since_ms = None;
            return None;
        }

        match self.zero_rpm_hot_since_ms {
            None => {
                self.zero_rpm_hot_since_ms = Some(now_ms);
                None
            }
            Some(since) => {
                if now_ms.saturating_sub(since) > WATCHDOG_TRIGGER_HOLD_MS {
                    let floor_pct = if high_heat {
                        WATCHDOG_FLOOR_HIGH_PCT
                    } else {
                        WATCHDOG_FLOOR_BASE_PCT
                    };
                    self.active_floor_pct = Some(floor_pct);
                    self.zero_rpm_hot_since_ms = None;
                    self.cool_since_ms = None;
                    Some(WatchdogAction::Activate {
                        floor_pct,
                        alert_message: THERMAL_WATCHDOG_ALERT_MSG,
                    })
                } else {
                    None
                }
            }
        }
    }
}

pub fn shared_thermal_watchdog() -> &'static Mutex<ThermalWatchdog> {
    static WATCHDOG: OnceLock<Mutex<ThermalWatchdog>> = OnceLock::new();
    WATCHDOG.get_or_init(|| Mutex::new(ThermalWatchdog::new()))
}

fn read_trimmed(path: impl AsRef<Path>) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn resolve_acer_sense_dir() -> Option<PathBuf> {
    let nitro = Path::new(NITRO_SENSE_DIR);
    if nitro.is_dir() {
        return Some(nitro.to_path_buf());
    }
    let predator = Path::new(PREDATOR_SENSE_DIR);
    if predator.is_dir() {
        return Some(predator.to_path_buf());
    }
    None
}

fn parse_fan_speed_pct(raw: &str) -> [u8; 2] {
    let mut parts = raw.split(',').map(str::trim);
    let cpu = parts
        .next()
        .and_then(|v| v.parse::<u16>().ok())
        .map(|v| v.min(100) as u8)
        .unwrap_or(0);
    let gpu = parts
        .next()
        .and_then(|v| v.parse::<u16>().ok())
        .map(|v| v.min(100) as u8)
        .unwrap_or(0);
    [cpu, gpu]
}

fn parse_fan_mode_marker(raw: &str) -> Option<FanMarkerKind> {
    let trimmed = raw.trim();
    let (kind, rest) = trimmed.split_once(':')?;
    let pair = parse_fan_speed_pct(rest);
    match kind {
        "auto" => Some(FanMarkerKind::Auto(pair)),
        "manual" => Some(FanMarkerKind::Manual(pair)),
        "watchdog" => Some(FanMarkerKind::Watchdog(pair)),
        _ => None,
    }
}

fn read_active_fan_marker() -> Option<FanMarkerKind> {
    read_trimmed(FAN_MODE_MARKER_PATH)
        .and_then(|s| parse_fan_mode_marker(&s))
        .or_else(get_local_fan_marker)
}

fn classify_fan_mode(pct: [u8; 2]) -> FanModeId {
    match pct {
        [0, 0] => FanModeId::Auto,
        [50, 50] => FanModeId::Breeze,
        [100, 100] => FanModeId::Turbo,
        _ => FanModeId::Manual,
    }
}

fn resolve_logical_fan_state(
    raw_sysfs_pct: [u8; 2],
    marker: Option<FanMarkerKind>,
) -> (FanModeId, [u8; 2], bool) {
    if let Some(FanMarkerKind::Auto(expected_pct)) = marker {
        if raw_sysfs_pct == expected_pct {
            return (FanModeId::Auto, [0, 0], false);
        }
    }
    let max_fan = raw_sysfs_pct == [100, 100];
    let mode = classify_fan_mode(raw_sysfs_pct);
    (mode, raw_sysfs_pct, max_fan)
}

/// Detecta de forma determinista si escribir `0,0` en `fan_speed` apaga las turbinas (bug EC / WMI 0x410009 en Nitro V15/V16 / nitro_v4).
pub fn detect_ec_zero_auto_unsafe(
    dmi_product: Option<&str>,
    nitro_sense_present: bool,
    nitro_v4_param: Option<&str>,
    has_platform_profile: bool,
    acer_wmi_temps_mc: Option<(i64, i64)>,
    real_cpu_temp_c: f32,
) -> bool {
    if let Some(prod) = dmi_product {
        if prod.contains("Nitro ANV15")
            || prod.contains("Nitro ANV16")
            || prod.contains("Nitro AN515-54")
        {
            return true;
        }
    }

    if nitro_sense_present && !has_platform_profile {
        if let Some(nv4) = nitro_v4_param {
            if matches!(nv4.trim(), "Y" | "y" | "1") {
                return true;
            }
        }
    }

    if let Some((t1_mc, t2_mc)) = acer_wmi_temps_mc {
        if t1_mc == 25_000 && t2_mc == 0 && real_cpu_temp_c >= 36.0 {
            return true;
        }
    }

    false
}

fn read_acer_wmi_temps_mc() -> Option<(i64, i64)> {
    let entries = fs::read_dir(ACER_HWMON_BASE).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        let t1 = read_trimmed(p.join("temp1_input")).and_then(|v| v.parse::<i64>().ok());
        let t2 = read_trimmed(p.join("temp2_input")).and_then(|v| v.parse::<i64>().ok());
        if let (Some(a), Some(b)) = (t1, t2) {
            return Some((a, b));
        }
    }
    None
}

pub fn read_quick_cpu_temp_c() -> f32 {
    let Ok(entries) = fs::read_dir("/sys/class/hwmon") else {
        return 50.0;
    };

    let mut best_c: f32 = 0.0;
    for entry in entries.flatten() {
        let dir = entry.path();
        let Some(name) = read_trimmed(dir.join("name")) else {
            continue;
        };
        if !matches!(
            name.as_str(),
            "coretemp" | "k10temp" | "zenpower" | "cpu_thermal"
        ) {
            continue;
        }

        let Ok(files) = fs::read_dir(&dir) else {
            continue;
        };
        for f in files.flatten() {
            let fname = f.file_name().to_string_lossy().into_owned();
            if !fname.starts_with("temp") || !fname.ends_with("_input") {
                continue;
            }
            let Some(milli) = read_trimmed(f.path()).and_then(|v| v.parse::<i64>().ok()) else {
                continue;
            };
            if !(1_000..=130_000).contains(&milli) {
                continue;
            }
            let temp_c = milli as f32 / 1000.0;
            let lbl_name = fname.replace("_input", "_label");
            if let Some(lbl) = read_trimmed(dir.join(lbl_name)) {
                let lower = lbl.to_ascii_lowercase();
                if lower.contains("package") || lower.contains("tctl") || lower.contains("tdie") {
                    return temp_c;
                }
            }
            if temp_c > best_c {
                best_c = temp_c;
            }
        }
    }

    if best_c > 0.0 {
        best_c
    } else {
        50.0
    }
}

pub fn is_ec_zero_auto_unsafe() -> bool {
    let dmi = read_trimmed(DMI_PRODUCT_NAME_PATH);
    let nitro_present = Path::new(NITRO_SENSE_DIR).is_dir();
    let nitro_v4 = read_trimmed(LINUWU_NITRO_V4_PARAM);
    let has_pp = Path::new(PLATFORM_PROFILE_PATH).exists();
    let acer_temps = read_acer_wmi_temps_mc();
    let real_cpu_c = read_quick_cpu_temp_c();

    detect_ec_zero_auto_unsafe(
        dmi.as_deref(),
        nitro_present,
        nitro_v4.as_deref(),
        has_pp,
        acer_temps,
        real_cpu_c,
    )
}

/// Curva automática silenciosa con histéresis de bajada (3.5 °C) para equipos donde `0,0` detiene los ventiladores.
pub fn compute_safe_auto_fan_pct(cpu_temp_c: f32, current_applied_pct: Option<u8>) -> u8 {
    let t = if cpu_temp_c.is_finite() && cpu_temp_c > 0.0 {
        cpu_temp_c
    } else {
        50.0
    };

    let raw_target = if t >= 83.0 {
        80
    } else if t >= 75.0 {
        65
    } else if t >= 66.0 {
        50
    } else if t >= 56.0 {
        35
    } else {
        25
    };

    let Some(prev) = current_applied_pct else {
        return raw_target;
    };

    // Subida inmediata ante calor creciente
    if raw_target >= prev {
        return raw_target;
    }

    // Histéresis al enfriar para evitar cambios continuos de RPM
    if prev >= 80 && t >= 79.5 {
        80
    } else if prev >= 65 && t >= 71.5 {
        65
    } else if prev >= 50 && t >= 62.5 {
        50
    } else if prev >= 35 && t >= 52.5 {
        35
    } else {
        raw_target
    }
}

fn installed_helper_supports_v13() -> bool {
    fs::read_to_string(HELPER_PATH)
        .ok()
        .is_some_and(|s| s.contains("fan-auto") && s.contains("fan-watchdog"))
}

pub fn can_run_noninteractive_helper() -> bool {
    Path::new(HELPER_PATH).is_file() && Path::new(POLKIT_POLICY_PATH).is_file()
}

/// Clasificación exacta como en nitro.sh:
/// - no_turbo == 1 (turbo_enabled == false) -> Eco
/// - max_perf_pct == 90 -> Gaming
/// - max_perf_pct <= 94 (distinto de 90) -> Custom
/// - max_perf_pct >= 95 -> Turbo
fn classify_cpu_limit_mode(max_perf_pct: u8, turbo_enabled: bool) -> CpuLimitMode {
    if !turbo_enabled {
        CpuLimitMode::Eco
    } else if max_perf_pct == 90 {
        CpuLimitMode::Gaming
    } else if max_perf_pct <= 94 {
        CpuLimitMode::Custom
    } else {
        CpuLimitMode::Turbo
    }
}

/// Sincronización directa entre los 3 presets de Portada y la clasificación de nitro.sh:
/// - no_turbo == 1 -> Quiet (Silencio / Eco)
/// - max_perf_pct <= 94 -> Balanced (Equilibrado / Gaming 90% o Custom <= 94%)
/// - max_perf_pct >= 95 -> Turbo (Turbo 100%)
fn classify_power_mode(max_perf_pct: u8, turbo_enabled: bool) -> PowerModeId {
    if !turbo_enabled {
        PowerModeId::Quiet
    } else if max_perf_pct <= 94 {
        PowerModeId::Balanced
    } else {
        PowerModeId::Turbo
    }
}

fn read_cpu_epp() -> String {
    read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/energy_performance_preference")
        .or_else(|| {
            read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference")
        })
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/scaling_governor"))
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"))
        .unwrap_or_else(|| "powersave".to_string())
}

pub fn read_cpu_turbo_and_perf_pct() -> (bool, u8) {
    let turbo_enabled =
        if let Some(no_turbo) = read_trimmed("/sys/devices/system/cpu/intel_pstate/no_turbo") {
            no_turbo != "1"
        } else if let Some(boost) = read_trimmed("/sys/devices/system/cpu/cpufreq/boost") {
            boost == "1"
        } else {
            true
        };

    let max_perf_pct = if let Some(raw_pct) =
        read_trimmed("/sys/devices/system/cpu/intel_pstate/max_perf_pct")
    {
        raw_pct
            .parse::<u16>()
            .map(|v| v.min(100) as u8)
            .unwrap_or(100)
    } else {
        let scaling_max = read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/scaling_max_freq")
            .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq"))
            .and_then(|v| v.parse::<u64>().ok());
        let cpuinfo_max = read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/cpuinfo_max_freq")
            .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq"))
            .and_then(|v| v.parse::<u64>().ok());

        match (scaling_max, cpuinfo_max) {
            (Some(cur), Some(max)) if max > 0 => {
                (((cur.saturating_mul(100)).saturating_add(max / 2)) / max).min(100) as u8
            }
            _ => 100,
        }
    };

    (turbo_enabled, max_perf_pct)
}

pub fn read_raw_sysfs_fan_pct() -> Option<[u8; 2]> {
    let dir = resolve_acer_sense_dir()?;
    read_trimmed(dir.join("fan_speed")).map(|v| parse_fan_speed_pct(&v))
}

pub fn read_hardware_state() -> HardwareState {
    let acer_dir = resolve_acer_sense_dir();
    let nitro_sense_available = acer_dir.is_some();

    let battery_limiter = acer_dir
        .as_ref()
        .and_then(|dir| read_trimmed(dir.join("battery_limiter")))
        .map(|val| val == "1")
        .unwrap_or(false);

    let raw_fan_speed_pct = acer_dir
        .as_ref()
        .and_then(|dir| read_trimmed(dir.join("fan_speed")))
        .map(|val| parse_fan_speed_pct(&val))
        .unwrap_or([0, 0]);

    let marker = read_active_fan_marker();
    let (fan_mode, fan_speed_pct, max_fan) = resolve_logical_fan_state(raw_fan_speed_pct, marker);
    let cpu_epp = read_cpu_epp();
    let (turbo_enabled, cpu_max_perf_pct) = read_cpu_turbo_and_perf_pct();
    let cpu_limit_mode = classify_cpu_limit_mode(cpu_max_perf_pct, turbo_enabled);
    let power_mode = classify_power_mode(cpu_max_perf_pct, turbo_enabled);
    let helper_installed = Path::new(HELPER_PATH).is_file();

    HardwareState {
        battery_limiter,
        max_fan,
        fan_mode,
        fan_speed_pct,
        power_mode,
        cpu_epp,
        cpu_max_perf_pct,
        cpu_limit_mode,
        nitro_sense_available,
        helper_installed,
    }
}

fn run_privileged_helper(args: &[&str]) -> Result<(), String> {
    if !Path::new(HELPER_PATH).is_file() {
        return Err(
            "Permisos de hardware pendientes · Actívalos en Ajustes → Componentes.".to_string(),
        );
    }

    let output = Command::new("pkexec")
        .arg(HELPER_PATH)
        .args(args)
        .output()
        .map_err(|e| format!("No se pudo ejecutar pkexec: {e}"))?;

    if output.status.success() {
        return Ok(());
    }

    let code = output.status.code().unwrap_or(-1);
    if code == 126 || code == 127 {
        return Err("Autorización Polkit cancelada o denegada.".to_string());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if stderr.is_empty() {
        Err(format!("klementine-helper falló (código {code})."))
    } else {
        Err(stderr)
    }
}

pub fn apply_safe_auto_fans_blocking(profile_hint: &str) -> Result<(), String> {
    if installed_helper_supports_v13() {
        run_privileged_helper(&["fan-auto", profile_hint])?;
        if is_ec_zero_auto_unsafe() {
            if let Some(raw) = read_raw_sysfs_fan_pct() {
                set_local_fan_marker(Some(FanMarkerKind::Auto(raw)));
            }
        } else {
            set_local_fan_marker(Some(FanMarkerKind::Auto([0, 0])));
        }
        return Ok(());
    }

    // Protección compatible hacia atrás si el helper en /usr/local/bin sigue en v1.2.0
    if resolve_acer_sense_dir().is_none() {
        return Ok(());
    }
    if is_ec_zero_auto_unsafe() {
        let pct = compute_safe_auto_fan_pct(read_quick_cpu_temp_c(), None);
        let pct_s = pct.to_string();
        run_privileged_helper(&["fan-speed", &pct_s, &pct_s])?;
        set_local_fan_marker(Some(FanMarkerKind::Auto([pct, pct])));
    } else {
        run_privileged_helper(&["fan-speed", "0", "0"])?;
        set_local_fan_marker(Some(FanMarkerKind::Auto([0, 0])));
    }
    Ok(())
}

pub fn apply_auto_curve_step_blocking(pct: u8) -> Result<(), String> {
    let clamped = pct.clamp(20, 100);
    let pct_s = clamped.to_string();
    if installed_helper_supports_v13() {
        run_privileged_helper(&["fan-auto-step", &pct_s, &pct_s])?;
    } else {
        run_privileged_helper(&["fan-speed", &pct_s, &pct_s])?;
    }
    set_local_fan_marker(Some(FanMarkerKind::Auto([clamped, clamped])));
    Ok(())
}

pub fn apply_watchdog_floor_blocking(floor_pct: u8) -> Result<(), String> {
    let clamped = floor_pct.clamp(35, 100);
    let pct_s = clamped.to_string();
    if installed_helper_supports_v13() {
        run_privileged_helper(&["fan-watchdog", &pct_s, &pct_s])?;
    } else {
        run_privileged_helper(&["fan-speed", &pct_s, &pct_s])?;
    }
    set_local_fan_marker(Some(FanMarkerKind::Watchdog([clamped, clamped])));
    Ok(())
}

pub fn apply_manual_fans_blocking(cpu_pct: u8, gpu_pct: u8) -> Result<(), String> {
    if cpu_pct == 0 && gpu_pct == 0 {
        return apply_safe_auto_fans_blocking("balanced");
    }

    let (eff_cpu, eff_gpu) = if is_ec_zero_auto_unsafe() {
        (
            if cpu_pct == 0 { 25 } else { cpu_pct },
            if gpu_pct == 0 { 25 } else { gpu_pct },
        )
    } else {
        (cpu_pct, gpu_pct)
    };

    let cpu_s = eff_cpu.to_string();
    let gpu_s = eff_gpu.to_string();
    run_privileged_helper(&["fan-speed", &cpu_s, &gpu_s])?;
    set_local_fan_marker(Some(FanMarkerKind::Manual([eff_cpu, eff_gpu])));
    Ok(())
}

fn record_watchdog_user_intent(target: SavedFanTarget) {
    if let Ok(mut wd) = shared_thermal_watchdog().lock() {
        wd.record_user_target(target);
    }
}

/// Si el modo lógico actual es `Auto` en hardware `nitro_v4` / `ANV15` donde `0,0` es inseguro,
/// adapta suavemente el ciclo PWM según temperatura real de CPU sin perder el estado `Auto`.
pub fn maybe_step_software_auto_curve_blocking(cpu_temp_c: f32) -> Option<HardwareState> {
    if !can_run_noninteractive_helper() || resolve_acer_sense_dir().is_none() {
        return None;
    }
    if let Ok(wd) = shared_thermal_watchdog().lock() {
        if wd.is_active() {
            return None;
        }
    }
    if !is_ec_zero_auto_unsafe() {
        return None;
    }

    let raw_pct = read_raw_sysfs_fan_pct()?;
    let marker = read_active_fan_marker();

    let current_auto_pct = match marker {
        Some(FanMarkerKind::Auto(pair)) if pair == raw_pct => pair[0],
        // Si el sistema arrancó con `0,0` heredado en hardware inseguro, corrige de inmediato al piso silencioso
        _ if raw_pct == [0, 0] => 0,
        _ => return None,
    };

    let target_pct = compute_safe_auto_fan_pct(
        cpu_temp_c,
        if current_auto_pct > 0 {
            Some(current_auto_pct)
        } else {
            None
        },
    );

    if target_pct != current_auto_pct {
        if apply_auto_curve_step_blocking(target_pct).is_ok() {
            return Some(read_hardware_state());
        }
    }

    None
}

#[tauri::command]
pub async fn get_hardware_state() -> Result<HardwareState, String> {
    tauri::async_runtime::spawn_blocking(read_hardware_state)
        .await
        .map_err(|e| format!("Error leyendo estado de hardware: {e}"))
}

#[tauri::command]
pub async fn set_battery_limiter(enabled: bool) -> Result<HardwareState, String> {
    if resolve_acer_sense_dir().is_none() {
        return Err(
            "Limitador de batería no disponible en este equipo (requiere linuwu_sense)."
                .to_string(),
        );
    }

    tauri::async_runtime::spawn_blocking(move || {
        let arg = if enabled { "1" } else { "0" };
        run_privileged_helper(&["battery-limiter", arg])?;
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al ajustar battery_limiter: {e}"))?
}

#[tauri::command]
pub async fn set_max_fan(enabled: bool) -> Result<HardwareState, String> {
    if resolve_acer_sense_dir().is_none() {
        return Err(
            "Control de ventiladores no disponible en este equipo (requiere linuwu_sense)."
                .to_string(),
        );
    }

    tauri::async_runtime::spawn_blocking(move || {
        if enabled {
            record_watchdog_user_intent(SavedFanTarget::Manual([100, 100]));
            apply_manual_fans_blocking(100, 100)?;
        } else {
            record_watchdog_user_intent(SavedFanTarget::Auto);
            apply_safe_auto_fans_blocking("balanced")?;
        }
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al ajustar fan_speed: {e}"))?
}

#[tauri::command]
pub async fn set_fan_speeds(cpu_pct: u8, gpu_pct: u8) -> Result<HardwareState, String> {
    if cpu_pct > 100 || gpu_pct > 100 {
        return Err("El porcentaje de ventilador debe estar entre 0% y 100%.".to_string());
    }
    if resolve_acer_sense_dir().is_none() {
        return Err("Control de ventiladores no disponible en este equipo.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        if cpu_pct == 0 && gpu_pct == 0 {
            record_watchdog_user_intent(SavedFanTarget::Auto);
            apply_safe_auto_fans_blocking("balanced")?;
        } else {
            record_watchdog_user_intent(SavedFanTarget::Manual([cpu_pct, gpu_pct]));
            apply_manual_fans_blocking(cpu_pct, gpu_pct)?;
        }
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al ajustar ventiladores: {e}"))?
}

#[tauri::command]
pub async fn set_power_mode(mode: PowerModeId) -> Result<HardwareState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        match mode {
            PowerModeId::Quiet => {
                record_watchdog_user_intent(SavedFanTarget::Auto);
                if installed_helper_supports_v13() || !is_ec_zero_auto_unsafe() {
                    run_privileged_helper(&["power-mode", mode.as_str()])?;
                    if is_ec_zero_auto_unsafe() {
                        if let Some(raw) = read_raw_sysfs_fan_pct() {
                            set_local_fan_marker(Some(FanMarkerKind::Auto(raw)));
                        }
                    } else {
                        set_local_fan_marker(Some(FanMarkerKind::Auto([0, 0])));
                    }
                } else {
                    // Evita que klementine-helper v1.2.0 escriba 0,0 en hardware afectado
                    run_privileged_helper(&["cpu-limit", "eco"])?;
                    apply_safe_auto_fans_blocking("quiet")?;
                }
            }
            PowerModeId::Balanced => {
                record_watchdog_user_intent(SavedFanTarget::Auto);
                if installed_helper_supports_v13() || !is_ec_zero_auto_unsafe() {
                    run_privileged_helper(&["power-mode", mode.as_str()])?;
                    if is_ec_zero_auto_unsafe() {
                        if let Some(raw) = read_raw_sysfs_fan_pct() {
                            set_local_fan_marker(Some(FanMarkerKind::Auto(raw)));
                        }
                    } else {
                        set_local_fan_marker(Some(FanMarkerKind::Auto([0, 0])));
                    }
                } else {
                    run_privileged_helper(&["cpu-limit", "gaming"])?;
                    apply_safe_auto_fans_blocking("balanced")?;
                }
            }
            PowerModeId::Turbo => {
                record_watchdog_user_intent(SavedFanTarget::Manual([80, 80]));
                run_privileged_helper(&["power-mode", mode.as_str()])?;
                set_local_fan_marker(Some(FanMarkerKind::Manual([80, 80])));
            }
        }
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al cambiar el modo de energía: {e}"))?
}

#[tauri::command]
pub async fn set_cpu_limit(
    mode: CpuLimitMode,
    custom_pct: Option<u8>,
) -> Result<HardwareState, String> {
    if mode == CpuLimitMode::Custom {
        let Some(pct) = custom_pct else {
            return Err("Indica un porcentaje manual entre 50% y 100%.".to_string());
        };
        if !(50..=100).contains(&pct) {
            return Err("El límite manual de CPU debe estar entre 50% y 100%.".to_string());
        }
    }

    tauri::async_runtime::spawn_blocking(move || {
        match mode {
            CpuLimitMode::Custom => {
                let pct_str = custom_pct.unwrap_or(90).to_string();
                run_privileged_helper(&["cpu-limit", "custom", &pct_str])?;
            }
            _ => {
                run_privileged_helper(&["cpu-limit", mode.as_str()])?;
            }
        }
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al cambiar el límite de potencia CPU: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fan_speed_pairs_and_auto_markers() {
        assert_eq!(parse_fan_speed_pct("0,0\n"), [0, 0]);
        assert_eq!(parse_fan_speed_pct("50,50"), [50, 50]);
        assert_eq!(parse_fan_speed_pct("100,100\n"), [100, 100]);
        assert_eq!(classify_fan_mode([50, 50]), FanModeId::Breeze);

        // Cuando el marcador indica que 25,25 o 35,35 fue fijado por la curva segura de Auto,
        // el estado lógico reportado a la UI sigue siendo Auto ([0, 0]).
        let marker = parse_fan_mode_marker("auto:25,25\n");
        assert_eq!(marker, Some(FanMarkerKind::Auto([25, 25])));
        assert_eq!(
            resolve_logical_fan_state([25, 25], marker),
            (FanModeId::Auto, [0, 0], false)
        );
        // Si alguien cambia externamente fan_speed a 100,100, prevalece el valor real de sysfs.
        assert_eq!(
            resolve_logical_fan_state([100, 100], marker),
            (FanModeId::Turbo, [100, 100], true)
        );
    }

    #[test]
    fn detects_unsafe_ec_zero_auto_hardware_accurately() {
        // 1. DMI Nitro ANV15-52
        assert!(detect_ec_zero_auto_unsafe(
            Some("Nitro ANV15-52"),
            true,
            Some("N"),
            true,
            Some((48_000, 40_000)),
            48.0
        ));

        // 2. nitro_v4=Y sin nodo platform_profile registrado
        assert!(detect_ec_zero_auto_unsafe(
            Some("Nitro Unknown"),
            true,
            Some("Y"),
            false,
            None,
            45.0
        ));

        // 3. Sensores WMI congelados en 25 °C / 0 °C mientras coretemp marca >= 36 °C
        assert!(detect_ec_zero_auto_unsafe(
            Some("Predator Custom"),
            false,
            Some("N"),
            true,
            Some((25_000, 0)),
            54.0
        ));

        // 4. Portátil Predator v4 sano con platform_profile activo y sensores WMI reales
        assert!(!detect_ec_zero_auto_unsafe(
            Some("Predator PHN16-71"),
            false,
            Some("N"),
            true,
            Some((51_000, 44_000)),
            52.0
        ));
    }

    #[test]
    fn computes_safe_auto_fan_curve_with_downward_hysteresis() {
        assert_eq!(compute_safe_auto_fan_pct(48.0, None), 25);
        assert_eq!(compute_safe_auto_fan_pct(60.0, Some(25)), 35);
        assert_eq!(compute_safe_auto_fan_pct(70.0, Some(35)), 50);
        assert_eq!(compute_safe_auto_fan_pct(78.0, Some(50)), 65);
        assert_eq!(compute_safe_auto_fan_pct(85.0, Some(65)), 80);

        // Al bajar levemente de 75 °C a 73 °C se mantiene en 65% por histéresis (< 71.5 °C baja a 50%)
        assert_eq!(compute_safe_auto_fan_pct(73.0, Some(65)), 65);
        assert_eq!(compute_safe_auto_fan_pct(70.5, Some(65)), 50);
        assert_eq!(compute_safe_auto_fan_pct(64.0, Some(50)), 50);
        assert_eq!(compute_safe_auto_fan_pct(61.0, Some(50)), 35);
    }

    #[test]
    fn thermal_watchdog_triggers_after_6s_escalates_at_86c_and_recovers_with_15s_hysteresis() {
        let mut wd = ThermalWatchdog::new();

        // t=0s: 80 °C y 0 RPM -> empieza el temporizador, aún no interviene
        assert_eq!(
            wd.evaluate(0, 80.0, 0.0, true, &[0, 0], SavedFanTarget::Auto),
            None
        );
        // t=4s y t=6.0s exactos: sigue sin superar 6s
        assert_eq!(
            wd.evaluate(4_000, 81.0, 0.0, true, &[0, 0], SavedFanTarget::Auto),
            None
        );
        assert_eq!(
            wd.evaluate(6_000, 81.0, 0.0, true, &[0, 0], SavedFanTarget::Auto),
            None
        );

        // t=6.2s (> 6s continuos a > 78 °C con 0 RPM): interviene con piso 50,50
        assert_eq!(
            wd.evaluate(6_200, 82.0, 0.0, true, &[0, 0], SavedFanTarget::Auto),
            Some(WatchdogAction::Activate {
                floor_pct: 50,
                alert_message: THERMAL_WATCHDOG_ALERT_MSG,
            })
        );
        assert!(wd.is_active());
        assert_eq!(wd.active_floor_pct(), Some(50));

        // t=10s: las turbinas ya giran (3900 RPM), pero la CPU sube a 88 °C (> 86 °C) -> escala a 75,75
        assert_eq!(
            wd.evaluate(10_000, 88.0, 0.0, true, &[3900, 3900], SavedFanTarget::Auto),
            Some(WatchdogAction::Escalate { floor_pct: 75 })
        );
        assert_eq!(wd.active_floor_pct(), Some(75));

        // t=20s: baja a 65 °C (aún >= 62 °C) -> mantiene protección
        assert_eq!(
            wd.evaluate(20_000, 65.0, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            None
        );

        // t=30s: baja a 59 °C (< 62 °C) -> inicia ventana de histéresis de 15s
        assert_eq!(
            wd.evaluate(30_000, 59.0, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            None
        );
        // t=40s (10s frío) -> repunta brevemente a 63 °C -> reinicia contador de histéresis
        assert_eq!(
            wd.evaluate(40_000, 63.0, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            None
        );
        // t=42s: vuelve a bajar a 58 °C -> nuevo inicio de ventana de 15s
        assert_eq!(
            wd.evaluate(42_000, 58.0, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            None
        );
        assert_eq!(
            wd.evaluate(56_000, 57.0, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            None
        );
        // t=57s (15s continuos < 62 °C desde t=42s) -> libera y restaura modo elegido (Auto)
        assert_eq!(
            wd.evaluate(57_000, 56.5, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            Some(WatchdogAction::Release {
                restore_target: SavedFanTarget::Auto,
            })
        );
        assert!(!wd.is_active());
    }

    #[test]
    fn thermal_watchdog_ignores_transient_zero_rpm_or_gpu_triggers_properly() {
        let mut wd = ThermalWatchdog::new();

        // Pico breve de 4s a 0 RPM que se recupera solo antes de >6s -> NO dispara falsa alarma
        assert_eq!(
            wd.evaluate(1_000, 80.0, 0.0, true, &[0, 0], SavedFanTarget::Auto),
            None
        );
        assert_eq!(
            wd.evaluate(5_000, 80.0, 0.0, true, &[2400, 2400], SavedFanTarget::Auto),
            None
        );
        assert_eq!(
            wd.evaluate(8_000, 80.0, 0.0, true, &[0, 0], SavedFanTarget::Auto),
            None
        );

        // GPU dedicada activa > 75 °C con ventilador GPU en 0 RPM durante > 6s -> dispara a 50,50
        let mut gpu_wd = ThermalWatchdog::new();
        assert_eq!(
            gpu_wd.evaluate(
                0,
                68.0,
                77.5,
                false,
                &[2800, 0],
                SavedFanTarget::Manual([30, 30])
            ),
            None
        );
        assert_eq!(
            gpu_wd.evaluate(
                6_500,
                68.0,
                78.0,
                false,
                &[2800, 0],
                SavedFanTarget::Manual([30, 30])
            ),
            Some(WatchdogAction::Activate {
                floor_pct: 50,
                alert_message: THERMAL_WATCHDOG_ALERT_MSG,
            })
        );

        // Si el usuario activa manualmente Max Fan (100, 100) durante la intervención, el watchdog cede limpiamente
        gpu_wd.record_user_target(SavedFanTarget::Manual([100, 100]));
        assert!(!gpu_wd.is_active());
    }

    #[test]
    fn classifies_cpu_limit_and_power_modes_like_nitro_sh() {
        // no_turbo == 1 -> eco / quiet
        assert_eq!(classify_cpu_limit_mode(50, false), CpuLimitMode::Eco);
        assert_eq!(classify_cpu_limit_mode(100, false), CpuLimitMode::Eco);
        assert_eq!(classify_power_mode(50, false), PowerModeId::Quiet);

        // max_perf_pct == 90 -> gaming / balanced
        assert_eq!(classify_cpu_limit_mode(90, true), CpuLimitMode::Gaming);
        assert_eq!(classify_power_mode(90, true), PowerModeId::Balanced);

        // max_perf_pct <= 94 (distinct from 90) -> custom / balanced
        assert_eq!(classify_cpu_limit_mode(80, true), CpuLimitMode::Custom);
        assert_eq!(classify_cpu_limit_mode(94, true), CpuLimitMode::Custom);
        assert_eq!(classify_power_mode(80, true), PowerModeId::Balanced);

        // max_perf_pct >= 95 -> turbo / turbo
        assert_eq!(classify_cpu_limit_mode(95, true), CpuLimitMode::Turbo);
        assert_eq!(classify_cpu_limit_mode(100, true), CpuLimitMode::Turbo);
        assert_eq!(classify_power_mode(100, true), PowerModeId::Turbo);
    }

    #[test]
    fn reads_live_system_hardware_state() {
        let state = read_hardware_state();
        assert!(!state.cpu_epp.is_empty());
        assert!((1..=100).contains(&state.cpu_max_perf_pct));
    }
}
