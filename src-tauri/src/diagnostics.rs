use crate::hardware::{read_hardware_state, CpuLimitMode, FanModeId, HardwareState};
use crate::metrics::{
    read_cpu_temperature_c, read_dedicated_gpu_telemetry, read_fans_rpm, read_top_ram_process,
    GpuAppProcess, MetricsState,
};
use crate::profile::{read_trimmed, HardwareBackend, SystemProfile};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::Disks;
use tauri::Emitter;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FindingSeverity {
    Critical,
    Improvable,
    Optimal,
}

impl FindingSeverity {
    fn sort_rank(self) -> u8 {
        match self {
            Self::Critical => 0,
            Self::Improvable => 1,
            Self::Optimal => 2,
        }
    }

    fn es_label(self) -> &'static str {
        match self {
            Self::Critical => "Crítico",
            Self::Improvable => "Mejorable",
            Self::Optimal => "Óptimo",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticActionId {
    EnableBattery80,
    ApplyGaming90,
    SetFansAuto,
    OpenGpuView,
    OpenCpuView,
    OpenFansView,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThermalTrend {
    Stable,
    Rising,
    Falling,
}

impl ThermalTrend {
    pub fn es_label(self) -> &'static str {
        match self {
            Self::Stable => "estable",
            Self::Rising => "subiendo",
            Self::Falling => "bajando",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AreaScore {
    pub id: String,
    pub label: String,
    pub score: u8,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticFinding {
    pub id: String,
    pub area: String,
    pub title: String,
    pub severity: FindingSeverity,
    pub metric_badge: String,
    pub explanation: String,
    pub detail_note: String,
    pub action_id: Option<DiagnosticActionId>,
    pub action_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepDiagnosticReport {
    pub overall_score: u8,
    pub overall_label: String,
    pub executive_summary: String,
    pub area_scores: Vec<AreaScore>,
    pub findings: Vec<DiagnosticFinding>,
    pub export_text: String,
    pub sample_count: u8,
    pub duration_ms: u64,
    pub timestamp_epoch_secs: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticProgressEvent {
    phase: u8,
    total_phases: u8,
    label: String,
    progress: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MemInfoSnapshot {
    pub total_kb: u64,
    pub available_kb: u64,
    pub swap_total_kb: u64,
    pub swap_free_kb: u64,
}

impl MemInfoSnapshot {
    pub fn ram_total_gb(&self) -> f32 {
        (self.total_kb as f64 / 1_048_576.0) as f32
    }

    pub fn ram_used_gb(&self) -> f32 {
        let used_kb = self.total_kb.saturating_sub(self.available_kb);
        (used_kb as f64 / 1_048_576.0) as f32
    }

    pub fn ram_available_gb(&self) -> f32 {
        (self.available_kb as f64 / 1_048_576.0) as f32
    }

    pub fn ram_used_pct(&self) -> u8 {
        if self.total_kb == 0 {
            return 0;
        }
        let used = self.total_kb.saturating_sub(self.available_kb);
        ((used as f64 / self.total_kb as f64) * 100.0)
            .round()
            .clamp(0.0, 100.0) as u8
    }

    pub fn swap_used_gb(&self) -> f32 {
        let used_kb = self.swap_total_kb.saturating_sub(self.swap_free_kb);
        (used_kb as f64 / 1_048_576.0) as f32
    }

    pub fn swap_used_pct(&self) -> u8 {
        if self.swap_total_kb == 0 {
            return 0;
        }
        let used = self.swap_total_kb.saturating_sub(self.swap_free_kb);
        ((used as f64 / self.swap_total_kb as f64) * 100.0)
            .round()
            .clamp(0.0, 100.0) as u8
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MemoryPsiSnapshot {
    pub some_avg10: f32,
    pub some_avg60: f32,
    pub full_avg10: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BatteryAuditData {
    pub present: bool,
    pub capacity_pct: u8,
    pub health_pct: Option<u8>,
    pub wear_pct: Option<u8>,
    pub cycles: Option<u32>,
    pub status: Option<String>,
    pub power_w: Option<f32>,
    pub limiter_supported: bool,
    pub limiter_enabled: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DiskMountUsage {
    pub mount_point: String,
    pub fs_type: String,
    pub total_gb: f32,
    pub available_gb: f32,
    pub used_pct: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GpuAuditData {
    pub has_dedicated: bool,
    pub has_integrated: bool,
    pub dedicated_name: Option<String>,
    pub dgpu_suspended: bool,
    pub usage_pct: f32,
    pub temp_c: f32,
    pub power_w: f32,
    pub active_apps: Vec<GpuAppProcess>,
}

#[derive(Debug, Clone)]
pub struct DiagnosticRawSnapshot {
    pub model_name: String,
    pub distro_name: String,
    pub kernel_version: String,
    pub cpu_temps_c: Vec<f32>,
    pub cpu_critical_c: f32,
    pub throttle_count_start: u64,
    pub throttle_count_end: u64,
    pub throttle_counters_available: bool,
    pub cpu_limit_mode: CpuLimitMode,
    pub cpu_max_perf_pct: u8,
    pub cpu_epp_supported: bool,
    pub fans_rpm_avg: Vec<u32>,
    pub fan_mode: FanModeId,
    pub fan_speed_pct: [u8; 2],
    pub max_fan: bool,
    pub fan_control_supported: bool,
    pub battery: BatteryAuditData,
    pub meminfo: MemInfoSnapshot,
    pub has_zram: bool,
    pub psi: Option<MemoryPsiSnapshot>,
    pub top_ram_process: Option<(u32, String, f32)>,
    pub disks: Vec<DiskMountUsage>,
    pub gpu: GpuAuditData,
    pub sample_count: u8,
    pub duration_ms: u64,
}

pub fn parse_proc_meminfo(raw: &str) -> MemInfoSnapshot {
    let mut total_kb = 0_u64;
    let mut available_kb: Option<u64> = None;
    let mut free_kb = 0_u64;
    let mut buffers_kb = 0_u64;
    let mut cached_kb = 0_u64;
    let mut swap_total_kb = 0_u64;
    let mut swap_free_kb = 0_u64;

    for line in raw.lines() {
        let Some((key, rest)) = line.split_once(':') else {
            continue;
        };
        let value = rest
            .split_ascii_whitespace()
            .next()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);

        match key.trim() {
            "MemTotal" => total_kb = value,
            "MemAvailable" => available_kb = Some(value),
            "MemFree" => free_kb = value,
            "Buffers" => buffers_kb = value,
            "Cached" => cached_kb = value,
            "SwapTotal" => swap_total_kb = value,
            "SwapFree" => swap_free_kb = value,
            _ => {}
        }
    }

    let resolved_available = available_kb
        .unwrap_or_else(|| free_kb.saturating_add(buffers_kb).saturating_add(cached_kb))
        .min(total_kb);

    MemInfoSnapshot {
        total_kb,
        available_kb: resolved_available,
        swap_total_kb,
        swap_free_kb: swap_free_kb.min(swap_total_kb),
    }
}

pub fn parse_memory_psi(raw: &str) -> Option<MemoryPsiSnapshot> {
    let mut some_avg10: Option<f32> = None;
    let mut some_avg60: Option<f32> = None;
    let mut full_avg10: Option<f32> = None;

    for line in raw.lines() {
        let mut tokens = line.split_ascii_whitespace();
        let Some(kind) = tokens.next() else {
            continue;
        };
        for token in tokens {
            let Some((k, v)) = token.split_once('=') else {
                continue;
            };
            let Ok(num) = v.parse::<f32>() else {
                continue;
            };
            if !num.is_finite() {
                continue;
            }
            match (kind, k) {
                ("some", "avg10") => some_avg10 = Some(num),
                ("some", "avg60") => some_avg60 = Some(num),
                ("full", "avg10") => full_avg10 = Some(num),
                _ => {}
            }
        }
    }

    Some(MemoryPsiSnapshot {
        some_avg10: some_avg10?,
        some_avg60: some_avg60.unwrap_or(0.0),
        full_avg10: full_avg10.unwrap_or(0.0),
    })
}

pub fn read_battery_audit_from_dir(
    power_supply_root: &Path,
    limiter_supported: bool,
    limiter_enabled: bool,
) -> BatteryAuditData {
    let Ok(entries) = fs::read_dir(power_supply_root) else {
        return BatteryAuditData {
            present: false,
            capacity_pct: 0,
            health_pct: None,
            wear_pct: None,
            cycles: None,
            status: None,
            power_w: None,
            limiter_supported,
            limiter_enabled,
        };
    };

    let mut bat_dirs: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with("BAT") {
                Some(e.path())
            } else {
                None
            }
        })
        .collect();
    bat_dirs.sort();

    for dir in bat_dirs {
        let Some(cap) = read_trimmed(dir.join("capacity")).and_then(|v| v.parse::<u16>().ok())
        else {
            continue;
        };

        let compute_health = |full_file: &str, design_file: &str| -> Option<u8> {
            let full = read_trimmed(dir.join(full_file))?.parse::<u64>().ok()?;
            let design = read_trimmed(dir.join(design_file))?.parse::<u64>().ok()?;
            if full == 0 || design == 0 {
                return None;
            }
            let pct = ((full as f64 / design as f64) * 100.0).round();
            if !pct.is_finite() || pct <= 0.0 {
                return None;
            }
            Some(pct.clamp(1.0, 100.0) as u8)
        };

        let health_pct = compute_health("energy_full", "energy_full_design")
            .or_else(|| compute_health("charge_full", "charge_full_design"));
        let wear_pct = health_pct.map(|h| 100_u8.saturating_sub(h));

        let cycles = read_trimmed(dir.join("cycle_count"))
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|&c| c > 0);

        let status = read_trimmed(dir.join("status"));

        let power_w = read_trimmed(dir.join("power_now"))
            .and_then(|v| v.parse::<i64>().ok())
            .map(|uw| (uw.unsigned_abs() as f64 / 1_000_000.0) as f32)
            .or_else(|| {
                let current_ua = read_trimmed(dir.join("current_now"))
                    .and_then(|v| v.parse::<i64>().ok())?;
                let voltage_uv = read_trimmed(dir.join("voltage_now"))
                    .and_then(|v| v.parse::<i64>().ok())?;
                let watts = ((current_ua.unsigned_abs() as f64)
                    * (voltage_uv.unsigned_abs() as f64))
                    / 1_000_000_000_000.0;
                Some(watts as f32)
            })
            .filter(|w| w.is_finite() && (0.0..=300.0).contains(w))
            .map(|w| (w * 10.0).round() / 10.0);

        return BatteryAuditData {
            present: true,
            capacity_pct: cap.min(100) as u8,
            health_pct,
            wear_pct,
            cycles,
            status,
            power_w,
            limiter_supported,
            limiter_enabled,
        };
    }

    BatteryAuditData {
        present: false,
        capacity_pct: 0,
        health_pct: None,
        wear_pct: None,
        cycles: None,
        status: None,
        power_w: None,
        limiter_supported,
        limiter_enabled,
    }
}

fn read_cpu_critical_temp_c() -> f32 {
    let cpu_drivers = ["coretemp", "k10temp", "zenpower", "cpu_thermal", "fam15h_power"];
    let Ok(entries) = fs::read_dir("/sys/class/hwmon") else {
        return 100.0;
    };

    for entry in entries.flatten() {
        let dir = entry.path();
        let Some(driver) = read_trimmed(dir.join("name")) else {
            continue;
        };
        if !cpu_drivers.contains(&driver.as_str()) {
            continue;
        }
        let Ok(files) = fs::read_dir(&dir) else {
            continue;
        };
        for file in files.flatten() {
            let fname = file.file_name().to_string_lossy().into_owned();
            if fname.starts_with("temp") && fname.ends_with("_crit") {
                if let Some(raw) = read_trimmed(file.path()) {
                    if let Ok(milli_c) = raw.parse::<i64>() {
                        let c = milli_c as f32 / 1000.0;
                        if (80.0..=115.0).contains(&c) {
                            return c;
                        }
                    }
                }
            }
        }
    }
    100.0
}

fn read_thermal_throttle_counter() -> (u64, bool) {
    let Ok(entries) = fs::read_dir("/sys/devices/system/cpu") else {
        return (0, false);
    };

    let mut available = false;
    let mut max_pkg = 0_u64;
    let mut sum_core = 0_u64;
    let mut seen_core_ids = HashSet::new();

    for entry in entries.flatten() {
        let fname = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = fname.strip_prefix("cpu") else {
            continue;
        };
        if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }

        let throttle_dir = entry.path().join("thermal_throttle");
        if !throttle_dir.is_dir() {
            continue;
        }

        if let Some(val) = read_trimmed(throttle_dir.join("package_throttle_count"))
            .and_then(|v| v.parse::<u64>().ok())
        {
            available = true;
            max_pkg = max_pkg.max(val);
        }

        if let Some(val) = read_trimmed(throttle_dir.join("core_throttle_count"))
            .and_then(|v| v.parse::<u64>().ok())
        {
            available = true;
            // Deduplicate SMT sibling threads sharing the same physical core_id
            let core_key = read_trimmed(entry.path().join("topology/core_id"))
                .unwrap_or_else(|| fname.clone());
            if seen_core_ids.insert(core_key) {
                sum_core = sum_core.saturating_add(val);
            }
        }
    }

    (max_pkg.max(sum_core), available)
}

fn detect_zram_swap() -> bool {
    fs::read_to_string("/proc/swaps")
        .map(|s| s.to_ascii_lowercase().contains("zram"))
        .unwrap_or(false)
}

fn read_root_and_home_disks() -> Vec<DiskMountUsage> {
    let disks = Disks::new_with_refreshed_list();
    let mut result = Vec::new();
    let mut seen_signatures: HashSet<(String, u64)> = HashSet::new();

    for target in ["/", "/home"] {
        if let Some(disk) = disks
            .list()
            .iter()
            .find(|d| d.mount_point() == Path::new(target) && d.total_space() > 0)
        {
            let total = disk.total_space();
            let avail = disk.available_space();
            let dev_name = disk.name().to_string_lossy().into_owned();
            // Skip duplicate Btrfs subvolume or bind mount sharing identical device & size when /home == /
            if target == "/home" && !seen_signatures.insert((dev_name.clone(), total)) {
                continue;
            }
            seen_signatures.insert((dev_name, total));

            let used = total.saturating_sub(avail);
            let used_pct = ((used as f64 / total as f64) * 100.0)
                .round()
                .clamp(0.0, 100.0) as u8;
            let fs_type = disk.file_system().to_string_lossy().into_owned();

            result.push(DiskMountUsage {
                mount_point: target.to_string(),
                fs_type,
                total_gb: (total as f64 / 1_073_741_824.0) as f32,
                available_gb: (avail as f64 / 1_073_741_824.0) as f32,
                used_pct,
            });
        }
    }

    result
}

pub fn classify_thermal_trend(samples: &[f32]) -> ThermalTrend {
    if samples.len() < 2 {
        return ThermalTrend::Stable;
    }
    let first = samples[0];
    let last = *samples.last().unwrap_or(&first);
    let delta = last - first;
    if delta >= 2.5 {
        ThermalTrend::Rising
    } else if delta <= -2.5 {
        ThermalTrend::Falling
    } else {
        ThermalTrend::Stable
    }
}

pub fn score_to_overall_label(score: u8) -> &'static str {
    match score {
        90..=100 => "Óptimo",
        75..=89 => "Muy bueno",
        55..=74 => "Margen de mejora",
        _ => "Requiere atención",
    }
}

fn format_vram_mb(mb: u32) -> String {
    if mb >= 1024 {
        format!("{:.1} GB", mb as f32 / 1024.0)
    } else {
        format!("{mb} MB")
    }
}

/// Procesos esenciales del compositor del escritorio o de la propia app Klementine
/// que nunca deben recomendarse cerrar ni penalizar la GPU cuando solo ocupan VRAM mínima en reposo.
pub fn is_essential_compositor_or_self_process(name: &str) -> bool {
    let base = name
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or(name.trim())
        .to_ascii_lowercase();

    matches!(
        base.as_str(),
        "kwin_wayland"
            | "kwin_x11"
            | "plasmashell"
            | "xorg"
            | "xorg.wrap"
            | "xwayland"
            | "gnome-shell"
            | "mutter"
            | "hyprland"
            | "sway"
            | "klementine"
            | "webkitwebprocess"
            | "webkitgpuprocess"
    )
}

fn format_fan_mode(mode: FanModeId, pct: [u8; 2]) -> String {
    match mode {
        FanModeId::Auto => "Auto".to_string(),
        FanModeId::Curve => format!("Curva {}%", pct[0]),
        FanModeId::Breeze => format!("Brisa {}%", if pct[0] > 0 { pct[0] } else { 55 }),
        FanModeId::Turbo => format!("Turbo {}%", if pct[0] > 0 { pct[0] } else { 85 }),
        FanModeId::Max => "Max Fan 100%".to_string(),
        FanModeId::Manual => format!("Manual {}%/{}%", pct[0], pct[1]),
    }
}

fn format_cpu_mode(mode: CpuLimitMode, pct: u8) -> String {
    match mode {
        CpuLimitMode::Eco => "Eco 50%".to_string(),
        CpuLimitMode::Gaming => "Gaming 90%".to_string(),
        CpuLimitMode::Turbo => "Turbo 100%".to_string(),
        CpuLimitMode::Custom => format!("Manual {pct}%"),
    }
}

fn format_battery_status_es(status: Option<&str>) -> &'static str {
    match status.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("charging") => "Cargando",
        Some("discharging") => "En batería",
        Some("not charging") => "Enchufado sin carga",
        Some("full") => "Completa (enchufado)",
        _ => "Enchufado",
    }
}

/// Core deterministic scoring & correlation engine — pure function for unit testing.
pub fn evaluate_diagnostic_snapshot(snap: &DiagnosticRawSnapshot) -> DeepDiagnosticReport {
    let mut findings: Vec<DiagnosticFinding> = Vec::new();

    // -------------------------------------------------------------------------
    // 1. TÉRMICA Y THROTTLING
    // -------------------------------------------------------------------------
    let valid_cpu_temps: Vec<f32> = snap
        .cpu_temps_c
        .iter()
        .copied()
        .filter(|t| t.is_finite() && *t > 1.0)
        .collect();
    let avg_cpu_temp = if valid_cpu_temps.is_empty() {
        0.0
    } else {
        valid_cpu_temps.iter().sum::<f32>() / valid_cpu_temps.len() as f32
    };
    let peak_cpu_temp = valid_cpu_temps
        .iter()
        .copied()
        .fold(0.0_f32, f32::max);
    let trend = classify_thermal_trend(&valid_cpu_temps);
    let margin_c = (snap.cpu_critical_c - peak_cpu_temp).max(0.0);
    let throttle_delta = snap
        .throttle_count_end
        .saturating_sub(snap.throttle_count_start);

    let active_gpu_temp = if snap.gpu.has_dedicated && !snap.gpu.dgpu_suspended && snap.gpu.temp_c > 1.0 {
        Some(snap.gpu.temp_c)
    } else {
        None
    };
    let max_system_temp = active_gpu_temp.map_or(peak_cpu_temp, |g| peak_cpu_temp.max(g));

    let mut thermal_score: i32 = 100;
    if peak_cpu_temp >= 92.0 || active_gpu_temp.is_some_and(|g| g >= 86.0) {
        thermal_score -= 48;
    } else if peak_cpu_temp >= 84.0 || active_gpu_temp.is_some_and(|g| g >= 81.0) {
        thermal_score -= 30;
    } else if peak_cpu_temp >= 75.0 || active_gpu_temp.is_some_and(|g| g >= 74.0) {
        thermal_score -= 14;
    } else if peak_cpu_temp >= 68.0 {
        thermal_score -= 5;
    }

    if throttle_delta > 0 {
        thermal_score -= 22;
    } else if snap.throttle_count_end > 0 && peak_cpu_temp >= 80.0 {
        thermal_score -= 8;
    }

    if trend == ThermalTrend::Rising && peak_cpu_temp >= 75.0 {
        thermal_score -= 8;
    }
    if snap.cpu_limit_mode == CpuLimitMode::Turbo && peak_cpu_temp >= 74.0 {
        thermal_score -= 6;
    }
    let thermal_score = thermal_score.clamp(10, 100) as u8;

    let thermal_severity = if peak_cpu_temp >= 88.0 || throttle_delta > 0 || active_gpu_temp.is_some_and(|g| g >= 85.0) {
        FindingSeverity::Critical
    } else if peak_cpu_temp >= 75.0 || active_gpu_temp.is_some_and(|g| g >= 76.0) || (snap.cpu_limit_mode == CpuLimitMode::Turbo && peak_cpu_temp >= 70.0) {
        FindingSeverity::Improvable
    } else {
        FindingSeverity::Optimal
    };

    let cpu_temp_round = avg_cpu_temp.round() as i32;
    let margin_round = margin_c.round() as i32;
    let thermal_badge = match active_gpu_temp {
        Some(g) => format!(
            "CPU {}°C · GPU {}°C · {}",
            cpu_temp_round,
            g.round() as i32,
            trend.es_label()
        ),
        None => format!("CPU {}°C · {}", cpu_temp_round, trend.es_label()),
    };

    let (thermal_title, thermal_explanation, thermal_action) = if throttle_delta > 0 {
        (
            "Estrangulamiento térmico activo en CPU",
            format!(
                "El procesador alcanzó {}°C (tendencia {}) y registró {} eventos nuevos de recorte térmico durante las mediciones. Bajar el tope a Gaming 90% reduce picos de calor sin pérdida notable de fluidez.",
                peak_cpu_temp.round() as i32,
                trend.es_label(),
                throttle_delta
            ),
            if snap.cpu_epp_supported && snap.cpu_limit_mode != CpuLimitMode::Gaming && snap.cpu_limit_mode != CpuLimitMode::Eco {
                Some((DiagnosticActionId::ApplyGaming90, "Aplicar Gaming 90%"))
            } else {
                Some((DiagnosticActionId::OpenCpuView, "Revisar CPU →"))
            },
        )
    } else if thermal_severity == FindingSeverity::Critical {
        (
            "Temperaturas elevadas con poco margen",
            format!(
                "La CPU trabaja a {}°C (solo {}°C de margen hasta el límite crítico de {}°C, tendencia {}). Conviene recortar el perfil a Gaming 90% y comprobar la entrada de aire inferior.",
                peak_cpu_temp.round() as i32,
                margin_round,
                snap.cpu_critical_c.round() as i32,
                trend.es_label()
            ),
            if snap.cpu_epp_supported && snap.cpu_limit_mode != CpuLimitMode::Gaming && snap.cpu_limit_mode != CpuLimitMode::Eco {
                Some((DiagnosticActionId::ApplyGaming90, "Aplicar Gaming 90%"))
            } else {
                Some((DiagnosticActionId::OpenCpuView, "Abrir vista CPU →"))
            },
        )
    } else if thermal_severity == FindingSeverity::Improvable {
        let is_turbo = snap.cpu_limit_mode == CpuLimitMode::Turbo || snap.cpu_max_perf_pct >= 95;
        (
            if is_turbo {
                "Temperatura templada con perfil Turbo al 100%"
            } else {
                "Temperatura moderada bajo carga"
            },
            if is_turbo {
                format!(
                    "CPU en {}°C (tendencia {}, margen {}°C) con el procesador liberado al {}%. Cambiar a Gaming 90% suele bajar 6–10 °C manteniendo casi el mismo rendimiento.",
                    cpu_temp_round,
                    trend.es_label(),
                    margin_round,
                    snap.cpu_max_perf_pct
                )
            } else {
                format!(
                    "CPU en {}°C con tendencia {} y {}°C de margen térmico. Todo funciona dentro de límites seguros, pero vigila si la carga continúa subiendo.",
                    cpu_temp_round,
                    trend.es_label(),
                    margin_round
                )
            },
            if is_turbo && snap.cpu_epp_supported {
                Some((DiagnosticActionId::ApplyGaming90, "Aplicar Gaming 90%"))
            } else {
                Some((DiagnosticActionId::OpenCpuView, "Ver núcleos CPU →"))
            },
        )
    } else {
        (
            "Térmica fresca y estable",
            format!(
                "CPU en {}°C con tendencia {} y {}°C de margen hasta el límite crítico. El perfil {} mantiene el equipo bien refrigerado sin recortes térmicos.",
                cpu_temp_round,
                trend.es_label(),
                margin_round,
                format_cpu_mode(snap.cpu_limit_mode, snap.cpu_max_perf_pct)
            ),
            None,
        )
    };

    let throttle_note = if snap.throttle_counters_available {
        if snap.throttle_count_end == 0 {
            format!("Margen {}°C · Sin recortes térmicos", margin_round)
        } else {
            format!(
                "Margen {}°C · {} recortes térmicos registrados",
                margin_round, snap.throttle_count_end
            )
        }
    } else {
        format!(
            "Margen {}°C hasta {}°C · {}",
            margin_round,
            snap.cpu_critical_c.round() as i32,
            format_cpu_mode(snap.cpu_limit_mode, snap.cpu_max_perf_pct)
        )
    };

    findings.push(DiagnosticFinding {
        id: "thermal".to_string(),
        area: "Térmica".to_string(),
        title: thermal_title.to_string(),
        severity: thermal_severity,
        metric_badge: thermal_badge,
        explanation: thermal_explanation,
        detail_note: throttle_note,
        action_id: thermal_action.map(|a| a.0),
        action_label: thermal_action.map(|a| a.1.to_string()),
    });

    // -------------------------------------------------------------------------
    // 2. EFICIENCIA DE VENTILACIÓN
    // -------------------------------------------------------------------------
    let fan_cpu_rpm = snap.fans_rpm_avg.first().copied().unwrap_or(0);
    let fan_gpu_rpm = snap.fans_rpm_avg.get(1).copied().unwrap_or(0);
    let max_fan_rpm = fan_cpu_rpm.max(fan_gpu_rpm);
    let has_fan_readings = !snap.fans_rpm_avg.is_empty();
    let max_manual_pct = snap.fan_speed_pct[0].max(snap.fan_speed_pct[1]);

    let cool_overkill_max = snap.max_fan && max_system_temp < 55.0;
    let cool_overkill_manual = !snap.max_fan
        && snap.fan_mode != FanModeId::Auto
        && snap.fan_mode != FanModeId::Curve
        && max_manual_pct >= 50
        && max_system_temp < 55.0;
    let hot_insufficient_airflow = max_system_temp > 80.0
        && ((has_fan_readings && max_fan_rpm < 2400)
            || (snap.fan_mode == FanModeId::Manual && max_manual_pct < 55));

    let mut vent_score: i32 = 100;
    if hot_insufficient_airflow {
        vent_score -= 42;
    } else if cool_overkill_max {
        vent_score -= 26;
    } else if cool_overkill_manual {
        vent_score -= 16;
    } else if snap.max_fan && max_system_temp < 68.0 {
        vent_score -= 14;
    } else if max_system_temp > 82.0 && max_fan_rpm < 3400 && has_fan_readings {
        vent_score -= 12;
    }
    let vent_score = vent_score.clamp(20, 100) as u8;

    let vent_severity = if hot_insufficient_airflow {
        FindingSeverity::Critical
    } else if cool_overkill_max || cool_overkill_manual || (snap.max_fan && max_system_temp < 68.0) {
        FindingSeverity::Improvable
    } else {
        FindingSeverity::Optimal
    };

    let fan_mode_str = format_fan_mode(snap.fan_mode, snap.fan_speed_pct);
    let vent_badge = if has_fan_readings {
        format!("{fan_mode_str} · {fan_cpu_rpm}/{fan_gpu_rpm} RPM")
    } else {
        format!("{fan_mode_str} · Sin sensores RPM")
    };

    let (vent_title, vent_explanation, vent_action) = if hot_insufficient_airflow {
        (
            "Caudal de ventilación insuficiente para esta temperatura",
            format!(
                "El equipo supera los {}°C pero las turbinas giran con poco caudal ({} RPM en modo {}). Sube la curva de ventiladores o pasa a Auto para evitar acumulación de calor.",
                max_system_temp.round() as i32,
                max_fan_rpm,
                fan_mode_str
            ),
            if snap.fan_control_supported {
                Some((DiagnosticActionId::OpenFansView, "Ajustar ventiladores →"))
            } else {
                None
            },
        )
    } else if cool_overkill_max {
        (
            "Max Fan activo con el equipo fresco",
            format!(
                "Ambas turbinas están forzadas al 100% ({}/{} RPM) mientras la temperatura máxima es solo {}°C. Volver a Auto elimina ruido innecesario y prolonga la vida de los rodamientos.",
                fan_cpu_rpm,
                fan_gpu_rpm,
                max_system_temp.round() as i32
            ),
            if snap.fan_control_supported {
                Some((DiagnosticActionId::SetFansAuto, "Volver ventiladores a Auto"))
            } else {
                None
            },
        )
    } else if cool_overkill_manual || (snap.max_fan && max_system_temp < 68.0) {
        (
            "Ventilación manual alta sin carga térmica",
            format!(
                "El modo {} mantiene las turbinas altas ({}/{} RPM) con el sistema a {}°C. Puedes pasar a Auto para recuperar silencio automáticamente.",
                fan_mode_str,
                fan_cpu_rpm,
                fan_gpu_rpm,
                max_system_temp.round() as i32
            ),
            if snap.fan_control_supported {
                Some((DiagnosticActionId::SetFansAuto, "Volver ventiladores a Auto"))
            } else {
                None
            },
        )
    } else {
        (
            "Ventilación equilibrada con la temperatura",
            if has_fan_readings {
                format!(
                    "Modo {} operando a {}/{} RPM en buena proporción con los {}°C medidos. Sin ruido desperdiciado ni déficit de caudal.",
                    fan_mode_str,
                    fan_cpu_rpm,
                    fan_gpu_rpm,
                    max_system_temp.round() as i32
                )
            } else {
                "Este equipo gestiona sus ventiladores desde el firmware sin exponer lecturas RPM al sistema.".to_string()
            },
            None,
        )
    };

    let vent_detail = if !has_fan_readings {
        "Gestión automática por firmware".to_string()
    } else if max_fan_rpm <= 2200 {
        "Perfil acústico silencioso".to_string()
    } else if max_fan_rpm <= 3600 {
        "Perfil acústico moderado".to_string()
    } else {
        "Perfil acústico alto".to_string()
    };

    findings.push(DiagnosticFinding {
        id: "ventilation".to_string(),
        area: "Ventilación".to_string(),
        title: vent_title.to_string(),
        severity: vent_severity,
        metric_badge: vent_badge,
        explanation: vent_explanation,
        detail_note: vent_detail,
        action_id: vent_action.map(|a| a.0),
        action_label: vent_action.map(|a| a.1.to_string()),
    });

    // -------------------------------------------------------------------------
    // 3. BATERÍA Y ENERGÍA
    // -------------------------------------------------------------------------
    let bat = &snap.battery;
    let mut battery_score: i32 = 100;
    let battery_severity: FindingSeverity;
    let battery_title: &str;
    let battery_badge: String;
    let battery_explanation: String;
    let battery_detail: String;
    let mut battery_action: Option<(DiagnosticActionId, &str)> = None;

    if !bat.present {
        battery_severity = FindingSeverity::Optimal;
        battery_title = "Alimentación directa de red";
        battery_badge = "Sin batería interna".to_string();
        battery_explanation = "No se detectó batería interna (equipo de escritorio o batería desconectada). No requiere límite de carga.".to_string();
        battery_detail = "Sin desgaste químico aplicable".to_string();
    } else {
        let is_discharging = bat
            .status
            .as_deref()
            .is_some_and(|s| s.eq_ignore_ascii_case("discharging"));
        let high_drain = is_discharging && bat.power_w.is_some_and(|w| w >= 28.0);
        let low_health = bat.health_pct.is_some_and(|h| h < 75);
        let moderate_wear = bat.health_pct.is_some_and(|h| (75..85).contains(&h));
        let missing_limiter = bat.limiter_supported && !bat.limiter_enabled;

        if low_health {
            battery_score -= 38;
        } else if moderate_wear {
            battery_score -= 14;
        }
        if missing_limiter {
            battery_score -= 16;
        }
        if high_drain {
            battery_score -= 12;
        }

        battery_severity = if low_health {
            FindingSeverity::Critical
        } else if missing_limiter || moderate_wear || high_drain {
            FindingSeverity::Improvable
        } else {
            FindingSeverity::Optimal
        };

        let status_es = format_battery_status_es(bat.status.as_deref());
        let power_part = bat
            .power_w
            .filter(|w| *w >= 0.5)
            .map(|w| format!(" · {:.1} W", w))
            .unwrap_or_default();
        let health_part = bat
            .health_pct
            .map(|h| format!("Salud {h}%"))
            .unwrap_or_else(|| "Salud N/D".to_string());

        battery_badge = format!("{}% · {}{}", bat.capacity_pct, health_part, power_part);

        let wear_desc = match (bat.health_pct, bat.wear_pct, bat.cycles) {
            (Some(h), Some(w), Some(c)) => {
                format!("Capacidad real al {h}% ({w}% de desgaste tras {c} ciclos). ")
            }
            (Some(h), Some(w), None) => {
                format!("Capacidad real al {h}% ({w}% de desgaste respecto a fábrica). ")
            }
            _ => String::new(),
        };

        if low_health {
            battery_title = "Desgaste notable de batería";
            battery_explanation = format!(
                "{wear_desc}Conviene mantener activo el límite al 80% al usar el equipo enchufado y evitar descargas profundas frecuentes."
            );
            if missing_limiter {
                battery_action = Some((DiagnosticActionId::EnableBattery80, "Activar límite 80%"));
            }
        } else if missing_limiter {
            battery_title = "Limitador de carga al 80% desactivado";
            battery_explanation = format!(
                "{wear_desc}Estado actual: {status_es}. Activar el límite al 80% reduce drásticamente el envejecimiento químico cuando trabajas conectado a la corriente."
            );
            battery_action = Some((DiagnosticActionId::EnableBattery80, "Activar límite 80%"));
        } else if high_drain {
            battery_title = "Consumo elevado en batería";
            battery_explanation = format!(
                "{wear_desc}Descarga actual de {:.1} W. Revisa si el perfil Turbo o la GPU dedicada están activos mientras trabajas desenchufado.",
                bat.power_w.unwrap_or(0.0)
            );
            if snap.gpu.has_dedicated && !snap.gpu.dgpu_suspended {
                battery_action = Some((DiagnosticActionId::OpenGpuView, "Ver procesos en GPU →"));
            }
        } else {
            battery_title = if bat.limiter_enabled {
                "Batería sana y protegida al 80%"
            } else {
                "Batería en buen estado"
            };
            battery_explanation = format!(
                "{wear_desc}Estado actual: {status_es}{power_part}. {}",
                if bat.limiter_enabled {
                    "El limitador al 80% mantiene las celdas en su zona de menor estrés."
                } else {
                    "Sin anomalías de consumo ni degradación prematura."
                }
            );
        }

        battery_detail = format!(
            "{} · {}",
            status_es,
            if bat.limiter_enabled {
                "Límite 80% activo"
            } else if bat.limiter_supported {
                "Límite 80% desactivado"
            } else {
                "Sin límite hardware"
            }
        );
    }
    let battery_score = battery_score.clamp(20, 100) as u8;

    findings.push(DiagnosticFinding {
        id: "battery".to_string(),
        area: "Batería".to_string(),
        title: battery_title.to_string(),
        severity: battery_severity,
        metric_badge: battery_badge,
        explanation: battery_explanation,
        detail_note: battery_detail,
        action_id: battery_action.map(|a| a.0),
        action_label: battery_action.map(|a| a.1.to_string()),
    });

    // -------------------------------------------------------------------------
    // 4. MEMORIA, SWAP/ZRAM Y DISCO
    // -------------------------------------------------------------------------
    let ram_pct = snap.meminfo.ram_used_pct();
    let swap_pct = snap.meminfo.swap_used_pct();
    let psi_some10 = snap.psi.as_ref().map(|p| p.some_avg10).unwrap_or(0.0);
    let psi_full10 = snap.psi.as_ref().map(|p| p.full_avg10).unwrap_or(0.0);

    let worst_disk = snap.disks.iter().max_by_key(|d| d.used_pct);
    let worst_disk_pct = worst_disk.map(|d| d.used_pct).unwrap_or(0);

    let mut mem_disk_score: i32 = 100;
    if ram_pct >= 90 || psi_full10 >= 5.0 {
        mem_disk_score -= 36;
    } else if ram_pct >= 78 || psi_some10 >= 10.0 {
        mem_disk_score -= 16;
    }
    if snap.meminfo.swap_total_kb > 0 && swap_pct >= 75 {
        mem_disk_score -= 10;
    }
    if worst_disk_pct >= 93 {
        mem_disk_score -= 34;
    } else if worst_disk_pct > 85 {
        mem_disk_score -= 18;
    }
    let mem_disk_score = mem_disk_score.clamp(15, 100) as u8;

    // Finding 4A: RAM & Swap/ZRAM
    let ram_severity = if ram_pct >= 90 || psi_full10 >= 5.0 {
        FindingSeverity::Critical
    } else if ram_pct >= 78 || psi_some10 >= 10.0 || (snap.meminfo.swap_total_kb > 0 && swap_pct >= 75) {
        FindingSeverity::Improvable
    } else {
        FindingSeverity::Optimal
    };

    let swap_label = if snap.has_zram { "ZRAM" } else { "Swap" };
    let top_ram_text = snap
        .top_ram_process
        .as_ref()
        .map(|(_, name, mb)| {
            if *mb >= 1024.0 {
                format!("Mayor consumo: {name} ({:.1} GB).", mb / 1024.0)
            } else {
                format!("Mayor consumo: {name} ({:.0} MB).", mb)
            }
        })
        .unwrap_or_default();

    let ram_badge = if snap.meminfo.swap_total_kb > 0 {
        format!(
            "RAM {:.1}/{:.0} GB ({ram_pct}%) · {swap_label} {:.1} GB",
            snap.meminfo.ram_used_gb(),
            snap.meminfo.ram_total_gb(),
            snap.meminfo.swap_used_gb()
        )
    } else {
        format!(
            "RAM {:.1}/{:.0} GB ({ram_pct}%)",
            snap.meminfo.ram_used_gb(),
            snap.meminfo.ram_total_gb()
        )
    };

    let (ram_title, ram_explanation) = match ram_severity {
        FindingSeverity::Critical => (
            "Memoria RAM bajo presión alta",
            format!(
                "Quedan solo {:.1} GB libres ({ram_pct}% en uso){}. {top_ram_text} Cerrar pestañas o apps pesadas evitará tirones y paginación excesiva.",
                snap.meminfo.ram_available_gb(),
                if psi_some10 >= 5.0 {
                    format!(" con presión PSI {:.1}%", psi_some10)
                } else {
                    String::new()
                }
            ),
        ),
        FindingSeverity::Improvable => (
            "Uso de memoria moderadamente alto",
            format!(
                "RAM al {ram_pct}% ({:.1} GB disponibles) y {swap_label} al {swap_pct}%. {top_ram_text} Aún tienes margen, pero conviene vigilarlo antes de abrir cargas pesadas.",
                snap.meminfo.ram_available_gb()
            ),
        ),
        FindingSeverity::Optimal => (
            "Memoria y Swap con margen holgado",
            format!(
                "{:.1} GB de RAM disponibles ({ram_pct}% ocupado) sin presión de memoria. {top_ram_text}",
                snap.meminfo.ram_available_gb()
            ),
        ),
    };

    let ram_detail = match &snap.psi {
        Some(p) if p.some_avg10 >= 5.0 => format!(
            "{:.1} GB libres · Presión alta",
            snap.meminfo.ram_available_gb()
        ),
        Some(_) => format!(
            "{:.1} GB libres · Uso normal",
            snap.meminfo.ram_available_gb()
        ),
        None => format!("{:.1} GB libres · Uso normal", snap.meminfo.ram_available_gb()),
    };

    findings.push(DiagnosticFinding {
        id: "memory".to_string(),
        area: "Memoria y Disco".to_string(),
        title: ram_title.to_string(),
        severity: ram_severity,
        metric_badge: ram_badge,
        explanation: ram_explanation.trim().to_string(),
        detail_note: ram_detail,
        action_id: None,
        action_label: None,
    });

    // Finding 4B: Disk space (/ and /home)
    if let Some(disk) = worst_disk {
        let disk_severity = if disk.used_pct >= 93 {
            FindingSeverity::Critical
        } else if disk.used_pct > 85 {
            FindingSeverity::Improvable
        } else {
            FindingSeverity::Optimal
        };

        let is_btrfs = disk.fs_type.eq_ignore_ascii_case("btrfs");
        let mounts_badge = snap
            .disks
            .iter()
            .map(|d| format!("{} {}% ({:.0} GB libres)", d.mount_point, d.used_pct, d.available_gb))
            .collect::<Vec<_>>()
            .join(" · ");

        let (disk_title, disk_explanation) = match disk_severity {
            FindingSeverity::Critical => (
                "Espacio en disco casi agotado",
                format!(
                    "La partición {} está al {}% (solo {:.1} GB libres{}). Libera espacio o snapshots antiguos cuanto antes para evitar bloqueos de escritura o actualizaciones fallidas.",
                    disk.mount_point,
                    disk.used_pct,
                    disk.available_gb,
                    if is_btrfs { ", sistema Btrfs" } else { "" }
                ),
            ),
            FindingSeverity::Improvable => (
                "Uso de disco por encima del 85%",
                format!(
                    "La partición {} supera el 85% ({}%, {:.1} GB libres). En Linux{} conviene mantener al menos un 15% libre para buen rendimiento de metadatos y caché.",
                    disk.mount_point,
                    disk.used_pct,
                    disk.available_gb,
                    if is_btrfs { " y especialmente en Btrfs" } else { " (y especialmente en Btrfs)" }
                ),
            ),
            FindingSeverity::Optimal => (
                "Almacenamiento con espacio saludable",
                format!(
                    "La partición {} ocupa un {}% con {:.1} GB disponibles de {:.0} GB. Espacio suficiente para sistema, caché y actualizaciones.",
                    disk.mount_point,
                    disk.used_pct,
                    disk.available_gb,
                    disk.total_gb
                ),
            ),
        };

        let disk_detail = if disk.fs_type.is_empty() {
            format!("{:.1} GB libres en {}", disk.available_gb, disk.mount_point)
        } else {
            format!(
                "{} · {:.1} GB libres en {}",
                disk.fs_type.to_uppercase(),
                disk.available_gb,
                disk.mount_point
            )
        };

        findings.push(DiagnosticFinding {
            id: "disk".to_string(),
            area: "Memoria y Disco".to_string(),
            title: disk_title.to_string(),
            severity: disk_severity,
            metric_badge: mounts_badge,
            explanation: disk_explanation,
            detail_note: disk_detail,
            action_id: None,
            action_label: None,
        });
    }

    // -------------------------------------------------------------------------
    // 5. GPU HÍBRIDA Y CULPABLE EXACTO
    // -------------------------------------------------------------------------
    let gpu = &snap.gpu;
    let is_hybrid = gpu.has_dedicated && gpu.has_integrated;
    let mut gpu_score: i32 = 100;
    let gpu_severity: FindingSeverity;
    let gpu_title: String;
    let gpu_badge: String;
    let gpu_explanation: String;
    let gpu_detail: String;
    let mut gpu_action: Option<(DiagnosticActionId, &str)> = None;
    let gpu_area_status: String;

    if !gpu.has_dedicated {
        gpu_severity = FindingSeverity::Optimal;
        gpu_title = "Gráficos integrados eficientes".to_string();
        gpu_badge = "Solo GPU integrada".to_string();
        gpu_explanation = "El equipo trabaja únicamente con gráficos integrados, sin consumo ni calor adicional de una GPU dedicada.".to_string();
        gpu_detail = "Arquitectura unificada".to_string();
        gpu_area_status = "Integrada".to_string();
    } else if gpu.dgpu_suspended {
        gpu_severity = FindingSeverity::Optimal;
        gpu_title = "Gráfica dedicada en reposo".to_string();
        gpu_badge = "En reposo · 0.0 W".to_string();
        gpu_explanation = "La gráfica dedicada está apagada mientras el escritorio usa la integrada. Comportamiento ideal para ahorrar batería, reducir ruido y mantener temperaturas bajas.".to_string();
        gpu_detail = "Ahorro energético óptimo".to_string();
        gpu_area_status = "En reposo · 0 W".to_string();
    } else if gpu.usage_pct < 5.0 {
        let low_idle_load = gpu.usage_pct <= 2.0;
        let total_vram_mb: u32 = gpu.active_apps.iter().map(|a| a.vram_mb).sum();
        let essential_only_minimal = low_idle_load
            && total_vram_mb <= 64
            && !gpu.active_apps.is_empty()
            && gpu
                .active_apps
                .iter()
                .all(|app| is_essential_compositor_or_self_process(&app.name));

        // Filtrar procesos esenciales del compositor y de Klementine con huella mínima (<= 64 MiB y <= 2% uso)
        let significant_apps: Vec<&GpuAppProcess> = gpu
            .active_apps
            .iter()
            .filter(|app| {
                !(low_idle_load
                    && app.vram_mb <= 64
                    && is_essential_compositor_or_self_process(&app.name))
            })
            .collect();

        if essential_only_minimal {
            // dGPU libre de carga real: solo huella mínima del compositor o de la interfaz
            gpu_severity = FindingSeverity::Optimal;
            gpu_title = "GPU dedicada libre de carga".to_string();
            gpu_badge = format!(
                "Espera limpia · {}% uso · {:.1} W",
                gpu.usage_pct.round() as u32,
                gpu.power_w
            );
            gpu_area_status = "Espera limpia".to_string();
            gpu_explanation = format!(
                "La GPU dedicada está al {}% de uso sin aplicaciones 3D activas (solo {} de VRAM reservados por el entorno gráfico). No requiere ninguna acción.",
                gpu.usage_pct.round() as u32,
                format_vram_mb(total_vram_mb)
            );
            gpu_detail = format!(
                "Espera limpia del compositor · {}",
                format_vram_mb(total_vram_mb)
            );
        } else {
            // Despierta en espera (con o sin culpable real identificado)
            gpu_score -= if is_hybrid { 28 } else { 10 };
            if gpu.power_w >= 12.0 {
                gpu_score -= 10;
            }
            gpu_severity = if is_hybrid {
                FindingSeverity::Improvable
            } else {
                FindingSeverity::Optimal
            };

            let top_culprit = significant_apps.first().copied();
            gpu_badge = format!(
                "Despierta · {}% uso · {:.1} W",
                gpu.usage_pct.round() as u32,
                gpu.power_w
            );
            gpu_area_status = if let Some(culprit) = top_culprit {
                format!("Activa · {}", culprit.name)
            } else {
                format!("En espera · {:.0} W", gpu.power_w)
            };

            if let Some(culprit) = top_culprit {
                let extra_count = significant_apps.len().saturating_sub(1);
                let extra_text = if extra_count > 0 {
                    format!(
                        " (+{} {} más)",
                        extra_count,
                        if extra_count == 1 { "proceso" } else { "procesos" }
                    )
                } else {
                    String::new()
                };
                let is_essential = is_essential_compositor_or_self_process(&culprit.name);
                gpu_title = format!("GPU despierta en espera por {}", culprit.name);
                gpu_explanation = if is_essential {
                    format!(
                        "La GPU dedicada está activa casi sin carga ({}% uso, {:.1} W), con {} usando {} de VRAM{extra_text}. Comprueba si un monitor externo o la aceleración gráfica del escritorio impide entrar en reposo D3cold.",
                        gpu.usage_pct.round() as u32,
                        gpu.power_w,
                        culprit.name,
                        format_vram_mb(culprit.vram_mb)
                    )
                } else {
                    format!(
                        "La GPU dedicada está activa casi sin carga ({}% uso, {:.1} W), retenida principalmente por {} ({} VRAM){extra_text}. Cerrar esa app o moverla a la integrada permitirá volver a reposo D3cold.",
                        gpu.usage_pct.round() as u32,
                        gpu.power_w,
                        culprit.name,
                        format_vram_mb(culprit.vram_mb)
                    )
                };
                gpu_detail = format!(
                    "{}: {} · {}",
                    if is_essential {
                        "Proceso gráfico activo"
                    } else {
                        "Culpable principal"
                    },
                    culprit.name,
                    format_vram_mb(culprit.vram_mb)
                );
            } else {
                gpu_title = "GPU dedicada despierta en espera".to_string();
                gpu_explanation = format!(
                    "La GPU dedicada consume {:.1} W con menos del 5% de uso y sin procesos 3D listados. Un monitor externo conectado al HDMI/USB-C dedicado o un servicio en segundo plano puede estar impidiendo el reposo D3cold.",
                    gpu.power_w
                );
                gpu_detail = format!("Temperatura GPU {}°C", gpu.temp_c.round() as i32);
            }
            gpu_action = Some((DiagnosticActionId::OpenGpuView, "Ver procesos en GPU →"));
        }
    } else {
        // Bajo carga 3D activa
        if gpu.temp_c >= 86.0 {
            gpu_score -= 30;
            gpu_severity = FindingSeverity::Critical;
        } else if gpu.temp_c >= 80.0 {
            gpu_score -= 12;
            gpu_severity = FindingSeverity::Improvable;
        } else {
            gpu_severity = FindingSeverity::Optimal;
        }

        let lead_app = gpu.active_apps.first();
        gpu_title = "GPU dedicada bajo carga 3D activa".to_string();
        gpu_badge = format!(
            "{}% uso · {}°C · {:.1} W",
            gpu.usage_pct.round() as u32,
            gpu.temp_c.round() as i32,
            gpu.power_w
        );
        gpu_area_status = format!("Carga {}% · {}°C", gpu.usage_pct.round() as u32, gpu.temp_c.round() as i32);
        gpu_explanation = if let Some(app) = lead_app {
            format!(
                "La gráfica trabaja activamente con {} ({} VRAM) a {}°C y {:.1} W. {}",
                app.name,
                format_vram_mb(app.vram_mb),
                gpu.temp_c.round() as i32,
                gpu.power_w,
                if gpu.temp_c >= 82.0 {
                    "Temperatura alta bajo carga: conviene asegurar buen flujo de aire."
                } else {
                    "Rendimiento y temperatura dentro de márgenes normales."
                }
            )
        } else {
            format!(
                "La gráfica dedicada trabaja al {}% ({}°C, {:.1} W) en tareas 3D o cómputo bajo demanda.",
                gpu.usage_pct.round() as u32,
                gpu.temp_c.round() as i32,
                gpu.power_w
            )
        };
        gpu_detail = gpu
            .dedicated_name
            .clone()
            .unwrap_or_else(|| "GPU dedicada activa".to_string());
        if gpu_severity != FindingSeverity::Optimal {
            gpu_action = Some((DiagnosticActionId::OpenGpuView, "Inspeccionar GPU →"));
        }
    }
    let gpu_score = gpu_score.clamp(20, 100) as u8;

    findings.push(DiagnosticFinding {
        id: "gpu".to_string(),
        area: "GPU".to_string(),
        title: gpu_title,
        severity: gpu_severity,
        metric_badge: gpu_badge,
        explanation: gpu_explanation,
        detail_note: gpu_detail,
        action_id: gpu_action.map(|a| a.0),
        action_label: gpu_action.map(|a| a.1.to_string()),
    });

    // -------------------------------------------------------------------------
    // PUNTUACIÓN GLOBAL Y SUB-PUNTUACIONES
    // -------------------------------------------------------------------------
    let area_scores = vec![
        AreaScore {
            id: "thermal".to_string(),
            label: "Térmica".to_string(),
            score: thermal_score,
            status: format!("{}°C · {}", cpu_temp_round, trend.es_label()),
        },
        AreaScore {
            id: "ventilation".to_string(),
            label: "Ventilación".to_string(),
            score: vent_score,
            status: if has_fan_readings {
                format!("{max_fan_rpm} RPM · {fan_mode_str}")
            } else {
                fan_mode_str
            },
        },
        AreaScore {
            id: "battery".to_string(),
            label: "Batería".to_string(),
            score: battery_score,
            status: if !bat.present {
                "Red AC".to_string()
            } else if let Some(h) = bat.health_pct {
                format!("Salud {h}% · {}%", bat.capacity_pct)
            } else {
                format!("{}%", bat.capacity_pct)
            },
        },
        AreaScore {
            id: "memory_disk".to_string(),
            label: "Memoria y Disco".to_string(),
            score: mem_disk_score,
            status: format!("RAM {ram_pct}% · Disco {worst_disk_pct}%"),
        },
        AreaScore {
            id: "gpu".to_string(),
            label: "GPU".to_string(),
            score: gpu_score,
            status: gpu_area_status,
        },
    ];

    // Weighted average: Thermal 25%, Ventilation 20%, Battery 15%, Memory & Disk 20%, GPU 20%
    let weighted = (thermal_score as f32 * 0.25)
        + (vent_score as f32 * 0.20)
        + (battery_score as f32 * 0.15)
        + (mem_disk_score as f32 * 0.20)
        + (gpu_score as f32 * 0.20);
    let mut overall_score = weighted.round().clamp(0.0, 100.0) as u8;

    // Sort findings by priority: Critical -> Improvable -> Optimal
    findings.sort_by_key(|f| f.severity.sort_rank());

    let critical_count = findings
        .iter()
        .filter(|f| f.severity == FindingSeverity::Critical)
        .count();
    let improvable_count = findings
        .iter()
        .filter(|f| f.severity == FindingSeverity::Improvable)
        .count();

    if critical_count >= 2 {
        overall_score = overall_score.min(52);
    } else if critical_count == 1 {
        overall_score = overall_score.min(68);
    }

    let overall_label = score_to_overall_label(overall_score).to_string();

    // Deterministic concise executive summary (sin repetir los detalles de cada tarjeta inferior)
    let executive_summary = if critical_count > 0 {
        format!(
            "{critical_count} {} prioritaria{} detectada{}. Aplica los ajustes recomendados abajo.",
            if critical_count == 1 { "alerta" } else { "alertas" },
            if critical_count == 1 { "" } else { "s" },
            if critical_count == 1 { "" } else { "s" }
        )
    } else if improvable_count > 0 {
        format!(
            "Equipo estable con {improvable_count} {} de optimización disponible{} abajo.",
            if improvable_count == 1 { "ajuste" } else { "ajustes" },
            if improvable_count == 1 { "" } else { "s" }
        )
    } else {
        format!(
            "Tu {} está en estado óptimo en las 5 áreas analizadas.",
            snap.model_name
        )
    };

    // Clean exportable report text for "Copiar informe"
    let mut export_lines = vec![
        format!("Klementine — Diagnóstico profundo ({})", snap.model_name),
        format!(
            "Sistema: {} · Kernel {}",
            snap.distro_name, snap.kernel_version
        ),
        format!(
            "Puntuación global: {overall_score}/100 ({overall_label}) · {} muestras ({:.1}s)",
            snap.sample_count,
            snap.duration_ms as f32 / 1000.0
        ),
        format!("Resumen: {executive_summary}"),
        String::new(),
        "Sub-puntuaciones por área:".to_string(),
    ];
    for area in &area_scores {
        export_lines.push(format!(
            "- {}: {}/100 ({})",
            area.label, area.score, area.status
        ));
    }
    export_lines.push(String::new());
    export_lines.push("Hallazgos detallados:".to_string());
    for f in &findings {
        export_lines.push(format!(
            "- [{}] {} ({}): {} — {}",
            f.severity.es_label(),
            f.title,
            f.metric_badge,
            f.explanation,
            f.detail_note
        ));
    }

    let timestamp_epoch_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    DeepDiagnosticReport {
        overall_score,
        overall_label,
        executive_summary,
        area_scores,
        findings,
        export_text: export_lines.join("\n"),
        sample_count: snap.sample_count,
        duration_ms: snap.duration_ms,
        timestamp_epoch_secs,
    }
}

fn collect_deep_snapshot(
    app: &tauri::AppHandle,
    profile: &SystemProfile,
) -> DiagnosticRawSnapshot {
    let started = Instant::now();
    let emit_phase = |phase: u8, label: &str, progress: u8| {
        let _ = app.emit(
            "diagnostic-progress",
            DiagnosticProgressEvent {
                phase,
                total_phases: 3,
                label: label.to_string(),
                progress,
            },
        );
    };

    // Phase 1: Térmica y CPU (sample 1 + critical temp + throttle baseline)
    emit_phase(0, "Midiendo térmica y CPU…", 16);
    let hardware_initial = read_hardware_state();
    let prefer_acer_linuwu = hardware_initial.nitro_sense_available
        || profile.hardware_backend == HardwareBackend::LinuwuSense;
    let cpu_critical_c = read_cpu_critical_temp_c();
    let (throttle_start, throttle_available) = read_thermal_throttle_counter();

    let mut cpu_temps_c = Vec::with_capacity(3);
    let mut fan_samples: Vec<Vec<u32>> = Vec::with_capacity(3);

    cpu_temps_c.push(read_cpu_temperature_c());
    fan_samples.push(read_fans_rpm(prefer_acer_linuwu));

    emit_phase(0, "Midiendo térmica y CPU…", 34);
    thread::sleep(Duration::from_millis(1150));

    // Phase 2: Ventilación y batería (sample 2 + battery sysfs)
    emit_phase(1, "Evaluando ventilación y batería…", 52);
    cpu_temps_c.push(read_cpu_temperature_c());
    fan_samples.push(read_fans_rpm(prefer_acer_linuwu));

    let hardware_mid = read_hardware_state();
    let battery = read_battery_audit_from_dir(
        Path::new("/sys/class/power_supply"),
        profile.capabilities.battery_limiter || hardware_mid.nitro_sense_available,
        hardware_mid.battery_limiter,
    );

    emit_phase(1, "Evaluando ventilación y batería…", 68);
    thread::sleep(Duration::from_millis(1150));

    // Phase 3: Memoria, disco y GPU (sample 3 + meminfo + PSI + disks + GPU)
    emit_phase(2, "Analizando memoria, disco y GPU…", 82);
    cpu_temps_c.push(read_cpu_temperature_c());
    fan_samples.push(read_fans_rpm(prefer_acer_linuwu));
    let (throttle_end, throttle_avail_end) = read_thermal_throttle_counter();

    let hardware_final: HardwareState = read_hardware_state();
    let meminfo = fs::read_to_string("/proc/meminfo")
        .map(|s| parse_proc_meminfo(&s))
        .unwrap_or(MemInfoSnapshot {
            total_kb: 0,
            available_kb: 0,
            swap_total_kb: 0,
            swap_free_kb: 0,
        });
    let has_zram = detect_zram_swap();
    let psi = fs::read_to_string("/proc/pressure/memory")
        .ok()
        .and_then(|s| parse_memory_psi(&s));
    let top_ram_process = read_top_ram_process();
    let disks = read_root_and_home_disks();

    let dedicated_gpu_def = profile.gpus.iter().find(|g| g.kind == "dedicated");
    let integrated_gpu_def = profile.gpus.iter().find(|g| g.kind == "integrated");
    let dedicated_tel = dedicated_gpu_def.map(read_dedicated_gpu_telemetry);

    let gpu = match dedicated_tel {
        Some(d) => GpuAuditData {
            has_dedicated: true,
            has_integrated: integrated_gpu_def.is_some(),
            dedicated_name: Some(d.name),
            dgpu_suspended: d.power_state == "suspended",
            usage_pct: d.usage_pct,
            temp_c: d.temp_c,
            power_w: d.power_w,
            active_apps: d.active_apps,
        },
        None => GpuAuditData {
            has_dedicated: false,
            has_integrated: integrated_gpu_def.is_some(),
            dedicated_name: None,
            dgpu_suspended: false,
            usage_pct: 0.0,
            temp_c: 0.0,
            power_w: 0.0,
            active_apps: Vec::new(),
        },
    };

    // Average fan RPM across the 3 samples
    let max_fan_count = fan_samples.iter().map(Vec::len).max().unwrap_or(0);
    let mut fans_rpm_avg = Vec::with_capacity(max_fan_count);
    for idx in 0..max_fan_count {
        let mut sum = 0_u64;
        let mut count = 0_u64;
        for sample in &fan_samples {
            if let Some(&rpm) = sample.get(idx) {
                sum += rpm as u64;
                count += 1;
            }
        }
        if count > 0 {
            fans_rpm_avg.push((sum / count) as u32);
        }
    }

    emit_phase(2, "Analizando memoria, disco y GPU…", 96);

    DiagnosticRawSnapshot {
        model_name: profile.model_name.clone(),
        distro_name: profile.distro_name.clone(),
        kernel_version: profile.kernel_version.clone(),
        cpu_temps_c,
        cpu_critical_c,
        throttle_count_start: throttle_start,
        throttle_count_end: throttle_end,
        throttle_counters_available: throttle_available || throttle_avail_end,
        cpu_limit_mode: hardware_final.cpu_limit_mode,
        cpu_max_perf_pct: hardware_final.cpu_max_perf_pct,
        cpu_epp_supported: profile.capabilities.cpu_epp,
        fans_rpm_avg,
        fan_mode: hardware_final.fan_mode,
        fan_speed_pct: hardware_final.fan_speed_pct,
        max_fan: hardware_final.max_fan,
        fan_control_supported: profile.capabilities.fan_control || hardware_final.nitro_sense_available,
        battery,
        meminfo,
        has_zram,
        psi,
        top_ram_process,
        disks,
        gpu,
        sample_count: 3,
        duration_ms: started.elapsed().as_millis() as u64,
    }
}

#[tauri::command]
pub async fn run_deep_diagnostic(
    app: tauri::AppHandle,
    state: tauri::State<'_, MetricsState>,
) -> Result<DeepDiagnosticReport, String> {
    let cached_profile = state.profile.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = collect_deep_snapshot(&app, &cached_profile);
        let report = evaluate_diagnostic_snapshot(&snapshot);
        let _ = app.emit(
            "diagnostic-progress",
            DiagnosticProgressEvent {
                phase: 2,
                total_phases: 3,
                label: "Diagnóstico completado".to_string(),
                progress: 100,
            },
        );
        report
    })
    .await
    .map_err(|e| format!("Error ejecutando el diagnóstico profundo: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn baseline_optimal_snapshot() -> DiagnosticRawSnapshot {
        DiagnosticRawSnapshot {
            model_name: "Equipo Linux".to_string(),
            distro_name: "Linux".to_string(),
            kernel_version: "6.12.0".to_string(),
            cpu_temps_c: vec![47.0, 48.0, 47.5],
            cpu_critical_c: 100.0,
            throttle_count_start: 0,
            throttle_count_end: 0,
            throttle_counters_available: true,
            cpu_limit_mode: CpuLimitMode::Gaming,
            cpu_max_perf_pct: 90,
            cpu_epp_supported: true,
            fans_rpm_avg: vec![1900, 1850],
            fan_mode: FanModeId::Auto,
            fan_speed_pct: [0, 0],
            max_fan: false,
            fan_control_supported: true,
            battery: BatteryAuditData {
                present: true,
                capacity_pct: 80,
                health_pct: Some(96),
                wear_pct: Some(4),
                cycles: Some(42),
                status: Some("Not charging".to_string()),
                power_w: Some(0.0),
                limiter_supported: true,
                limiter_enabled: true,
            },
            meminfo: MemInfoSnapshot {
                total_kb: 16 * 1_048_576,
                available_kb: 10 * 1_048_576,
                swap_total_kb: 8 * 1_048_576,
                swap_free_kb: 8 * 1_048_576,
            },
            has_zram: true,
            psi: Some(MemoryPsiSnapshot {
                some_avg10: 0.0,
                some_avg60: 0.0,
                full_avg10: 0.0,
            }),
            top_ram_process: Some((1234, "firefox".to_string(), 1450.0)),
            disks: vec![DiskMountUsage {
                mount_point: "/".to_string(),
                fs_type: "btrfs".to_string(),
                total_gb: 500.0,
                available_gb: 240.0,
                used_pct: 52,
            }],
            gpu: GpuAuditData {
                has_dedicated: true,
                has_integrated: true,
                dedicated_name: Some("GPU Dedicada Genérica".to_string()),
                dgpu_suspended: true,
                usage_pct: 0.0,
                temp_c: 0.0,
                power_w: 0.0,
                active_apps: Vec::new(),
            },
            sample_count: 3,
            duration_ms: 2520,
        }
    }

    #[test]
    fn parses_proc_meminfo_and_memory_psi() {
        let meminfo_raw = "\
MemTotal:       16384000 kB
MemFree:         2000000 kB
MemAvailable:    8192000 kB
Buffers:          500000 kB
Cached:          4000000 kB
SwapTotal:       8192000 kB
SwapFree:        6144000 kB
";
        let mem = parse_proc_meminfo(meminfo_raw);
        assert_eq!(mem.total_kb, 16_384_000);
        assert_eq!(mem.available_kb, 8_192_000);
        assert_eq!(mem.ram_used_pct(), 50);
        assert_eq!(mem.swap_used_pct(), 25);

        let psi_raw = "\
some avg10=12.45 avg60=6.10 avg300=2.00 total=123456
full avg10=1.20 avg60=0.40 avg300=0.10 total=4567
";
        let psi = parse_memory_psi(psi_raw).expect("should parse memory PSI");
        assert!((psi.some_avg10 - 12.45).abs() < 0.01);
        assert!((psi.some_avg60 - 6.10).abs() < 0.01);
        assert!((psi.full_avg10 - 1.20).abs() < 0.01);
    }

    #[test]
    fn reads_battery_sysfs_energy_and_charge_fallbacks() {
        let base = std::env::temp_dir().join(format!(
            "klementine_bat_diag_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let bat0 = base.join("BAT0");
        fs::create_dir_all(&bat0).expect("create BAT0");

        fs::write(bat0.join("capacity"), "79\n").unwrap();
        fs::write(bat0.join("energy_full"), "48000000\n").unwrap();
        fs::write(bat0.join("energy_full_design"), "57000000\n").unwrap();
        fs::write(bat0.join("cycle_count"), "85\n").unwrap();
        fs::write(bat0.join("status"), "Discharging\n").unwrap();
        fs::write(bat0.join("power_now"), "14500000\n").unwrap();

        let bat = read_battery_audit_from_dir(&base, true, false);
        assert!(bat.present);
        assert_eq!(bat.capacity_pct, 79);
        assert_eq!(bat.health_pct, Some(84));
        assert_eq!(bat.wear_pct, Some(16));
        assert_eq!(bat.cycles, Some(85));
        assert_eq!(bat.status.as_deref(), Some("Discharging"));
        assert_eq!(bat.power_w, Some(14.5));
        assert!(bat.limiter_supported);
        assert!(!bat.limiter_enabled);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn scores_optimal_system_at_100_with_all_areas() {
        let snap = baseline_optimal_snapshot();
        let report = evaluate_diagnostic_snapshot(&snap);

        assert_eq!(report.overall_score, 100);
        assert_eq!(report.overall_label, "Óptimo");
        assert_eq!(report.area_scores.len(), 5);
        assert!(report
            .findings
            .iter()
            .all(|f| f.severity == FindingSeverity::Optimal));
        assert!(report.export_text.contains("Puntuación global: 100/100 (Óptimo)"));
    }

    #[test]
    fn detects_thermal_fan_mismatch_and_gpu_awake_culprit() {
        let mut snap = baseline_optimal_snapshot();
        // Max fan on cool (< 55°C) system -> set_fans_auto
        snap.max_fan = true;
        snap.fan_mode = FanModeId::Turbo;
        snap.fan_speed_pct = [100, 100];
        snap.fans_rpm_avg = vec![5900, 5800];
        snap.cpu_temps_c = vec![44.0, 44.5, 44.0];

        // Hybrid dGPU awake at <5% usage with exact culprit
        snap.gpu.dgpu_suspended = false;
        snap.gpu.usage_pct = 2.0;
        snap.gpu.power_w = 14.5;
        snap.gpu.temp_c = 46.0;
        snap.gpu.active_apps = vec![GpuAppProcess {
            pid: 4242,
            name: "WebKitWebProcess".to_string(),
            vram_mb: 320,
            kind: "graphics".to_string(),
        }];

        // Battery limiter off -> enable_battery_80
        snap.battery.limiter_enabled = false;

        let report = evaluate_diagnostic_snapshot(&snap);
        assert!(report.overall_score < 90 && report.overall_score >= 70);

        let fan_finding = report
            .findings
            .iter()
            .find(|f| f.id == "ventilation")
            .expect("ventilation finding");
        assert_eq!(fan_finding.severity, FindingSeverity::Improvable);
        assert_eq!(fan_finding.action_id, Some(DiagnosticActionId::SetFansAuto));

        let gpu_finding = report
            .findings
            .iter()
            .find(|f| f.id == "gpu")
            .expect("gpu finding");
        assert_eq!(gpu_finding.severity, FindingSeverity::Improvable);
        assert!(gpu_finding.title.contains("WebKitWebProcess"));
        assert!(!gpu_finding.explanation.contains("Cerrar esa app"));
        assert_eq!(gpu_finding.action_id, Some(DiagnosticActionId::OpenGpuView));

        let bat_finding = report
            .findings
            .iter()
            .find(|f| f.id == "battery")
            .expect("battery finding");
        assert_eq!(bat_finding.action_id, Some(DiagnosticActionId::EnableBattery80));
    }

    #[test]
    fn ignores_compositor_and_klementine_minimal_vram_and_scores_100() {
        let mut snap = baseline_optimal_snapshot();
        snap.gpu.dgpu_suspended = false;
        snap.gpu.usage_pct = 0.0;
        snap.gpu.power_w = 5.2;
        snap.gpu.temp_c = 41.0;
        snap.gpu.active_apps = vec![
            GpuAppProcess {
                pid: 1001,
                name: "/usr/bin/kwin_wayland".to_string(),
                vram_mb: 24,
                kind: "graphics".to_string(),
            },
            GpuAppProcess {
                pid: 1002,
                name: "klementine".to_string(),
                vram_mb: 12,
                kind: "graphics".to_string(),
            },
            GpuAppProcess {
                pid: 1003,
                name: "WebKitGPUProcess".to_string(),
                vram_mb: 8,
                kind: "graphics".to_string(),
            },
        ];

        let report = evaluate_diagnostic_snapshot(&snap);
        assert_eq!(report.overall_score, 100);
        assert_eq!(report.overall_label, "Óptimo");

        let gpu_area = report
            .area_scores
            .iter()
            .find(|a| a.id == "gpu")
            .expect("gpu area score");
        assert_eq!(gpu_area.score, 100);

        let gpu_finding = report
            .findings
            .iter()
            .find(|f| f.id == "gpu")
            .expect("gpu finding");
        assert_eq!(gpu_finding.severity, FindingSeverity::Optimal);
        assert!(!gpu_finding.explanation.contains("Cerrar esa app"));
        assert!(gpu_finding.action_id.is_none());
    }

    #[test]
    fn filters_minimal_compositor_to_identify_real_gpu_culprit() {
        let mut snap = baseline_optimal_snapshot();
        snap.gpu.dgpu_suspended = false;
        snap.gpu.usage_pct = 1.0;
        snap.gpu.power_w = 10.5;
        snap.gpu.temp_c = 45.0;
        snap.gpu.active_apps = vec![
            GpuAppProcess {
                pid: 1001,
                name: "kwin_wayland".to_string(),
                vram_mb: 16,
                kind: "graphics".to_string(),
            },
            GpuAppProcess {
                pid: 2020,
                name: "discord".to_string(),
                vram_mb: 190,
                kind: "graphics".to_string(),
            },
        ];

        let report = evaluate_diagnostic_snapshot(&snap);
        let gpu_finding = report
            .findings
            .iter()
            .find(|f| f.id == "gpu")
            .expect("gpu finding");
        assert_eq!(gpu_finding.severity, FindingSeverity::Improvable);
        assert!(gpu_finding.title.contains("discord"));
        assert!(gpu_finding.explanation.contains("Cerrar esa app"));
    }

    #[test]
    fn detects_critical_throttling_low_airflow_and_sorts_priority() {
        let mut snap = baseline_optimal_snapshot();
        snap.cpu_temps_c = vec![86.0, 90.0, 94.0]; // rising trend
        snap.throttle_count_start = 2;
        snap.throttle_count_end = 5; // active throttling during audit
        snap.cpu_limit_mode = CpuLimitMode::Turbo;
        snap.cpu_max_perf_pct = 100;

        // High temp + low fan RPM -> critical ventilation finding
        snap.fan_mode = FanModeId::Manual;
        snap.fan_speed_pct = [35, 35];
        snap.fans_rpm_avg = vec![1600, 1500];

        // Disk > 85%
        snap.disks[0].used_pct = 89;
        snap.disks[0].available_gb = 55.0;

        let report = evaluate_diagnostic_snapshot(&snap);
        assert_eq!(classify_thermal_trend(&snap.cpu_temps_c), ThermalTrend::Rising);
        assert!(report.overall_score <= 52);
        assert_eq!(report.overall_label, "Requiere atención");

        // Findings must be sorted: Critical first, then Improvable, then Optimal
        let ranks: Vec<u8> = report
            .findings
            .iter()
            .map(|f| f.severity.sort_rank())
            .collect();
        let mut sorted = ranks.clone();
        sorted.sort();
        assert_eq!(ranks, sorted);
        assert_eq!(report.findings[0].severity, FindingSeverity::Critical);
    }
}
