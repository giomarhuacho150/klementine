use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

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
    Curve,
    Breeze,
    Turbo,
    Max,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FanBackendKind {
    LinuwuSense,
    AsusCtl,
    ThinkPadAcpi,
    DellSmmHwmon,
    GenericHwmonPwm,
    ReadOnly,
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
    pub battery_limit_supported: bool,
    pub has_battery: bool,
    pub max_fan: bool,
    pub fan_mode: FanModeId,
    pub fan_speed_pct: [u8; 2],
    pub min_fan_pct: u8,
    pub fan_backend: FanBackendKind,
    pub fan_control_writable: bool,
    pub power_mode: PowerModeId,
    pub cpu_epp: String,
    pub cpu_max_perf_pct: u8,
    pub cpu_limit_mode: CpuLimitMode,
    pub cpu_turbo_enabled: bool,
    pub nitro_sense_available: bool,
    pub helper_installed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FanMarkerKind {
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

    pub fn complete_release(&mut self) {
        self.active_floor_pct = None;
        self.cool_since_ms = None;
        self.zero_rpm_hot_since_ms = None;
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

fn read_fan_mode_marker_file() -> Option<FanMarkerKind> {
    read_trimmed(FAN_MODE_MARKER_PATH).and_then(|s| parse_fan_mode_marker(&s))
}

pub(crate) fn read_active_fan_marker() -> Option<FanMarkerKind> {
    read_fan_mode_marker_file().or_else(get_local_fan_marker)
}

pub fn read_current_auto_marker_pct() -> Option<u8> {
    match read_active_fan_marker() {
        Some(FanMarkerKind::Auto([cpu, _])) if cpu > 0 => Some(cpu),
        _ => None,
    }
}

fn sysfs_fan_pct_cache() -> &'static Mutex<Option<([u8; 2], Instant)>> {
    static CACHE: OnceLock<Mutex<Option<([u8; 2], Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub(crate) fn update_cached_sysfs_fan_pct(pair: [u8; 2]) {
    if let Ok(mut guard) = sysfs_fan_pct_cache().lock() {
        *guard = Some((pair, Instant::now()));
    }
}

pub(crate) fn read_cached_sysfs_fan_pct(max_age: Duration) -> Option<[u8; 2]> {
    if let Ok(guard) = sysfs_fan_pct_cache().lock() {
        if let Some((pair, sampled_at)) = *guard {
            if sampled_at.elapsed() < max_age {
                return Some(pair);
            }
        }
    }
    let fresh = read_raw_sysfs_fan_pct()?;
    update_cached_sysfs_fan_pct(fresh);
    Some(fresh)
}

fn hardware_write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(test)]
fn classify_fan_mode(pct: [u8; 2]) -> FanModeId {
    match pct {
        [0, 0] => FanModeId::Auto,
        [50, 50] | [55, 55] => FanModeId::Breeze,
        [85, 85] => FanModeId::Turbo,
        [100, 100] => FanModeId::Max,
        _ => FanModeId::Manual,
    }
}

#[cfg(test)]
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

fn is_path_writable(path: &Path) -> bool {
    fs::OpenOptions::new().write(true).open(path).is_ok()
}

fn command_in_path(bin: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return true;
        }
    }
    false
}

fn find_writable_hwmon_pwm_nodes(driver_filter: Option<&str>) -> Vec<(PathBuf, Option<PathBuf>)> {
    let Ok(entries) = fs::read_dir("/sys/class/hwmon") else {
        return Vec::new();
    };
    let mut nodes = Vec::new();

    for entry in entries.flatten() {
        let dir = entry.path();
        if let Some(filter) = driver_filter {
            let Some(name) = read_trimmed(dir.join("name")) else {
                continue;
            };
            if !name.eq_ignore_ascii_case(filter) {
                continue;
            }
        }
        let Ok(files) = fs::read_dir(&dir) else {
            continue;
        };
        for f in files.flatten() {
            let fname = f.file_name().to_string_lossy().into_owned();
            if fname.starts_with("pwm")
                && fname.len() > 3
                && fname[3..].bytes().all(|b| b.is_ascii_digit())
            {
                let pwm_path = f.path();
                if is_path_writable(&pwm_path) {
                    let enable_path = dir.join(format!("{fname}_enable"));
                    let opt_enable = enable_path.exists().then_some(enable_path);
                    nodes.push((pwm_path, opt_enable));
                }
            }
        }
    }
    nodes.sort_by(|a, b| a.0.cmp(&b.0));
    nodes
}

/// Detección priorizada de backend de ventiladores:
/// 1) `linuwu_sense` nativo (Acer Nitro / Predator) — prioridad absoluta, sin interferencias.
/// 2) Solo si `linuwu_sense` está ausente: `asusctl` / `thinkpad_acpi` / `dell-smm-hwmon` / `hwmon` PWM / solo lectura.
pub fn detect_fan_backend() -> (FanBackendKind, bool) {
    if let Some(acer_dir) = resolve_acer_sense_dir() {
        let writable = acer_dir.join("fan_speed").exists() && Path::new(HELPER_PATH).is_file();
        return (FanBackendKind::LinuwuSense, writable);
    }

    if Path::new("/sys/devices/platform/asus-nb-wmi").is_dir() && command_in_path("asusctl") {
        return (FanBackendKind::AsusCtl, true);
    }

    if Path::new("/proc/acpi/ibm/fan").exists() && is_path_writable(Path::new("/proc/acpi/ibm/fan"))
    {
        return (FanBackendKind::ThinkPadAcpi, true);
    }
    if !find_writable_hwmon_pwm_nodes(Some("thinkpad")).is_empty() {
        return (FanBackendKind::ThinkPadAcpi, true);
    }

    if !find_writable_hwmon_pwm_nodes(Some("dell_smm")).is_empty() {
        return (FanBackendKind::DellSmmHwmon, true);
    }

    if !find_writable_hwmon_pwm_nodes(None).is_empty() {
        return (FanBackendKind::GenericHwmonPwm, true);
    }

    (FanBackendKind::ReadOnly, false)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BatteryLimitBackend {
    LinuwuSense(PathBuf),
    ChargeControlEndThreshold(PathBuf),
    IdeapadConservationMode(PathBuf),
    None,
}

pub fn has_system_battery() -> bool {
    let Ok(entries) = fs::read_dir("/sys/class/power_supply") else {
        return false;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("BAT") && entry.path().join("capacity").exists() {
            return true;
        }
    }
    false
}

pub fn detect_battery_limit_backend() -> BatteryLimitBackend {
    // 1. Prioridad intacta para Acer linuwu_sense
    if let Some(acer_dir) = resolve_acer_sense_dir() {
        let node = acer_dir.join("battery_limiter");
        if node.exists() {
            return BatteryLimitBackend::LinuwuSense(node);
        }
    }

    // 2. Umbral estándar del kernel (/sys/class/power_supply/BAT*/charge_control_end_threshold)
    if let Ok(entries) = fs::read_dir("/sys/class/power_supply") {
        let mut bat_dirs: Vec<PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                name.starts_with("BAT").then(|| e.path())
            })
            .collect();
        bat_dirs.sort();
        for dir in bat_dirs {
            let threshold = dir.join("charge_control_end_threshold");
            if threshold.exists() {
                return BatteryLimitBackend::ChargeControlEndThreshold(threshold);
            }
        }
    }

    // 3. Lenovo IdeaPad conservation_mode
    if let Ok(entries) = fs::read_dir("/sys/bus/platform/drivers/ideapad_acpi") {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("VPC") {
                let node = entry.path().join("conservation_mode");
                if node.exists() {
                    return BatteryLimitBackend::IdeapadConservationMode(node);
                }
            }
        }
    }

    BatteryLimitBackend::None
}

