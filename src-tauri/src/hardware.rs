use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const HELPER_PATH: &str = "/usr/local/bin/klementine-helper";
const NITRO_SENSE_DIR: &str = "/sys/devices/platform/acer-wmi/nitro_sense";
const PREDATOR_SENSE_DIR: &str = "/sys/devices/platform/acer-wmi/predator_sense";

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

fn read_trimmed(path: impl AsRef<Path>) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn resolve_acer_sense_dir() -> Option<PathBuf> {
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

fn classify_fan_mode(pct: [u8; 2]) -> FanModeId {
    match pct {
        [0, 0] => FanModeId::Auto,
        [50, 50] => FanModeId::Breeze,
        [100, 100] => FanModeId::Turbo,
        _ => FanModeId::Manual,
    }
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
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference"))
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/scaling_governor"))
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"))
        .unwrap_or_else(|| "powersave".to_string())
}

pub fn read_cpu_turbo_and_perf_pct() -> (bool, u8) {
    let turbo_enabled = if let Some(no_turbo) =
        read_trimmed("/sys/devices/system/cpu/intel_pstate/no_turbo")
    {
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
        let scaling_max =
            read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/scaling_max_freq")
                .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq"))
                .and_then(|v| v.parse::<u64>().ok());
        let cpuinfo_max =
            read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/cpuinfo_max_freq")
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

pub fn read_hardware_state() -> HardwareState {
    let acer_dir = resolve_acer_sense_dir();
    let nitro_sense_available = acer_dir.is_some();

    let battery_limiter = acer_dir
        .as_ref()
        .and_then(|dir| read_trimmed(dir.join("battery_limiter")))
        .map(|val| val == "1")
        .unwrap_or(false);

    let fan_speed_pct = acer_dir
        .as_ref()
        .and_then(|dir| read_trimmed(dir.join("fan_speed")))
        .map(|val| parse_fan_speed_pct(&val))
        .unwrap_or([0, 0]);

    let max_fan = fan_speed_pct == [100, 100];
    let fan_mode = classify_fan_mode(fan_speed_pct);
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
            "Control de hardware no activado · Actívalo en 1 clic desde Ajustes → Componentes."
                .to_string(),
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
            "Limitador de batería no disponible en este equipo (requiere módulo linuwu_sense)."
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
            "Control de ventiladores no disponible en este equipo (requiere módulo linuwu_sense)."
                .to_string(),
        );
    }

    tauri::async_runtime::spawn_blocking(move || {
        let pct = if enabled { "100" } else { "0" };
        run_privileged_helper(&["fan-speed", pct, pct])?;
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
        let cpu_s = cpu_pct.to_string();
        let gpu_s = gpu_pct.to_string();
        run_privileged_helper(&["fan-speed", &cpu_s, &gpu_s])?;
        Ok(read_hardware_state())
    })
    .await
    .map_err(|e| format!("Error interno al ajustar ventiladores: {e}"))?
}

#[tauri::command]
pub async fn set_power_mode(mode: PowerModeId) -> Result<HardwareState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_privileged_helper(&["power-mode", mode.as_str()])?;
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
    fn parses_fan_speed_pairs() {
        assert_eq!(parse_fan_speed_pct("0,0\n"), [0, 0]);
        assert_eq!(parse_fan_speed_pct("50,50"), [50, 50]);
        assert_eq!(parse_fan_speed_pct("100,100\n"), [100, 100]);
        assert_eq!(classify_fan_mode([50, 50]), FanModeId::Breeze);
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