pub fn is_battery_limit_supported() -> bool {
    !matches!(detect_battery_limit_backend(), BatteryLimitBackend::None)
}

fn read_battery_limiter_active() -> bool {
    match detect_battery_limit_backend() {
        BatteryLimitBackend::LinuwuSense(path) => read_trimmed(path).is_some_and(|v| v == "1"),
        BatteryLimitBackend::ChargeControlEndThreshold(path) => read_trimmed(path)
            .and_then(|v| v.parse::<u16>().ok())
            .is_some_and(|v| (40..=85).contains(&v)),
        BatteryLimitBackend::IdeapadConservationMode(path) => {
            read_trimmed(path).is_some_and(|v| v == "1")
        }
        BatteryLimitBackend::None => false,
    }
}

fn battery_limiter_cache() -> &'static AtomicBool {
    static CACHE: OnceLock<AtomicBool> = OnceLock::new();
    CACHE.get_or_init(|| AtomicBool::new(read_battery_limiter_active()))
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
    let mut best_c: f32 = 0.0;
    if let Ok(entries) = fs::read_dir("/sys/class/hwmon") {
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
    }

    if best_c > 0.0 {
        return best_c;
    }

    let mut fallback_c: f32 = 0.0;
    if let Ok(zones) = fs::read_dir("/sys/class/thermal") {
        for zone in zones.flatten() {
            let dir = zone.path();
            if !zone.file_name().to_string_lossy().starts_with("thermal_zone") {
                continue;
            }
            let Some(milli) = read_trimmed(dir.join("temp")).and_then(|v| v.parse::<i64>().ok())
            else {
                continue;
            };
            if !(1_000..=130_000).contains(&milli) {
                continue;
            }
            let temp_c = milli as f32 / 1000.0;
            let zone_type = read_trimmed(dir.join("type"))
                .unwrap_or_default()
                .to_ascii_lowercase();
            if zone_type.contains("cpu")
                || zone_type.contains("x86")
                || zone_type.contains("package")
            {
                return temp_c;
            }
            fallback_c = fallback_c.max(temp_c);
        }
    }

    if fallback_c > 0.0 { fallback_c } else { 50.0 }
}

pub fn is_ec_zero_auto_unsafe() -> bool {
    static CACHED: OnceLock<bool> = OnceLock::new();
    *CACHED.get_or_init(|| {
        let dmi = read_trimmed(DMI_PRODUCT_NAME_PATH);
        let nitro_present = Path::new(NITRO_SENSE_DIR).is_dir();
        let nitro_v4 = read_trimmed(LINUWU_NITRO_V4_PARAM);
        let has_pp = Path::new(PLATFORM_PROFILE_PATH).exists();

        // Check static DMI / nitro_v4 conditions before touching acer-wmi hwmon EC temp sysfs.
        if detect_ec_zero_auto_unsafe(
            dmi.as_deref(),
            nitro_present,
            nitro_v4.as_deref(),
            has_pp,
            None,
            0.0,
        ) {
            return true;
        }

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
    })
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
    let (fan_backend, fan_control_writable) = detect_fan_backend();
    let has_battery = has_system_battery();
    let battery_limit_supported = has_battery && is_battery_limit_supported();
    let battery_limiter = battery_limit_supported
        && battery_limiter_cache().load(Ordering::Relaxed);

    let raw_fan_speed_pct = if nitro_sense_available {
        read_cached_sysfs_fan_pct(Duration::from_secs(5)).unwrap_or([0, 0])
    } else {
        [0, 0]
    };

    let marker = read_active_fan_marker();
    let (fan_mode, fan_speed_pct, max_fan) = crate::fan_arbiter::resolve_authoritative_fan_state(
        raw_fan_speed_pct,
        marker,
        nitro_sense_available,
    );
    let min_fan_pct = crate::fan_arbiter::effective_min_fan_pct(is_ec_zero_auto_unsafe());
    let cpu_epp = read_cpu_epp();
    let (turbo_enabled, cpu_max_perf_pct) = read_cpu_turbo_and_perf_pct();
    let cpu_limit_mode = classify_cpu_limit_mode(cpu_max_perf_pct, turbo_enabled);
    let power_mode = classify_power_mode(cpu_max_perf_pct, turbo_enabled);
    let helper_installed = Path::new(HELPER_PATH).is_file();

    HardwareState {
        battery_limiter,
        battery_limit_supported,
        has_battery,
        max_fan,
        fan_mode,
        fan_speed_pct,
        min_fan_pct,
        fan_backend,
        fan_control_writable,
        power_mode,
        cpu_epp,
        cpu_max_perf_pct,
        cpu_limit_mode,
        cpu_turbo_enabled: turbo_enabled,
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

    let mut child = Command::new("pkexec")
        .arg(HELPER_PATH)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar pkexec: {e}"))?;

    let stderr_pipe = child.stderr.take();
    let stderr_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let timeout = Duration::from_secs(45);
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stderr_reader.join();
                    return Err("Tiempo de espera agotado al ejecutar klementine-helper.".to_string());
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_reader.join();
                return Err(format!("Error esperando klementine-helper: {e}"));
            }
        }
    };

    let stderr_bytes = stderr_reader.join().unwrap_or_default();

    if status.success() {
        return Ok(());
    }

    let code = status.code().unwrap_or(-1);
    if code == 126 || code == 127 {
        return Err("Autorización Polkit cancelada o denegada.".to_string());
    }

    let stderr = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
    if stderr.is_empty() {
        Err(format!("klementine-helper falló (código {code})."))
    } else {
        Err(stderr)
    }
}

pub fn apply_safe_auto_fans_blocking(profile_hint: &str) -> Result<[u8; 2], String> {
    let ec_unsafe = is_ec_zero_auto_unsafe();
    let current_marker = read_active_fan_marker();
    let cached_raw = read_cached_sysfs_fan_pct(Duration::from_secs(5));

    // Skip redundant EC write only when Auto mode + marker + fan_speed are already cleanly aligned.
    if let Some(FanMarkerKind::Auto(expected)) = current_marker {
        if cached_raw == Some(expected) {
            let already_aligned = if ec_unsafe {
                let desired = compute_safe_auto_fan_pct(read_quick_cpu_temp_c(), Some(expected[0]));
                expected == [desired, desired]
            } else {
                expected == [0, 0]
            };
            if already_aligned {
                set_local_fan_marker(Some(FanMarkerKind::Auto(expected)));
                crate::fan_arbiter::record_fan_write_gate_auto(expected);
                return Ok(expected);
            }
        }
    }

    if installed_helper_supports_v13() {
        // Explicit Auto switch always uses `fan-auto` (verified against f5dc298):
        // - Safe EC: writes `0,0` + `auto:0,0` marker
        // - Unsafe ANV15 / nitro_v4 EC (0 RPM quirk): writes safe Auto floor + `auto:pct,pct` marker
        run_privileged_helper(&["fan-auto", profile_hint])?;
        let applied = match read_fan_mode_marker_file() {
            Some(FanMarkerKind::Auto(pair)) => pair,
            _ if ec_unsafe => read_raw_sysfs_fan_pct().unwrap_or_else(|| {
                let pct = compute_safe_auto_fan_pct(read_quick_cpu_temp_c(), None);
                [pct, pct]
            }),
            _ => [0, 0],
        };
        set_local_fan_marker(Some(FanMarkerKind::Auto(applied)));
        update_cached_sysfs_fan_pct(applied);
        crate::fan_arbiter::record_fan_write_gate_auto(applied);
        return Ok(applied);
    }

    // Protección compatible hacia atrás si el helper en /usr/local/bin sigue en v1.2.0
    if resolve_acer_sense_dir().is_none() {
        return Ok([0, 0]);
    }
    if ec_unsafe {
        let pct = compute_safe_auto_fan_pct(read_quick_cpu_temp_c(), None);
        let pct_s = pct.to_string();
        run_privileged_helper(&["fan-speed", &pct_s, &pct_s])?;
        let applied = [pct, pct];
        set_local_fan_marker(Some(FanMarkerKind::Auto(applied)));
        update_cached_sysfs_fan_pct(applied);
        crate::fan_arbiter::record_fan_write_gate_auto(applied);
        return Ok(applied);
    }

    run_privileged_helper(&["fan-speed", "0", "0"])?;
    set_local_fan_marker(Some(FanMarkerKind::Auto([0, 0])));
    update_cached_sysfs_fan_pct([0, 0]);
    crate::fan_arbiter::record_fan_write_gate_auto([0, 0]);
    Ok([0, 0])
}

pub fn apply_auto_curve_step_blocking(
    pct: u8,
    max_temp_c: f32,
    explicit: bool,
) -> Result<bool, String> {
    let clamped = pct.clamp(crate::fan_arbiter::effective_min_fan_pct(is_ec_zero_auto_unsafe()), 100);
    let write_fn = |[cpu, gpu]: [u8; 2]| {
        let cpu_s = cpu.to_string();
        let gpu_s = gpu.to_string();
        if installed_helper_supports_v13() {
            run_privileged_helper(&["fan-auto-step", &cpu_s, &gpu_s])
        } else {
            run_privileged_helper(&["fan-speed", &cpu_s, &gpu_s])
        }
    };

    let (applied, written) = if explicit {
        let needs_marker_sync = !matches!(read_active_fan_marker(), Some(FanMarkerKind::Auto(p)) if p == [clamped, clamped]);
        crate::fan_arbiter::with_explicit_fan_write([clamped, clamped], needs_marker_sync, write_fn)?
    } else {
        crate::fan_arbiter::with_automatic_fan_write_gate([clamped, clamped], max_temp_c, write_fn)?
    };

    if written {
        set_local_fan_marker(Some(FanMarkerKind::Auto(applied)));
        update_cached_sysfs_fan_pct(applied);
    }
    Ok(written)
}

pub fn apply_watchdog_floor_blocking(floor_pct: u8, max_temp_c: f32) -> Result<bool, String> {
    let clamped = floor_pct.clamp(35, 100);
    let (applied, written) = crate::fan_arbiter::with_explicit_fan_write(
        [clamped, clamped],
        false,
        |[cpu, gpu]| {
            let cpu_s = cpu.to_string();
            let gpu_s = gpu.to_string();
            if installed_helper_supports_v13() {
                run_privileged_helper(&["fan-watchdog", &cpu_s, &gpu_s])
            } else {
                run_privileged_helper(&["fan-speed", &cpu_s, &gpu_s])
            }
        },
    )?;
    if written || applied == [clamped, clamped] {
        set_local_fan_marker(Some(FanMarkerKind::Watchdog(applied)));
        update_cached_sysfs_fan_pct(applied);
        crate::fan_arbiter::log_fan_transition(
            "watchdog_floor",
            "watchdog",
            "none",
            max_temp_c,
            applied[0],
            applied,
        );
    }
    Ok(written || applied == [clamped, clamped])
}

pub fn apply_manual_fans_blocking(cpu_pct: u8, gpu_pct: u8) -> Result<[u8; 2], String> {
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
    let applied = [eff_cpu, eff_gpu];
    set_local_fan_marker(Some(FanMarkerKind::Manual(applied)));
    update_cached_sysfs_fan_pct(applied);
    Ok(applied)
}

pub(crate) fn record_watchdog_user_intent(target: SavedFanTarget) {
    if let Ok(mut wd) = shared_thermal_watchdog().lock() {
        wd.record_user_target(target);
    }
}

fn run_cli_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Result<(), String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar {program}: {e}"))?;

    let stderr_pipe = child.stderr.take();
    let stderr_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stderr_reader.join();
                    return Err(format!("Tiempo de espera agotado ejecutando {program}."));
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_reader.join();
                return Err(format!("Error ejecutando {program}: {e}"));
            }
        }
    };

    let stderr_bytes = stderr_reader.join().unwrap_or_default();
    if status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
    if stderr.is_empty() {
        Err(format!("{program} devolvió error."))
    } else {
        Err(stderr)
    }
}

fn write_hwmon_pwm_nodes(
    nodes: &[(PathBuf, Option<PathBuf>)],
    auto_mode: bool,
    pct: u8,
) -> Result<(), String> {
    if nodes.is_empty() {
        return Err("No se encontraron controles de ventilador escribibles.".to_string());
    }
    let pwm_val = ((pct.min(100) as u16 * 255) / 100).to_string();
    let mut wrote_any = false;
    for (pwm_path, enable_path) in nodes {
        if auto_mode {
            if let Some(en) = enable_path {
                if fs::write(en, "2").is_ok() {
                    wrote_any = true;
                }
            }
        } else {
            if let Some(en) = enable_path {
                let _ = fs::write(en, "1");
            }
            if fs::write(pwm_path, &pwm_val).is_ok() {
                wrote_any = true;
            }
        }
    }
    if wrote_any {
        Ok(())
    } else {
        Err("Sin permisos para escribir en el control de ventiladores.".to_string())
    }
}

/// Aplica modo automático respetando prioridad absoluta de `linuwu_sense` y usando backends universales solo como respaldo.
pub(crate) fn apply_fan_auto_any_backend_blocking(profile_hint: &str) -> Result<[u8; 2], String> {
    if resolve_acer_sense_dir().is_some() {
        return apply_safe_auto_fans_blocking(profile_hint);
    }

    let (backend, writable) = detect_fan_backend();
    if !writable {
        return Err(
            "Este equipo no permite controlar la velocidad de los ventiladores.".to_string(),
        );
    }

    match backend {
        FanBackendKind::LinuwuSense => apply_safe_auto_fans_blocking(profile_hint),
        FanBackendKind::AsusCtl => {
            run_cli_with_timeout(
                "asusctl",
                &["fan-curve", "-m", "Balanced", "-e", "false"],
                Duration::from_secs(6),
            )
            .or_else(|_| {
                run_cli_with_timeout("asusctl", &["profile", "-P", "Balanced"], Duration::from_secs(6))
            })?;
            Ok([0, 0])
        }
        FanBackendKind::ThinkPadAcpi => {
            let ibm_fan = Path::new("/proc/acpi/ibm/fan");
            if ibm_fan.exists() && is_path_writable(ibm_fan) {
                fs::write(ibm_fan, "level auto\n")
                    .map_err(|e| format!("No se pudo activar ventilación automática: {e}"))?;
                Ok([0, 0])
            } else {
                let nodes = find_writable_hwmon_pwm_nodes(Some("thinkpad"));
                write_hwmon_pwm_nodes(&nodes, true, 0)?;
                Ok([0, 0])
            }
        }
        FanBackendKind::DellSmmHwmon => {
            let nodes = find_writable_hwmon_pwm_nodes(Some("dell_smm"));
            write_hwmon_pwm_nodes(&nodes, true, 0)?;
            Ok([0, 0])
        }
        FanBackendKind::GenericHwmonPwm => {
            let nodes = find_writable_hwmon_pwm_nodes(None);
            write_hwmon_pwm_nodes(&nodes, true, 0)?;
            Ok([0, 0])
        }
        FanBackendKind::ReadOnly => {
            Err("Este equipo no permite controlar la velocidad de los ventiladores.".to_string())
        }
    }
}

/// Aplica porcentaje de ventilación respetando prioridad absoluta de `linuwu_sense` y usando backends universales solo como respaldo.
pub(crate) fn apply_fan_pct_any_backend_blocking(cpu_pct: u8, gpu_pct: u8) -> Result<[u8; 2], String> {
    if resolve_acer_sense_dir().is_some() {
        return apply_manual_fans_blocking(cpu_pct, gpu_pct);
    }

    let (backend, writable) = detect_fan_backend();
    if !writable {
        return Err(
            "Este equipo no permite controlar la velocidad de los ventiladores.".to_string(),
        );
    }

    let pct = cpu_pct.max(gpu_pct).clamp(20, 100);
    match backend {
        FanBackendKind::LinuwuSense => apply_manual_fans_blocking(cpu_pct, gpu_pct),
        FanBackendKind::AsusCtl => {
            let curve_spec = format!(
                "30c:{pct}%,45c:{pct}%,55c:{pct}%,65c:{pct}%,75c:{pct}%,85c:100%,95c:100%,100c:100%"
            );
            let _ = run_cli_with_timeout(
                "asusctl",
                &["fan-curve", "-m", "Balanced", "-f", "cpu", "-D", &curve_spec],
                Duration::from_secs(6),
            );
            let _ = run_cli_with_timeout(
                "asusctl",
                &["fan-curve", "-m", "Balanced", "-f", "gpu", "-D", &curve_spec],
                Duration::from_secs(6),
            );
            run_cli_with_timeout(
                "asusctl",
                &["fan-curve", "-m", "Balanced", "-e", "true"],
                Duration::from_secs(6),
            )?;
            Ok([pct, pct])
        }
        FanBackendKind::ThinkPadAcpi => {
            let ibm_fan = Path::new("/proc/acpi/ibm/fan");
            if ibm_fan.exists() && is_path_writable(ibm_fan) {
                let cmd = if pct >= 95 {
                    "level full-speed\n".to_string()
                } else {
                    let lvl = (((pct as u16) * 7) / 100).clamp(1, 7);
                    format!("level {lvl}\n")
                };
                fs::write(ibm_fan, cmd)
                    .map_err(|e| format!("No se pudo ajustar ventilador ThinkPad: {e}"))?;
                Ok([pct, pct])
            } else {
                let nodes = find_writable_hwmon_pwm_nodes(Some("thinkpad"));
                write_hwmon_pwm_nodes(&nodes, false, pct)?;
                Ok([pct, pct])
            }
        }
        FanBackendKind::DellSmmHwmon => {
            let nodes = find_writable_hwmon_pwm_nodes(Some("dell_smm"));
            write_hwmon_pwm_nodes(&nodes, false, pct)?;
            Ok([pct, pct])
        }
        FanBackendKind::GenericHwmonPwm => {
            let nodes = find_writable_hwmon_pwm_nodes(None);
            write_hwmon_pwm_nodes(&nodes, false, pct)?;
            Ok([pct, pct])
        }
        FanBackendKind::ReadOnly => {
            Err("Este equipo no permite controlar la velocidad de los ventiladores.".to_string())
        }
    }
}

fn current_safe_auto_step_pct(raw_pct: [u8; 2], marker: Option<FanMarkerKind>) -> Option<u8> {
    match marker {
        Some(FanMarkerKind::Auto(pair)) if pair == raw_pct => Some(pair[0]),
        _ if raw_pct == [0, 0] => Some(0),
        _ => None,
    }
}

/// Si el modo lógico actual es `Auto` en hardware `nitro_v4` / `ANV15` donde `0,0` es inseguro,
/// adapta suavemente el ciclo PWM según temperatura real de CPU sin perder el estado `Auto`
/// y sin leer sysfs EC innecesariamente en reposo.
pub fn maybe_step_software_auto_curve_blocking(cpu_temp_c: f32) -> Option<HardwareState> {
    if !crate::fan_arbiter::is_arbiter_in_auto_mode() {
        return None;
    }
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

    // Read tmpfs/in-memory marker first to avoid polling linuwu_sense EC sysfs every 6 s.
    let marker = read_active_fan_marker();
    let current_auto_pct = match marker {
        Some(FanMarkerKind::Auto(pair)) => pair[0],
        Some(FanMarkerKind::Manual(_)) | Some(FanMarkerKind::Watchdog(_)) => return None,
        None => {
            let raw_pct = read_cached_sysfs_fan_pct(Duration::from_secs(30))?;
            current_safe_auto_step_pct(raw_pct, None)?
        }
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
        if apply_auto_curve_step_blocking(target_pct, cpu_temp_c, false).is_ok_and(|written| written)
        {
            crate::fan_arbiter::log_fan_transition(
                "auto_step",
                "auto",
                "safe_auto",
                cpu_temp_c,
                target_pct,
                [target_pct, target_pct],
            );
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
    tauri::async_runtime::spawn_blocking(move || {
        match detect_battery_limit_backend() {
            BatteryLimitBackend::LinuwuSense(_) => {
                let arg = if enabled { "1" } else { "0" };
                run_privileged_helper(&["battery-limiter", arg])?;
            }
            BatteryLimitBackend::ChargeControlEndThreshold(path) => {
                let target_val = if enabled { "80" } else { "100" };
                if is_path_writable(&path) {
                    fs::write(&path, target_val)
                        .map_err(|e| format!("No se pudo ajustar el límite de carga: {e}"))?;
                } else if Path::new("/sys/devices/platform/asus-nb-wmi").is_dir()
                    && command_in_path("asusctl")
                {
                    run_cli_with_timeout("asusctl", &["-c", target_val], Duration::from_secs(6))?;
                } else {
                    return Err(
                        "Este equipo requiere permisos de escritura en el límite de batería."
                            .to_string(),
                    );
                }
            }
            BatteryLimitBackend::IdeapadConservationMode(path) => {
                let target_val = if enabled { "1" } else { "0" };
                if is_path_writable(&path) {
                    fs::write(&path, target_val)
                        .map_err(|e| format!("No se pudo ajustar el modo conservación: {e}"))?;
                } else {
                    return Err(
                        "Este equipo requiere permisos de escritura en el límite de batería."
                            .to_string(),
                    );
                }
            }
            BatteryLimitBackend::None => {
                return Err(
                    "El límite de carga al 80% no está disponible en este equipo.".to_string(),
                );
            }
        }
        battery_limiter_cache().store(enabled, Ordering::Relaxed);
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al ajustar límite de batería: {e}"))?
}

#[tauri::command]
pub async fn set_max_fan(enabled: bool) -> Result<HardwareState, String> {
    let (_backend, writable) = detect_fan_backend();
    if !writable {
        return Err("Control de ventiladores no disponible en este equipo.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let mode = if enabled {
            crate::fan_arbiter::FanArbiterMode::MaxFan
        } else {
            crate::fan_arbiter::FanArbiterMode::Auto
        };
        let cpu_temp = read_quick_cpu_temp_c();
        let snap = crate::fan_arbiter::apply_arbiter_mode_blocking(mode, cpu_temp, 0.0, true)?;
        Ok(snap.hardware)
    })
    .await
    .map_err(|e| format!("Error interno al ajustar fan_speed: {e}"))?
}

#[tauri::command]
pub async fn set_fan_speeds(cpu_pct: u8, gpu_pct: u8) -> Result<HardwareState, String> {
    if cpu_pct > 100 || gpu_pct > 100 {
        return Err("El porcentaje de ventilador debe estar entre 0% y 100%.".to_string());
    }
    let (_backend, writable) = detect_fan_backend();
    if !writable {
        return Err("Control de ventiladores no disponible en este equipo.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let cpu_temp = read_quick_cpu_temp_c();
        if cpu_pct == 0 && gpu_pct == 0 {
            let snap = crate::fan_arbiter::apply_arbiter_mode_blocking(
                crate::fan_arbiter::FanArbiterMode::Auto,
                cpu_temp,
                0.0,
                true,
            )?;
            Ok(snap.hardware)
        } else {
            let snap = crate::fan_arbiter::apply_manual_pair_blocking(cpu_pct, gpu_pct, cpu_temp)?;
            Ok(snap.hardware)
        }
    })
    .await
    .map_err(|e| format!("Error interno al ajustar ventiladores: {e}"))?
}

pub fn apply_power_mode_blocking(mode: PowerModeId) -> Result<HardwareState, String> {
    let _write_guard = hardware_write_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let cpu_temp = read_quick_cpu_temp_c();
    match mode {
        PowerModeId::Quiet => {
            crate::fan_arbiter::apply_power_mode_fans_blocking(mode, "quiet", cpu_temp)?;
            run_privileged_helper(&["cpu-limit", "eco"])?;
        }
        PowerModeId::Balanced => {
            crate::fan_arbiter::apply_power_mode_fans_blocking(mode, "balanced", cpu_temp)?;
            run_privileged_helper(&["cpu-limit", "gaming"])?;
        }
        PowerModeId::Turbo => {
            crate::fan_arbiter::apply_power_mode_fans_blocking(mode, "turbo", cpu_temp)?;
            run_privileged_helper(&["power-mode", mode.as_str()])?;
        }
    }
    Ok(read_hardware_state())
}

#[tauri::command]
pub async fn set_power_mode(app: AppHandle, mode: PowerModeId) -> Result<HardwareState, String> {
    let hw = tauri::async_runtime::spawn_blocking(move || apply_power_mode_blocking(mode))
        .await
        .map_err(|e| format!("Error interno al cambiar el modo de energía: {e}"))??;

    crate::record_manual_power_mode_change(&app);
    crate::apply_hardware_state_to_runtime(&app, &hw);
    let snap = tauri::async_runtime::spawn_blocking(crate::fan_arbiter::build_fan_arbiter_snapshot)
        .await
        .ok();
    if let Some(snapshot) = snap {
        crate::fan_arbiter::emit_fan_arbiter_update(&app, &snapshot);
    } else {
        let _ = app.emit("klementine://hardware-changed", hw.clone());
    }
    Ok(hw)
}

pub fn apply_cpu_limit_blocking(
    mode: CpuLimitMode,
    custom_pct: Option<u8>,
) -> Result<HardwareState, String> {
    let _write_guard = hardware_write_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match mode {
        CpuLimitMode::Custom => {
            let pct_str = custom_pct.unwrap_or(90).to_string();
            run_privileged_helper(&["cpu-limit", "custom", &pct_str])?;
        }
        CpuLimitMode::Eco | CpuLimitMode::Gaming | CpuLimitMode::Turbo => {
            // `power-profile` sincroniza además `/sys/firmware/acpi/platform_profile` sin tocar los ventiladores,
            // evitando que el firmware o un daemon de energía mantenga Turbo activo cuando se apaga Turbo Boost.
            let profile_arg = match mode {
                CpuLimitMode::Eco => "quiet",
                CpuLimitMode::Gaming => "balanced",
                CpuLimitMode::Turbo => "performance",
                CpuLimitMode::Custom => unreachable!(),
            };
            if installed_helper_supports_v13() {
                if run_privileged_helper(&["power-profile", profile_arg]).is_err() {
                    run_privileged_helper(&["cpu-limit", mode.as_str()])?;
                }
            } else {
                run_privileged_helper(&["cpu-limit", mode.as_str()])?;
            }
        }
    }

    // Verifica que el kernel haya aplicado realmente el estado de Turbo Boost cuando existe control sysfs
    let has_turbo_node = Path::new("/sys/devices/system/cpu/intel_pstate/no_turbo").exists()
        || Path::new("/sys/devices/system/cpu/cpufreq/boost").exists();
    if has_turbo_node {
        let expect_turbo = mode != CpuLimitMode::Eco;
        let (actual_turbo, _) = read_cpu_turbo_and_perf_pct();
        if actual_turbo != expect_turbo {
            let _ = run_privileged_helper(&["cpu-limit", mode.as_str()]);
            let (rechecked_turbo, _) = read_cpu_turbo_and_perf_pct();
            if rechecked_turbo != expect_turbo {
                return Err(if expect_turbo {
                    "No se pudo activar Turbo Boost en este equipo.".to_string()
                } else {
                    "No se pudo desactivar Turbo Boost en este equipo.".to_string()
                });
            }
        }
    }

    Ok(read_hardware_state())
}

#[tauri::command]
pub async fn set_cpu_limit(
    app: AppHandle,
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

    let hw = tauri::async_runtime::spawn_blocking(move || apply_cpu_limit_blocking(mode, custom_pct))
        .await
        .map_err(|e| format!("Error interno al cambiar el límite de potencia CPU: {e}"))??;

    crate::record_manual_power_mode_change(&app);
    crate::apply_hardware_state_to_runtime(&app, &hw);
    let _ = app.emit("klementine://hardware-changed", hw.clone());
    Ok(hw)
}

// ---------------------------------------------------------------------------
// Cambio automático Cargador ↔ Batería (AC ↔ Battery)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcSwitchAction {
    SwitchToQuiet,
    RestoreProfile(PowerModeId),
}

#[derive(Debug, Clone, Default)]
pub struct AcPowerAutoSwitcher {
    enabled: bool,
    last_ac_online: Option<bool>,
    saved_ac_profile: Option<PowerModeId>,
    user_overrode_on_battery: bool,
}

impl AcPowerAutoSwitcher {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            last_ac_online: None,
            saved_ac_profile: None,
            user_overrode_on_battery: false,
        }
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        if self.enabled == enabled {
            return;
        }
        self.enabled = enabled;
        self.last_ac_online = None;
        self.saved_ac_profile = None;
        self.user_overrode_on_battery = false;
    }

    /// Llamar cuando el usuario cambia manualmente de perfil de energía (desde UI o bandeja).
    /// Si está en batería, evita sobreescribir su elección al reconectar el cargador.
    pub fn record_manual_override(&mut self) {
        if self.last_ac_online == Some(false) {
            self.user_overrode_on_battery = true;
            self.saved_ac_profile = None;
        }
    }

    pub fn evaluate(
        &mut self,
        ac_online: Option<bool>,
        current_power_mode: PowerModeId,
        app_rule_active: bool,
    ) -> Option<AcSwitchAction> {
        if !self.enabled {
            self.last_ac_online = ac_online;
            self.saved_ac_profile = None;
            self.user_overrode_on_battery = false;
            return None;
        }

        let current_ac = ac_online?;
        let Some(prev_ac) = self.last_ac_online else {
            self.last_ac_online = Some(current_ac);
            return None;
        };

        if prev_ac == current_ac {
            return None;
        }

        self.last_ac_online = Some(current_ac);

        if prev_ac && !current_ac {
            // Transición AC -> Batería
            self.user_overrode_on_battery = false;
            if app_rule_active {
                return None;
            }
            if current_power_mode != PowerModeId::Quiet {
                self.saved_ac_profile = Some(current_power_mode);
                return Some(AcSwitchAction::SwitchToQuiet);
            }
            self.saved_ac_profile = None;
            None
        } else {
            // Transición Batería -> AC
            let saved = self.saved_ac_profile.take();
            let overrode = self.user_overrode_on_battery;
            self.user_overrode_on_battery = false;
            if overrode || app_rule_active {
                return None;
            }
            match saved {
                Some(prev_mode) if prev_mode != current_power_mode => {
                    Some(AcSwitchAction::RestoreProfile(prev_mode))
                }
                _ => None,
            }
        }
    }
}

pub fn detect_ac_online_in_dir(power_supply_dir: &Path) -> Option<bool> {
    let entries = fs::read_dir(power_supply_dir).ok()?;
    let mut saw_adapter = false;
    let mut any_online = false;
    let mut battery_discharging: Option<bool> = None;

    for entry in entries.flatten() {
        let dir = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let supply_type = read_trimmed(dir.join("type")).unwrap_or_default();

        if name.starts_with("BAT") || supply_type.eq_ignore_ascii_case("battery") {
            if let Some(status) = read_trimmed(dir.join("status")) {
                let lower = status.to_ascii_lowercase();
                if lower.contains("discharging") {
                    battery_discharging = Some(true);
                } else if lower.contains("charging") || lower.contains("full") {
                    battery_discharging = Some(false);
                }
            }
            continue;
        }

        let is_ac_adapter = supply_type.eq_ignore_ascii_case("mains")
            || supply_type.to_ascii_uppercase().starts_with("USB")
            || name.starts_with("AC")
            || name.starts_with("ADP")
            || name.starts_with("ACAD")
            || name.starts_with("ucsi");

        if is_ac_adapter {
            if let Some(raw_online) = read_trimmed(dir.join("online")) {
                saw_adapter = true;
                if raw_online == "1" {
                    any_online = true;
                }
            }
        }
    }

    if saw_adapter {
        Some(any_online)
    } else {
        battery_discharging.map(|discharging| !discharging)
    }
}

pub fn detect_ac_online() -> Option<bool> {
    detect_ac_online_in_dir(Path::new("/sys/class/power_supply"))
}

// ---------------------------------------------------------------------------
// Informe técnico anónimo «Ayuda a añadir mi portátil» (sin datos privados)
// ---------------------------------------------------------------------------

fn redact_hex_pattern_uuid(input: &str) -> String {
    // Reemplaza patrones UUID 8-4-4-4-12 sin regex externas
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 36 <= bytes.len()
            && bytes[i + 8] == b'-'
            && bytes[i + 13] == b'-'
            && bytes[i + 18] == b'-'
            && bytes[i + 23] == b'-'
        {
            let slice = &bytes[i..i + 36];
            let is_uuid = slice.iter().enumerate().all(|(idx, &b)| {
                if matches!(idx, 8 | 13 | 18 | 23) {
                    b == b'-'
                } else {
                    b.is_ascii_hexdigit()
                }
            });
            if is_uuid {
                out.push_str("[REDACTED-UUID]");
                i += 36;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_mac_addresses(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 17 <= bytes.len() {
            let slice = &bytes[i..i + 17];
            let sep = slice[2];
            let is_mac = (sep == b':' || sep == b'-')
                && slice.iter().enumerate().all(|(idx, &b)| {
                    if idx % 3 == 2 {
                        b == sep
                    } else {
                        b.is_ascii_hexdigit()
                    }
                });
            let left_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let right_ok = i + 17 == bytes.len() || !bytes[i + 17].is_ascii_alphanumeric();
            if is_mac && left_ok && right_ok {
                out.push_str("[REDACTED-MAC]");
                i += 17;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn redact_ipv4_addresses(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut token = String::new();
    let flush = |tok: &mut String, dest: &mut String| {
        if tok.is_empty() {
            return;
        }
        let trimmed = tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '.');
        let parts: Vec<&str> = trimmed.split('.').collect();
        let is_ipv4 = parts.len() == 4
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.len() <= 3 && p.parse::<u8>().is_ok());
        if is_ipv4 {
            let replaced = tok.replace(trimmed, "[REDACTED-IP]");
            dest.push_str(&replaced);
        } else {
            dest.push_str(tok);
        }
        tok.clear();
    };

    for ch in input.chars() {
        if ch.is_whitespace() || matches!(ch, ',' | ';' | '(' | ')' | '[' | ']' | '"' | '\'') {
            flush(&mut token, &mut out);
            out.push(ch);
        } else {
            token.push(ch);
        }
    }
    flush(&mut token, &mut out);
    out
}

fn redact_home_paths(input: &str) -> String {
    let mut result = input.to_string();
    for prefix in ["/home/", "/Users/"] {
        while let Some(pos) = result.find(prefix) {
            let after = pos + prefix.len();
            let end = result[after..]
                .find(|c: char| c.is_whitespace() || matches!(c, '/' | ':' | '"' | '\'' | ')' | ']'))
                .map(|rel| after + rel)
                .unwrap_or(result.len());
            if end > after {
                result.replace_range(pos..end, "~");
            } else {
                break;
            }
        }
    }
    result
}

pub fn sanitize_support_report(raw: &str, sensitive_literals: &[&str]) -> String {
    let mut text = redact_home_paths(raw);
    for literal in sensitive_literals {
        let trimmed = literal.trim();
        if trimmed.len() >= 3 {
            text = text.replace(trimmed, "[REDACTED]");
        }
    }
    text = redact_hex_pattern_uuid(&text);
    text = redact_mac_addresses(&text);
    text = redact_ipv4_addresses(&text);
    text
}

fn collect_sensitive_system_literals() -> Vec<String> {
    let mut items = Vec::new();
    for var in ["USER", "LOGNAME", "USERNAME", "HOME", "HOSTNAME"] {
        if let Ok(val) = std::env::var(var) {
            let t = val.trim().to_string();
            if t.len() >= 3 {
                items.push(t);
            }
        }
    }
    for path in [
        "/etc/hostname",
        "/proc/sys/kernel/hostname",
        "/sys/class/dmi/id/product_serial",
        "/sys/class/dmi/id/board_serial",
        "/sys/class/dmi/id/chassis_serial",
        "/sys/class/dmi/id/product_uuid",
        "/etc/machine-id",
    ] {
        if let Some(val) = read_trimmed(path) {
            if val.len() >= 3 && !val.eq_ignore_ascii_case("none") {
                items.push(val);
            }
        }
    }
    items
}

fn collect_hwmon_support_lines(hwmon_root: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(hwmon_root) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    dirs.sort();

    let mut lines = Vec::new();
    for dir in dirs {
        let Some(hw_name) = dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !hw_name.starts_with("hwmon") {
            continue;
        }
        let sensor_name = read_trimmed(dir.join("name")).unwrap_or_else(|| "desconocido".to_string());
        let mut pwm_files = Vec::new();
        let mut fan_files = Vec::new();

        if let Ok(files) = fs::read_dir(&dir) {
            for f in files.flatten() {
                let fname = f.file_name().to_string_lossy().into_owned();
                if fname.starts_with("pwm") && !fname.contains("auto_point") {
                    pwm_files.push(fname);
                } else if fname.starts_with("fan") && fname.ends_with("_input") {
                    fan_files.push(fname);
                }
            }
        }
        pwm_files.sort();
        fan_files.sort();

        let mut parts = Vec::new();
        if !fan_files.is_empty() {
            parts.push(format!("fans: {}", fan_files.join(", ")));
        }
        if !pwm_files.is_empty() {
            parts.push(format!("pwm: {}", pwm_files.join(", ")));
        }
        let detail = if parts.is_empty() {
            "solo sensores térmicos/voltaje".to_string()
        } else {
            parts.join(" · ")
        };
        lines.push(format!("- `{hw_name}` (`{sensor_name}`): {detail}"));
    }
    lines
}

fn collect_battery_threshold_lines(power_supply_root: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(power_supply_root) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with("BAT").then(|| e.path())
        })
        .collect();
    dirs.sort();

    let mut lines = Vec::new();
    for dir in dirs {
        let bat_name = dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("BAT");
        let mut nodes = Vec::new();
        if let Ok(files) = fs::read_dir(&dir) {
            for f in files.flatten() {
                let fname = f.file_name().to_string_lossy().into_owned();
                if fname.contains("charge_control")
                    || fname.contains("charge_stop")
                    || fname.contains("charge_start")
                    || fname.contains("charge_behaviour")
                    || fname.contains("conservation")
                {
                    nodes.push(fname);
                }
            }
        }
        nodes.sort();
        let detail = if nodes.is_empty() {
            "sin archivos de umbral de carga".to_string()
        } else {
            nodes.join(", ")
        };
        lines.push(format!("- `{bat_name}`: {detail}"));
    }
    lines
}

pub fn build_hardware_support_report_blocking() -> String {
    let sys_vendor =
        read_trimmed("/sys/class/dmi/id/sys_vendor").unwrap_or_else(|| "N/D".to_string());
    let product_name =
        read_trimmed("/sys/class/dmi/id/product_name").unwrap_or_else(|| "N/D".to_string());
    let product_family =
        read_trimmed("/sys/class/dmi/id/product_family").unwrap_or_else(|| "N/D".to_string());
    let board_name =
        read_trimmed("/sys/class/dmi/id/board_name").unwrap_or_else(|| "N/D".to_string());

    let kernel = crate::profile::read_kernel_version();
    let distro = crate::profile::read_distro_name();
    let (fan_backend, fan_writable) = detect_fan_backend();
    let platform_profile =
        read_trimmed("/sys/firmware/acpi/platform_profile").unwrap_or_else(|| "N/D".to_string());
    let platform_choices = read_trimmed("/sys/firmware/acpi/platform_profile_choices")
        .unwrap_or_else(|| "N/D".to_string());
    let hwmon_lines = collect_hwmon_support_lines(Path::new("/sys/class/hwmon"));
    let bat_lines = collect_battery_threshold_lines(Path::new("/sys/class/power_supply"));
    let acer_sense = resolve_acer_sense_dir().is_some();
    let battery_backend = match detect_battery_limit_backend() {
        BatteryLimitBackend::LinuwuSense(_) => "linuwu_sense",
        BatteryLimitBackend::ChargeControlEndThreshold(_) => "charge_control_end_threshold",
        BatteryLimitBackend::IdeapadConservationMode(_) => "ideapad_conservation_mode",
        BatteryLimitBackend::None => "ninguno",
    };

    let mut report = String::with_capacity(1024);
    report.push_str("### Informe de compatibilidad de equipo (Klementine)\n\n");
    report.push_str(&format!("- **Versión Klementine:** v{}\n", env!("CARGO_PKG_VERSION")));
    report.push_str(&format!("- **Fabricante:** {sys_vendor}\n"));
    report.push_str(&format!("- **Modelo:** {product_name}\n"));
    report.push_str(&format!("- **Familia:** {product_family}\n"));
    report.push_str(&format!("- **Placa:** {board_name}\n"));
    report.push_str(&format!("- **Distribución:** {distro}\n"));
    report.push_str(&format!("- **Kernel:** {kernel}\n"));
    report.push_str(&format!(
        "- **Control de ventiladores detectado:** `{fan_backend:?}` (escribible: {fan_writable}, acer_sense: {acer_sense})\n"
    ));
    report.push_str(&format!(
        "- **Límite de batería detectado:** `{battery_backend}`\n"
    ));
    report.push_str(&format!(
        "- **platform_profile:** `{platform_profile}` (opciones: `{platform_choices}`)\n"
    ));

    report.push_str("\n#### Sensores hwmon\n");
    if hwmon_lines.is_empty() {
        report.push_str("- Sin nodos hwmon detectados\n");
    } else {
        for line in hwmon_lines {
            report.push_str(&line);
            report.push('\n');
        }
    }

    report.push_str("\n#### Batería (archivos de umbral)\n");
    if bat_lines.is_empty() {
        report.push_str("- Sin batería interna detectada\n");
    } else {
        for line in bat_lines {
            report.push_str(&line);
            report.push('\n');
        }
    }

    let sensitive = collect_sensitive_system_literals();
    let refs: Vec<&str> = sensitive.iter().map(String::as_str).collect();
    sanitize_support_report(&report, &refs)
}

#[tauri::command]
pub async fn generate_hardware_support_report() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(build_hardware_support_report_blocking)
        .await
        .map_err(|e| format!("Error generando el informe de hardware: {e}"))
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
            (FanModeId::Max, [100, 100], true)
        );
        assert_eq!(classify_fan_mode([55, 55]), FanModeId::Breeze);
        assert_eq!(classify_fan_mode([85, 85]), FanModeId::Turbo);
    }

    #[test]
    fn safe_auto_step_never_replaces_a_custom_manual_target() {
        assert_eq!(
            current_safe_auto_step_pct([50, 50], Some(FanMarkerKind::Manual([50, 50]))),
            None
        );
        assert_eq!(
            current_safe_auto_step_pct([35, 35], Some(FanMarkerKind::Auto([35, 35]))),
            Some(35)
        );
        assert_eq!(current_safe_auto_step_pct([0, 0], None), Some(0));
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
        assert!(wd.is_active());
        assert_eq!(
            wd.evaluate(58_000, 56.0, 0.0, true, &[4800, 4800], SavedFanTarget::Auto),
            Some(WatchdogAction::Release {
                restore_target: SavedFanTarget::Auto,
            })
        );
        wd.complete_release();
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

    #[test]
    fn ac_battery_auto_switcher_transitions_and_respects_manual_override() {
        let mut sw = AcPowerAutoSwitcher::new(true);

        // Primera muestra en AC: solo memoriza el estado inicial
        assert_eq!(sw.evaluate(Some(true), PowerModeId::Turbo, false), None);

        // Desconecta cargador (AC -> Batería): guarda Turbo y pide cambiar a Silencio
        assert_eq!(
            sw.evaluate(Some(false), PowerModeId::Turbo, false),
            Some(AcSwitchAction::SwitchToQuiet)
        );

        // Sigue en batería: no repite cambio
        assert_eq!(sw.evaluate(Some(false), PowerModeId::Quiet, false), None);

        // Vuelve a conectar cargador (Batería -> AC): restaura Turbo
        assert_eq!(
            sw.evaluate(Some(true), PowerModeId::Quiet, false),
            Some(AcSwitchAction::RestoreProfile(PowerModeId::Turbo))
        );

        // Nuevo ciclo: desconecta cargador estando en Equilibrado -> Silencio
        assert_eq!(
            sw.evaluate(Some(false), PowerModeId::Balanced, false),
            Some(AcSwitchAction::SwitchToQuiet)
        );
        // El usuario cambia manualmente a Turbo mientras está en batería
        sw.record_manual_override();
        // Al enchufar el cargador NO debe sobreescribir la elección manual del usuario
        assert_eq!(sw.evaluate(Some(true), PowerModeId::Turbo, false), None);

        // Si hay una regla automática por app activa, no interfiere
        assert_eq!(sw.evaluate(Some(false), PowerModeId::Turbo, true), None);
        assert_eq!(sw.evaluate(Some(true), PowerModeId::Turbo, true), None);

        // Detección sysfs /sys/class/power_supply/*/online
        let tmp_ps = std::env::temp_dir().join(format!(
            "klementine-ac-online-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_ps);
        fs::create_dir_all(tmp_ps.join("ADP1")).unwrap();
        fs::write(tmp_ps.join("ADP1/type"), "Mains\n").unwrap();
        fs::write(tmp_ps.join("ADP1/online"), "1\n").unwrap();
        assert_eq!(detect_ac_online_in_dir(&tmp_ps), Some(true));
        fs::write(tmp_ps.join("ADP1/online"), "0\n").unwrap();
        assert_eq!(detect_ac_online_in_dir(&tmp_ps), Some(false));
        let _ = fs::remove_dir_all(&tmp_ps);
    }

    #[test]
    fn support_report_privacy_sanitizer_strips_all_sensitive_identifiers() {
        let dirty = "\
Usuario: alice_dev
Ruta: /home/alice_dev/.config/klementine
Equipo: laptop-workstation-01
Serial: SN-99887766XYZ
UUID: 550e8400-e29b-41d4-a716-446655440000
MAC: aa:bb:cc:dd:ee:ff
IP: 192.168.1.42 y 10.0.0.5
Modelo: Acer Nitro ANV15-52
";
        let clean = sanitize_support_report(
            dirty,
            &["alice_dev", "laptop-workstation-01", "SN-99887766XYZ"],
        );

        assert!(!clean.contains("alice_dev"));
        assert!(!clean.contains("/home/alice_dev"));
        assert!(!clean.contains("laptop-workstation-01"));
        assert!(!clean.contains("SN-99887766XYZ"));
        assert!(!clean.contains("550e8400-e29b-41d4-a716-446655440000"));
        assert!(!clean.contains("aa:bb:cc:dd:ee:ff"));
        assert!(!clean.contains("192.168.1.42"));
        assert!(!clean.contains("10.0.0.5"));
        assert!(clean.contains("Acer Nitro ANV15-52"));

        // El informe real generado en vivo nunca debe contener usuario ni hostname ni seriales
        let live_report = build_hardware_support_report_blocking();
        assert!(live_report.contains("Informe de compatibilidad de equipo"));
        if let Ok(user) = std::env::var("USER") {
            if user.trim().len() >= 3 {
                assert!(!live_report.contains(user.trim()));
            }
        }
        if let Some(host) = read_trimmed("/proc/sys/kernel/hostname") {
            if host.len() >= 3 {
                assert!(!live_report.contains(&host));
            }
        }
    }
}
