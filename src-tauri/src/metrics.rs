use crate::hardware::{read_hardware_state, CpuLimitMode, HardwareState};
use crate::profile::{
    collect_system_profile, read_trimmed, DetectedGpu, HardwareBackend, SystemProfile,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use sysinfo::{Components, Disks, System};

pub struct RaplTracker {
    pub last_energy_uj: u64,
    pub max_energy_range_uj: u64,
    pub last_sample: Instant,
    pub last_watts: Option<f32>,
}

pub struct ProcessTracker {
    prev_total_ticks: u64,
    prev_proc_ticks: HashMap<u32, u64>,
    page_size: u64,
}

impl ProcessTracker {
    pub fn new() -> Self {
        let page_size = read_system_page_size();
        let prev_total_ticks = fs::read_to_string("/proc/stat")
            .ok()
            .and_then(|raw| parse_proc_stat_total_ticks(&raw))
            .unwrap_or(0);
        let initial_samples = scan_proc_samples();
        let prev_proc_ticks = initial_samples
            .into_iter()
            .map(|s| (s.pid, s.ticks))
            .collect();

        Self {
            prev_total_ticks,
            prev_proc_ticks,
            page_size,
        }
    }

    pub fn sample_top_processes(&mut self, limit: usize) -> Vec<TopProcess> {
        let cur_total_ticks = fs::read_to_string("/proc/stat")
            .ok()
            .and_then(|raw| parse_proc_stat_total_ticks(&raw))
            .unwrap_or(0);
        let delta_total = cur_total_ticks.saturating_sub(self.prev_total_ticks);

        let samples = scan_proc_samples();
        let mut next_proc_ticks = HashMap::with_capacity(samples.len());
        let mut candidates: Vec<(ProcStatSample, f32, f32)> = Vec::with_capacity(samples.len());

        for sample in samples {
            let prev_ticks = self.prev_proc_ticks.get(&sample.pid).copied();
            next_proc_ticks.insert(sample.pid, sample.ticks);

            let cpu_pct = if delta_total > 0 {
                if let Some(prev) = prev_ticks {
                    let delta_proc = sample.ticks.saturating_sub(prev);
                    ((delta_proc as f64 / delta_total as f64) * 100.0).clamp(0.0, 100.0) as f32
                } else {
                    0.0
                }
            } else {
                0.0
            };

            let mem_mb =
                ((sample.rss_pages.saturating_mul(self.page_size)) as f64 / 1_048_576.0) as f32;

            candidates.push((sample, cpu_pct, mem_mb));
        }

        self.prev_total_ticks = cur_total_ticks;
        self.prev_proc_ticks = next_proc_ticks;

        candidates.sort_by(|a, b| {
            b.1.total_cmp(&a.1)
                .then_with(|| b.2.total_cmp(&a.2))
                .then_with(|| a.0.pid.cmp(&b.0.pid))
        });

        candidates
            .into_iter()
            .take(limit)
            .map(|(sample, cpu_pct, mem_mb)| {
                let name = resolve_friendly_process_name(sample.pid, &sample.name);
                TopProcess {
                    pid: sample.pid,
                    name,
                    cpu_pct: (cpu_pct * 10.0).round() / 10.0,
                    mem_mb: (mem_mb * 10.0).round() / 10.0,
                }
            })
            .collect()
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct SessionTempPeaks {
    pub cpu_peak_temp_c: Option<f32>,
    pub gpu_peak_temp_c: Option<f32>,
}

impl SessionTempPeaks {
    pub fn record_cpu(&mut self, temp_c: f32) {
        if !temp_c.is_finite() || temp_c <= 0.0 || temp_c > 130.0 {
            return;
        }
        self.cpu_peak_temp_c = Some(match self.cpu_peak_temp_c {
            Some(prev) => prev.max(temp_c),
            None => temp_c,
        });
    }

    pub fn record_gpu(&mut self, temp_c: f32, dgpu_suspended: bool) {
        if dgpu_suspended || !temp_c.is_finite() || temp_c <= 0.0 || temp_c > 130.0 {
            return;
        }
        self.gpu_peak_temp_c = Some(match self.gpu_peak_temp_c {
            Some(prev) => prev.max(temp_c),
            None => temp_c,
        });
    }

    pub fn reset(&mut self) {
        self.cpu_peak_temp_c = None;
        self.gpu_peak_temp_c = None;
    }
}

pub fn shared_session_temp_peaks() -> &'static Mutex<SessionTempPeaks> {
    static PEAKS: OnceLock<Mutex<SessionTempPeaks>> = OnceLock::new();
    PEAKS.get_or_init(|| Mutex::new(SessionTempPeaks::default()))
}

pub fn record_session_temp_sample(
    cpu_temp_c: f32,
    gpu_temp_c: f32,
    dgpu_suspended: bool,
) -> (Option<f32>, Option<f32>) {
    let mut guard = shared_session_temp_peaks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.record_cpu(cpu_temp_c);
    guard.record_gpu(gpu_temp_c, dgpu_suspended);
    (guard.cpu_peak_temp_c, guard.gpu_peak_temp_c)
}

#[tauri::command]
pub async fn reset_session_temp_peaks() -> Result<(), String> {
    let mut guard = shared_session_temp_peaks()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.reset();
    Ok(())
}

pub struct MetricsState {
    pub system: Arc<Mutex<System>>,
    pub rapl: Arc<Mutex<Option<RaplTracker>>>,
    pub process_tracker: Arc<Mutex<ProcessTracker>>,
    pub core_types: Vec<Option<String>>,
    pub is_hybrid_cpu: bool,
    pub profile: SystemProfile,
}

fn init_rapl_tracker() -> Option<RaplTracker> {
    let raw_energy = read_trimmed("/sys/class/powercap/intel-rapl:0/energy_uj")?;
    let energy_uj = raw_energy.parse::<u64>().ok()?;
    let max_range = read_trimmed("/sys/class/powercap/intel-rapl:0/max_energy_range_uj")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(262_143_328_850);

    Some(RaplTracker {
        last_energy_uj: energy_uj,
        max_energy_range_uj: max_range,
        last_sample: Instant::now(),
        last_watts: None,
    })
}

impl MetricsState {
    pub fn new() -> Self {
        let mut system = System::new();
        system.refresh_cpu_usage();
        system.refresh_memory();
        let profile = collect_system_profile();
        let rapl = init_rapl_tracker();
        let logical_count = profile.cpu_logical_threads.max(system.cpus().len());
        let (core_types, is_hybrid_cpu) = detect_core_types(logical_count);
        let process_tracker = Arc::new(Mutex::new(ProcessTracker::new()));

        Self {
            system: Arc::new(Mutex::new(system)),
            rapl: Arc::new(Mutex::new(rapl)),
            process_tracker,
            core_types,
            is_hybrid_cpu,
            profile,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopProcess {
    pub pid: u32,
    pub name: String,
    pub cpu_pct: f32,
    pub mem_mb: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreTelemetry {
    pub index: usize,
    pub usage: f32,
    pub freq_ghz: f32,
    pub core_type: Option<String>, // "P" | "E" | null
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuTelemetry {
    pub model_name: String,
    pub physical_cores: usize,
    pub logical_threads: usize,
    pub is_hybrid: bool,
    pub global_usage: f32,
    pub temp_c: f32,
    pub current_freq_ghz: f32,
    pub max_freq_ghz: f32,
    pub package_power_w: Option<f32>,
    pub epp: String,
    pub governor: String,
    pub turbo_enabled: bool,
    pub max_perf_pct: u8,
    pub cpu_limit_mode: CpuLimitMode,
    pub cores: Vec<CoreTelemetry>,
    pub top_processes: Vec<TopProcess>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GpuAppProcess {
    pub pid: u32,
    pub name: String,
    pub vram_mb: u32,
    pub kind: String, // "graphics" | "compute" | "both"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DedicatedGpuTelemetry {
    pub name: String,
    pub vendor: String,
    pub pci_address: String,
    pub driver: String,
    pub power_state: String, // "active" | "suspended"
    pub usage_pct: f32,
    pub temp_c: f32,
    pub power_w: f32,
    pub power_limit_w: f32,
    pub power_max_limit_w: f32,
    pub vram_used_mb: u32,
    pub vram_total_mb: u32,
    pub core_clock_mhz: u32,
    pub mem_clock_mhz: u32,
    pub max_core_clock_mhz: u32,
    pub active_apps: Vec<GpuAppProcess>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegratedGpuTelemetry {
    pub name: String,
    pub vendor: String,
    pub pci_address: String,
    pub driver: String,
    pub power_state: String, // "active" | "suspended"
    pub current_freq_mhz: Option<u32>,
    pub max_freq_mhz: Option<u32>,
    pub temp_c: Option<f32>,
    pub usage_pct: Option<f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuTelemetry {
    pub dedicated: Option<DedicatedGpuTelemetry>,
    pub integrated: Option<IntegratedGpuTelemetry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMetrics {
    pub product_name: String,
    pub board_name: String,
    pub cpu_usage: f32,
    pub cpu_temp_c: f32,
    pub cpu_peak_temp_c: Option<f32>,
    pub cpu_freq_ghz: f32,
    pub gpu_usage: f32,
    pub gpu_temp_c: f32,
    pub gpu_peak_temp_c: Option<f32>,
    pub gpu_power_w: f32,
    pub total_power_w: f32,
    pub dgpu_suspended: bool,
    pub ram_used_gb: f32,
    pub ram_total_gb: f32,
    pub ram_available_gb: f32,
    pub ram_cached_gb: f32,
    pub ssd_usage_percent: u8,
    pub ssd_used_gb: f32,
    pub ssd_total_gb: f32,
    pub disk_free_gb: f32,
    pub disk_total_gb: f32,
    pub battery_percent: u8,
    pub has_battery: bool,
    pub battery_limit_supported: bool,
    pub battery_health_pct: Option<u8>,
    pub battery_cycles: Option<u32>,
    pub battery_status: Option<String>,
    pub battery_power_w: Option<f32>,
    pub uptime_secs: Option<u64>,
    pub fans_rpm: Vec<u32>,
    pub hardware: HardwareState,
    pub cpu_detail: CpuTelemetry,
    pub gpu_detail: GpuTelemetry,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProcStatSample {
    pid: u32,
    name: String,
    ppid: i32,
    ticks: u64,
    vsize: u64,
    rss_pages: u64,
}

pub(crate) fn read_system_page_size() -> u64 {
    if let Ok(bytes) = fs::read("/proc/self/auxv") {
        let word_size = std::mem::size_of::<usize>();
        let pair_size = word_size * 2;
        if pair_size > 0 {
            for chunk in bytes.chunks_exact(pair_size) {
                let key = usize::from_ne_bytes(chunk[..word_size].try_into().unwrap_or([0; std::mem::size_of::<usize>()]));
                let val = usize::from_ne_bytes(chunk[word_size..].try_into().unwrap_or([0; std::mem::size_of::<usize>()]));
                if key == 6 && val >= 4096 {
                    // AT_PAGESZ = 6
                    return val as u64;
                }
                if key == 0 {
                    break;
                }
            }
        }
    }
    4096
}

fn parse_proc_stat_total_ticks(raw: &str) -> Option<u64> {
    let first_line = raw.lines().find(|l| l.starts_with("cpu "))?;
    let mut sum = 0_u64;
    let mut parsed_any = false;
    // Sum the 8 standard Linux CPU time columns (user, nice, system, idle, iowait, irq, softirq, steal)
    for token in first_line.split_ascii_whitespace().skip(1).take(8) {
        if let Ok(v) = token.parse::<u64>() {
            sum = sum.saturating_add(v);
            parsed_any = true;
        }
    }
    parsed_any.then_some(sum)
}

fn parse_proc_stat(pid: u32, raw: &str) -> Option<ProcStatSample> {
    let open = raw.find('(')?;
    let close = raw.rfind(')')?;
    if close <= open {
        return None;
    }

    let name = raw[open + 1..close].trim().to_string();
    if name.is_empty() {
        return None;
    }

    let rest = raw.get(close + 1..)?.trim();
    let fields: Vec<&str> = rest.split_ascii_whitespace().collect();
    if fields.len() < 22 {
        return None;
    }

    // fields[0] = state (field 3), fields[1] = ppid (field 4),
    // fields[11] = utime (field 14), fields[12] = stime (field 15),
    // fields[20] = vsize (field 23), fields[21] = rss (field 24)
    let ppid = fields[1].parse::<i32>().ok()?;
    let utime = fields[11].parse::<u64>().ok()?;
    let stime = fields[12].parse::<u64>().ok()?;
    let vsize = fields[20].parse::<u64>().ok()?;
    let rss_raw = fields[21].parse::<i64>().ok()?;

    // Filter Linux kernel threads (kthreadd pid=2, children of kthreadd ppid=2, or vsize == 0)
    if pid == 2 || ppid == 2 || vsize == 0 {
        return None;
    }

    let rss_pages = rss_raw.max(0) as u64;

    Some(ProcStatSample {
        pid,
        name,
        ppid,
        ticks: utime.saturating_add(stime),
        vsize,
        rss_pages,
    })
}

fn scan_proc_samples() -> Vec<ProcStatSample> {
    let Ok(entries) = fs::read_dir("/proc") else {
        return Vec::new();
    };

    let mut samples = Vec::with_capacity(256);
    for entry in entries.flatten() {
        let fname = entry.file_name();
        let Some(fname_str) = fname.to_str() else {
            continue;
        };
        if !fname_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = fname_str.parse::<u32>() else {
            continue;
        };
        if pid == 2 {
            continue;
        }

        let stat_path = entry.path().join("stat");
        let Ok(raw) = fs::read_to_string(stat_path) else {
            continue;
        };
        if let Some(sample) = parse_proc_stat(pid, &raw) {
            samples.push(sample);
        }
    }

    samples
}

pub(crate) fn read_top_ram_process() -> Option<(u32, String, f32)> {
    let page_size = read_system_page_size();
    let samples = scan_proc_samples();
    let best = samples.into_iter().max_by_key(|s| s.rss_pages)?;
    if best.rss_pages == 0 {
        return None;
    }
    let mem_mb = ((best.rss_pages.saturating_mul(page_size)) as f64 / 1_048_576.0) as f32;
    let name = resolve_friendly_process_name(best.pid, &best.name);
    Some((best.pid, name, (mem_mb * 10.0).round() / 10.0))
}

pub(crate) fn clean_process_basename(raw_path: &str) -> String {
    let trimmed = raw_path.trim().trim_matches('"').trim_matches('\'');
    let without_trailing = trimmed.trim_end_matches(['/', '\\']);
    let base = without_trailing
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(without_trailing)
        .trim();
    let cleaned = base.strip_suffix(".exe").unwrap_or(base);
    if cleaned.is_empty() {
        trimmed.to_string()
    } else {
        cleaned.to_string()
    }
}

fn resolve_cmdline_basename(cmdline_bytes: &[u8]) -> Option<String> {
    let first_arg = cmdline_bytes.split(|&b| b == 0).next()?;
    let raw = String::from_utf8_lossy(first_arg).trim().to_string();
    if raw.is_empty() {
        return None;
    }
    // Some processes pack arguments in argv[0] separated by spaces (e.g. wine / wrappers)
    let first_token = if raw.contains('/') || raw.contains('\\') {
        raw.as_str()
    } else {
        raw.split_ascii_whitespace().next().unwrap_or(raw.as_str())
    };
    let candidate = clean_process_basename(first_token);
    if !candidate.is_empty() && candidate.len() <= 48 {
        Some(candidate)
    } else {
        None
    }
}

pub(crate) fn resolve_gpu_process_name_from_cmdline(
    raw_name: &str,
    cmdline_bytes: Option<&[u8]>,
) -> String {
    let base = clean_process_basename(raw_name);
    let Some(bytes) = cmdline_bytes else {
        return base;
    };
    let Some(candidate) = resolve_cmdline_basename(bytes) else {
        return base;
    };

    let base_lower = base.to_ascii_lowercase();
    let cand_lower = candidate.to_ascii_lowercase();

    // If nvidia-smi truncated the process name (e.g. 15-char Linux comm limit like "WebKitWebProces"),
    // prefer the full binary basename from /proc/<pid>/cmdline.
    let is_prefix_expansion = candidate.len() > base.len() && cand_lower.starts_with(&base_lower);
    let looks_truncated = base.len() >= 15
        || matches!(
            base_lower.as_str(),
            "mainthread" | "geckomain" | "isolated web co" | "web content" | "privileged cont"
        );
    let generic_interpreter = matches!(
        cand_lower.as_str(),
        "sh" | "bash" | "zsh" | "dash" | "env" | "python" | "python3" | "node"
    );

    if is_prefix_expansion || (looks_truncated && !generic_interpreter) {
        candidate
    } else {
        base
    }
}

pub(crate) fn resolve_gpu_process_name(pid: u32, raw_name: &str) -> String {
    let cmdline = fs::read(format!("/proc/{pid}/cmdline")).ok();
    let resolved = resolve_gpu_process_name_from_cmdline(raw_name, cmdline.as_deref());
    if resolved.len() >= 15 && resolved == clean_process_basename(raw_name) {
        if let Ok(exe_path) = fs::read_link(format!("/proc/{pid}/exe")) {
            let exe_name = clean_process_basename(&exe_path.to_string_lossy());
            if exe_name.len() > resolved.len()
                && exe_name
                    .to_ascii_lowercase()
                    .starts_with(&resolved.to_ascii_lowercase())
            {
                return exe_name;
            }
        }
    }
    resolved
}

pub(crate) fn resolve_friendly_process_name(pid: u32, comm: &str) -> String {
    let lower = comm.to_ascii_lowercase();
    let needs_cmdline_hint = comm.len() >= 15
        || matches!(
            lower.as_str(),
            "mainthread" | "geckomain" | "isolated web co" | "web content" | "privileged cont"
        );

    if !needs_cmdline_hint {
        return comm.to_string();
    }

    if let Ok(bytes) = fs::read(format!("/proc/{pid}/cmdline")) {
        if let Some(candidate) = resolve_cmdline_basename(&bytes) {
            return candidate;
        }
    }

    comm.to_string()
}

fn parse_cpu_list(raw: &str) -> HashSet<usize> {
    let mut set = HashSet::new();
    for part in raw.trim().split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        if let Some((start_s, end_s)) = token.split_once('-') {
            if let (Ok(start), Ok(end)) = (start_s.trim().parse::<usize>(), end_s.trim().parse::<usize>()) {
                if start <= end && end.saturating_sub(start) <= 1024 {
                    for idx in start..=end {
                        set.insert(idx);
                    }
                }
            }
        } else if let Ok(idx) = token.parse::<usize>() {
            set.insert(idx);
        }
    }
    set
}

fn classify_cores_by_capacity(capacities: &[Option<u64>]) -> Option<Vec<Option<String>>> {
    let mut min_cap = u64::MAX;
    let mut max_cap = 0_u64;
    for cap in capacities.iter().flatten() {
        if *cap > 0 {
            min_cap = min_cap.min(*cap);
            max_cap = max_cap.max(*cap);
        }
    }
    if max_cap == 0 || min_cap == u64::MAX || max_cap <= min_cap {
        return None;
    }

    let threshold = min_cap + (max_cap - min_cap) / 2;
    let mapped = capacities
        .iter()
        .map(|cap| match cap {
            Some(c) if *c > threshold => Some("P".to_string()),
            Some(c) if *c > 0 => Some("E".to_string()),
            _ => None,
        })
        .collect();
    Some(mapped)
}

fn classify_cores_by_freq_and_smt(
    max_freqs: &[Option<u64>],
    has_smt: &[bool],
) -> Option<Vec<Option<String>>> {
    let mut smt_max = 0_u64;
    let mut single_max = 0_u64;
    let mut any_smt = false;
    let mut any_single = false;

    for (freq_opt, &is_smt) in max_freqs.iter().zip(has_smt.iter()) {
        if let Some(freq) = *freq_opt {
            if freq == 0 {
                continue;
            }
            if is_smt {
                any_smt = true;
                smt_max = smt_max.max(freq);
            } else {
                any_single = true;
                single_max = single_max.max(freq);
            }
        }
    }

    // Hybrid x86 CPUs (e.g. Intel 12th/13th/14th gen): P-cores have SMT + higher max turbo than single-thread E-cores
    if any_smt && any_single && smt_max > 0 && single_max > 0 && (smt_max as f64) >= (single_max as f64) * 1.12 {
        let mapped = has_smt
            .iter()
            .map(|&is_smt| Some(if is_smt { "P" } else { "E" }.to_string()))
            .collect();
        return Some(mapped);
    }

    None
}

fn detect_core_types(logical_count: usize) -> (Vec<Option<String>>, bool) {
    if logical_count == 0 {
        return (Vec::new(), false);
    }

    // 1. Official Linux Intel hybrid PMU sysfs (/sys/devices/cpu_core/cpus + /sys/devices/cpu_atom/cpus)
    if let (Some(p_raw), Some(e_raw)) = (
        read_trimmed("/sys/devices/cpu_core/cpus"),
        read_trimmed("/sys/devices/cpu_atom/cpus"),
    ) {
        let p_set = parse_cpu_list(&p_raw);
        let e_set = parse_cpu_list(&e_raw);
        if !p_set.is_empty() && !e_set.is_empty() {
            let types: Vec<Option<String>> = (0..logical_count)
                .map(|idx| {
                    if p_set.contains(&idx) {
                        Some("P".to_string())
                    } else if e_set.contains(&idx) {
                        Some("E".to_string())
                    } else {
                        None
                    }
                })
                .collect();
            return (types, true);
        }
    }

    // 2. Heterogeneous cpu_capacity (ARM big.LITTLE / capacity-aware kernels)
    let capacities: Vec<Option<u64>> = (0..logical_count)
        .map(|idx| {
            read_trimmed(format!("/sys/devices/system/cpu/cpu{idx}/cpu_capacity"))
                .and_then(|v| v.parse::<u64>().ok())
        })
        .collect();
    if let Some(mapped) = classify_cores_by_capacity(&capacities) {
        return (mapped, true);
    }

    // 3. Fallback: topology SMT siblings + cpuinfo_max_freq gap
    let max_freqs: Vec<Option<u64>> = (0..logical_count)
        .map(|idx| {
            read_trimmed(format!(
                "/sys/devices/system/cpu/cpu{idx}/cpufreq/cpuinfo_max_freq"
            ))
            .and_then(|v| v.parse::<u64>().ok())
        })
        .collect();
    let has_smt: Vec<bool> = (0..logical_count)
        .map(|idx| {
            read_trimmed(format!(
                "/sys/devices/system/cpu/cpu{idx}/topology/thread_siblings_list"
            ))
            .map(|raw| parse_cpu_list(&raw).len() > 1)
            .unwrap_or(false)
        })
        .collect();

    if let Some(mapped) = classify_cores_by_freq_and_smt(&max_freqs, &has_smt) {
        return (mapped, true);
    }

    (vec![None; logical_count], false)
}

fn run_command_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let mut stdout_pipe = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        buf
    });

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = reader.join().ok()?;
                if status.success() {
                    return Some(String::from_utf8_lossy(&bytes).into_owned());
                }
                return None;
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return None;
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
        }
    }
}

fn parse_nvidia_compute_apps(stdout: &str) -> Vec<GpuAppProcess> {
    let mut apps = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split(',').map(str::trim).collect();
        if parts.len() < 3 {
            continue;
        }
        let Ok(pid) = parts[0].parse::<u32>() else {
            continue;
        };
        let raw_name = parts[1];
        if raw_name.is_empty() || raw_name == "-" || raw_name.contains("N/A") {
            continue;
        }
        let vram_mb = parts[2]
            .parse::<f32>()
            .ok()
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v.round() as u32)
            .unwrap_or(0);

        apps.push(GpuAppProcess {
            pid,
            name: clean_process_basename(raw_name),
            vram_mb,
            kind: "compute".to_string(),
        });
    }
    apps
}

fn parse_nvidia_pmon(stdout: &str) -> Vec<GpuAppProcess> {
    let mut apps = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = trimmed.split_ascii_whitespace().collect();
        // Format of `nvidia-smi pmon -c 1 -s um`:
        // gpu pid type sm mem enc dec jpg ofa fb ccpm command
        // Minimum layout (older drivers without jpg/ofa/ccpm): gpu pid type ... fb command
        if cols.len() < 6 {
            continue;
        }
        let Ok(pid) = cols[1].parse::<u32>() else {
            continue;
        };
        let raw_type = cols[2].to_ascii_uppercase();
        let kind = if raw_type.contains('C') && raw_type.contains('G') {
            "both"
        } else if raw_type.contains('C') {
            "compute"
        } else {
            "graphics"
        }
        .to_string();

        let raw_cmd = cols.last().copied().unwrap_or("");
        if raw_cmd.is_empty() || raw_cmd == "-" {
            continue;
        }

        // With `-s um`, `fb` (frame buffer memory in MB) is either cols[cols.len() - 3] (when ccpm is present, 12 cols)
        // or cols[cols.len() - 2] (when ccpm is absent). Try index 9 first for 12-col output, fallback to second-to-last.
        let vram_mb = if cols.len() >= 12 {
            cols[9].parse::<u32>().unwrap_or(0)
        } else {
            cols[cols.len() - 2].parse::<u32>().unwrap_or(0)
        };

        apps.push(GpuAppProcess {
            pid,
            name: clean_process_basename(raw_cmd),
            vram_mb,
            kind,
        });
    }
    apps
}

fn merge_gpu_apps(compute: Vec<GpuAppProcess>, pmon: Vec<GpuAppProcess>) -> Vec<GpuAppProcess> {
    let mut by_pid: HashMap<u32, GpuAppProcess> = HashMap::new();

    for app in pmon {
        by_pid
            .entry(app.pid)
            .and_modify(|existing| {
                existing.vram_mb = existing.vram_mb.max(app.vram_mb);
                if existing.kind != app.kind {
                    existing.kind = "both".to_string();
                }
            })
            .or_insert(app);
    }

    for app in compute {
        by_pid
            .entry(app.pid)
            .and_modify(|existing| {
                existing.vram_mb = existing.vram_mb.max(app.vram_mb);
                if app.name.len() > existing.name.len() {
                    existing.name = app.name.clone();
                }
                if existing.kind == "graphics" {
                    existing.kind = "both".to_string();
                }
            })
            .or_insert(app);
    }

    let mut merged: Vec<GpuAppProcess> = by_pid.into_values().collect();
    merged.sort_by(|a, b| b.vram_mb.cmp(&a.vram_mb).then_with(|| a.name.cmp(&b.name)));
    merged.truncate(8);
    merged
}

fn read_nvidia_active_apps(pci_address: &str) -> Vec<GpuAppProcess> {
    if read_pci_runtime_status(pci_address) == "suspended" {
        return Vec::new();
    }
    let compute = (read_pci_runtime_status(pci_address) != "suspended")
        .then(|| {
            run_command_with_timeout(
                "nvidia-smi",
                &[
                    "--query-compute-apps=pid,process_name,used_memory",
                    "--format=csv,noheader,nounits",
                ],
                Duration::from_millis(500),
            )
        })
        .flatten()
        .map(|out| parse_nvidia_compute_apps(&out))
        .unwrap_or_default();

    let pmon = (read_pci_runtime_status(pci_address) != "suspended")
        .then(|| {
            run_command_with_timeout(
                "nvidia-smi",
                &["pmon", "-c", "1", "-s", "um"],
                Duration::from_millis(650),
            )
        })
        .flatten()
        .map(|out| parse_nvidia_pmon(&out))
        .unwrap_or_default();

    let mut apps = merge_gpu_apps(compute, pmon);
    for app in &mut apps {
        app.name = resolve_gpu_process_name(app.pid, &app.name);
    }
    apps
}

fn extract_trailing_number(name: &str, prefix: &str) -> u32 {
    name.strip_prefix(prefix)
        .and_then(|rest| {
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok()
        })
        .unwrap_or(u32::MAX)
}

fn sorted_hwmon_dirs_in(base: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(base) else {
        return Vec::new();
    };
    let mut dirs: Vec<(u32, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let file_name = e.file_name().to_string_lossy().into_owned();
            if file_name.starts_with("hwmon") {
                Some((extract_trailing_number(&file_name, "hwmon"), e.path()))
            } else {
                None
            }
        })
        .collect();
    dirs.sort_by_key(|(idx, _)| *idx);
    dirs.into_iter().map(|(_, p)| p).collect()
}

fn sorted_hwmon_dirs() -> Vec<PathBuf> {
    sorted_hwmon_dirs_in(Path::new("/sys/class/hwmon"))
}

pub(crate) fn read_cpu_temperature_c() -> f32 {
    let hwmon_dirs = sorted_hwmon_dirs();
    let cpu_drivers = ["coretemp", "k10temp", "zenpower", "cpu_thermal", "fam15h_power"];

    for dir in &hwmon_dirs {
        let Some(driver) = read_trimmed(dir.join("name")) else {
            continue;
        };
        if !cpu_drivers.contains(&driver.as_str()) {
            continue;
        }

        let Ok(files) = fs::read_dir(dir) else {
            continue;
        };

        let mut preferred_temp: Option<f32> = None;
        let mut fallback_max: Option<f32> = None;

        for entry in files.flatten() {
            let fname = entry.file_name().to_string_lossy().into_owned();
            if !fname.starts_with("temp") || !fname.ends_with("_input") {
                continue;
            }
            let Some(raw_val) = read_trimmed(entry.path()) else {
                continue;
            };
            let Ok(milli_c) = raw_val.parse::<i64>() else {
                continue;
            };
            if !(1_000..=130_000).contains(&milli_c) {
                continue;
            }
            let temp_c = milli_c as f32 / 1000.0;
            fallback_max = Some(fallback_max.map_or(temp_c, |prev| prev.max(temp_c)));

            let label_name = fname.replace("_input", "_label");
            if let Some(label) = read_trimmed(dir.join(label_name)) {
                let lower = label.to_ascii_lowercase();
                if lower.contains("package") || lower.contains("tctl") || lower.contains("tdie") {
                    preferred_temp = Some(temp_c);
                    break;
                }
            }
        }

        if let Some(t) = preferred_temp.or(fallback_max) {
            return t;
        }
    }

    let components = Components::new_with_refreshed_list();
    for comp in &components {
        let label = comp.label().to_ascii_lowercase();
        if (label.contains("package")
            || label.contains("coretemp")
            || label.contains("k10temp")
            || label.contains("tctl")
            || label.contains("cpu"))
            && comp.temperature().is_some_and(|t| t > 1.0 && t < 130.0)
        {
            return comp.temperature().unwrap_or(0.0);
        }
    }

    for dir in &hwmon_dirs {
        let Some(driver) = read_trimmed(dir.join("name")) else {
            continue;
        };
        if driver == "acpitz" || driver == "acer" {
            if let Some(raw) = read_trimmed(dir.join("temp1_input")) {
                if let Ok(milli_c) = raw.parse::<i64>() {
                    if (1_000..=130_000).contains(&milli_c) {
                        return milli_c as f32 / 1000.0;
                    }
                }
            }
        }
    }

    0.0
}

fn sample_rapl_watts(rapl_mutex: &Mutex<Option<RaplTracker>>) -> Option<f32> {
    let mut guard = rapl_mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let tracker = guard.as_mut()?;

    let raw_energy = read_trimmed("/sys/class/powercap/intel-rapl:0/energy_uj")?;
    let current_uj = raw_energy.parse::<u64>().ok()?;
    let now = Instant::now();
    let elapsed = now.duration_since(tracker.last_sample).as_secs_f64();

    if elapsed < 0.25 {
        return tracker.last_watts;
    }

    let delta_uj = if current_uj >= tracker.last_energy_uj {
        current_uj - tracker.last_energy_uj
    } else {
        tracker
            .max_energy_range_uj
            .saturating_sub(tracker.last_energy_uj)
            .saturating_add(current_uj)
    };

    tracker.last_energy_uj = current_uj;
    tracker.last_sample = now;

    let watts = ((delta_uj as f64 / 1_000_000.0) / elapsed) as f32;
    if watts.is_finite() && (0.0..=300.0).contains(&watts) {
        tracker.last_watts = Some(watts);
    }

    tracker.last_watts
}

fn read_cpu_frequencies_and_turbo(
    core_usages: &[f32],
    core_types: &[Option<String>],
) -> (Vec<CoreTelemetry>, f32, f32, String, String, bool) {
    let mut cores = Vec::with_capacity(core_usages.len());
    let mut peak_cur_khz = 0_u64;
    let mut max_ghz = 0.0_f32;

    for (idx, &usage) in core_usages.iter().enumerate() {
        let cur_khz = read_trimmed(format!(
            "/sys/devices/system/cpu/cpu{idx}/cpufreq/scaling_cur_freq"
        ))
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);

        let core_max_khz = read_trimmed(format!(
            "/sys/devices/system/cpu/cpu{idx}/cpufreq/cpuinfo_max_freq"
        ))
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);

        if cur_khz > peak_cur_khz {
            peak_cur_khz = cur_khz;
        }

        let freq_ghz = (cur_khz as f32) / 1_000_000.0;
        let core_max_ghz = (core_max_khz as f32) / 1_000_000.0;

        if core_max_ghz > max_ghz {
            max_ghz = core_max_ghz;
        }

        cores.push(CoreTelemetry {
            index: idx,
            usage: usage.clamp(0.0, 100.0),
            freq_ghz,
            core_type: core_types.get(idx).cloned().flatten(),
        });
    }

    // Escanea también todos los cpu[0-9]*/cpufreq/scaling_cur_freq igual que nitro.sh
    // para garantizar el máximo real de los P-cores (+4 GHz bajo carga) sin promediar E-cores.
    if let Ok(entries) = fs::read_dir("/sys/devices/system/cpu") {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().into_owned();
            if let Some(rest) = fname.strip_prefix("cpu") {
                if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                    if let Some(khz) = read_trimmed(entry.path().join("cpufreq/scaling_cur_freq"))
                        .and_then(|v| v.parse::<u64>().ok())
                    {
                        if khz > peak_cur_khz {
                            peak_cur_khz = khz;
                        }
                    }
                }
            }
        }
    }

    let current_freq_ghz = (peak_cur_khz as f32) / 1_000_000.0;

    let governor = read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/scaling_governor")
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"))
        .unwrap_or_else(|| "powersave".to_string());
    let epp = read_trimmed("/sys/devices/system/cpu/cpufreq/policy0/energy_performance_preference")
        .or_else(|| read_trimmed("/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference"))
        .unwrap_or_else(|| governor.clone());

    let turbo_enabled = if let Some(no_turbo) =
        read_trimmed("/sys/devices/system/cpu/intel_pstate/no_turbo")
    {
        no_turbo != "1"
    } else if let Some(boost) = read_trimmed("/sys/devices/system/cpu/cpufreq/boost") {
        boost == "1"
    } else {
        true
    };

    (cores, current_freq_ghz, max_ghz, epp, governor, turbo_enabled)
}

fn read_pci_runtime_status(pci_address: &str) -> String {
    read_trimmed(format!("/sys/bus/pci/devices/{pci_address}/power/runtime_status"))
        .unwrap_or_else(|| "active".to_string())
}

/// Lee únicamente la temperatura de la GPU dedicada si está despierta (sin despertar jamás D3cold
/// ni consultar procesos activos), pensado para el watchdog térmico ligero en segundo plano.
pub(crate) fn read_quick_dgpu_temp_if_awake(gpu: Option<&DetectedGpu>) -> (f32, bool) {
    let Some(gpu) = gpu else {
        return (0.0, true);
    };
    if read_pci_runtime_status(&gpu.pci_address) == "suspended" {
        return (0.0, true);
    }
    if gpu.vendor == "NVIDIA" {
        if let Some(stdout) = (read_pci_runtime_status(&gpu.pci_address) != "suspended")
            .then(|| run_command_with_timeout(
            "nvidia-smi",
            &[
                "--query-gpu=temperature.gpu",
                "--format=csv,noheader,nounits",
            ],
            Duration::from_millis(500),
        ))
            .flatten()
        {
            if let Some(temp) = stdout
                .lines()
                .find_map(|l| l.trim().parse::<f32>().ok())
                .filter(|v| v.is_finite() && (0.0..=130.0).contains(v))
            {
                return (temp, false);
            }
        }
    }
    (0.0, false)
}

pub(crate) fn read_integrated_gpu_telemetry(gpu: &DetectedGpu) -> IntegratedGpuTelemetry {
    let power_state = if read_pci_runtime_status(&gpu.pci_address) == "suspended" {
        "suspended".to_string()
    } else {
        "active".to_string()
    };

    // Read Intel i915/xe or AMD DRM frequency, usage and temperature if exposed without root
    let mut current_freq_mhz: Option<u32> = None;
    let mut max_freq_mhz: Option<u32> = None;
    let mut temp_c: Option<f32> = None;
    let mut usage_pct: Option<f32> = None;

    if let Ok(entries) = fs::read_dir("/sys/class/drm") {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.starts_with("card") || name.contains('-') {
                continue;
            }
            let dev_link = entry.path().join("device");
            let matches_pci = fs::read_link(&dev_link)
                .ok()
                .and_then(|p| p.file_name().map(|f| f.to_string_lossy().into_owned()))
                .is_some_and(|f| f == gpu.pci_address);

            if !matches_pci {
                continue;
            }

            current_freq_mhz = read_trimmed(entry.path().join("gt_act_freq_mhz"))
                .or_else(|| read_trimmed(entry.path().join("gt_cur_freq_mhz")))
                .or_else(|| read_trimmed(dev_link.join("tile0/gt0/freq0/act_freq")))
                .or_else(|| read_trimmed(dev_link.join("tile0/gt0/freq0/cur_freq")))
                .and_then(|v| v.parse::<u32>().ok());
            max_freq_mhz = read_trimmed(entry.path().join("gt_max_freq_mhz"))
                .or_else(|| read_trimmed(entry.path().join("gt_RP0_freq_mhz")))
                .or_else(|| read_trimmed(dev_link.join("tile0/gt0/freq0/max_freq")))
                .and_then(|v| v.parse::<u32>().ok());
            usage_pct = read_trimmed(dev_link.join("gpu_busy_percent"))
                .and_then(|v| v.parse::<f32>().ok())
                .filter(|v| v.is_finite() && (0.0..=100.0).contains(v));

            if let Ok(hwmons) = fs::read_dir(dev_link.join("hwmon")) {
                for hw in hwmons.flatten() {
                    if let Some(milli) = read_trimmed(hw.path().join("temp1_input"))
                        .and_then(|v| v.parse::<i64>().ok())
                    {
                        let c = milli as f32 / 1000.0;
                        if (1.0..=125.0).contains(&c) {
                            temp_c = Some((c * 10.0).round() / 10.0);
                            break;
                        }
                    }
                }
            }
            break;
        }
    }

    IntegratedGpuTelemetry {
        name: gpu.name.clone(),
        vendor: gpu.vendor.clone(),
        pci_address: gpu.pci_address.clone(),
        driver: gpu.driver.clone(),
        power_state,
        current_freq_mhz,
        max_freq_mhz,
        temp_c,
        usage_pct,
    }
}

pub(crate) fn read_dedicated_gpu_telemetry(gpu: &DetectedGpu) -> DedicatedGpuTelemetry {
    let runtime_status = read_pci_runtime_status(&gpu.pci_address);

    // Strictly respect D3cold sleep: never invoke nvidia-smi when PCI runtime_status is suspended
    if runtime_status == "suspended" {
        return DedicatedGpuTelemetry {
            name: gpu.name.clone(),
            vendor: gpu.vendor.clone(),
            pci_address: gpu.pci_address.clone(),
            driver: gpu.driver.clone(),
            power_state: "suspended".to_string(),
            usage_pct: 0.0,
            temp_c: 0.0,
            power_w: 0.0,
            power_limit_w: 0.0,
            power_max_limit_w: 0.0,
            vram_used_mb: 0,
            vram_total_mb: 0,
            core_clock_mhz: 0,
            mem_clock_mhz: 0,
            max_core_clock_mhz: 0,
            active_apps: Vec::new(),
        };
    }

    if gpu.vendor == "NVIDIA" {
        let query_out = (read_pci_runtime_status(&gpu.pci_address) != "suspended")
            .then(|| run_command_with_timeout(
            "nvidia-smi",
            &[
                "--query-gpu=name,utilization.gpu,temperature.gpu,power.draw,enforced.power.limit,power.max_limit,memory.used,memory.total,clocks.current.graphics,clocks.current.memory,clocks.max.graphics",
                "--format=csv,noheader,nounits",
            ],
            Duration::from_millis(750),
        ))
            .flatten();

        if let Some(stdout) = query_out {
            if let Some(line) = stdout.lines().find(|l| !l.trim().is_empty()) {
                let parts: Vec<&str> = line.split(',').map(str::trim).collect();

                let parse_f32 = |idx: usize, max: f32| -> f32 {
                    parts
                        .get(idx)
                        .and_then(|v| v.parse::<f32>().ok())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .map(|v| v.min(max))
                        .unwrap_or(0.0)
                };

                let parse_u32 = |idx: usize| -> u32 {
                    parts
                        .get(idx)
                        .and_then(|v| v.parse::<f32>().ok())
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .map(|v| v.round() as u32)
                        .unwrap_or(0)
                };

                let smi_name = parts
                    .first()
                    .copied()
                    .filter(|s| !s.is_empty() && !s.contains("N/A"))
                    .map(str::to_string)
                    .unwrap_or_else(|| gpu.name.clone());

                let usage_pct = parse_f32(1, 100.0);
                let temp_c = parse_f32(2, 130.0);
                let power_w = parse_f32(3, 1000.0);
                let enforced_limit = parse_f32(4, 1000.0);
                let max_limit = parse_f32(5, 1000.0);
                let power_limit_w = if enforced_limit > 0.0 {
                    enforced_limit
                } else {
                    max_limit
                };

                // Re-check PCI status before querying apps so we never wake a GPU that just entered D3cold
                let active_apps = read_nvidia_active_apps(&gpu.pci_address);

                return DedicatedGpuTelemetry {
                    name: smi_name,
                    vendor: gpu.vendor.clone(),
                    pci_address: gpu.pci_address.clone(),
                    driver: gpu.driver.clone(),
                    power_state: "active".to_string(),
                    usage_pct,
                    temp_c,
                    power_w,
                    power_limit_w,
                    power_max_limit_w: max_limit.max(power_limit_w),
                    vram_used_mb: parse_u32(6),
                    vram_total_mb: parse_u32(7),
                    core_clock_mhz: parse_u32(8),
                    mem_clock_mhz: parse_u32(9),
                    max_core_clock_mhz: parse_u32(10),
                    active_apps,
                };
            }
        }
    }

    DedicatedGpuTelemetry {
        name: gpu.name.clone(),
        vendor: gpu.vendor.clone(),
        pci_address: gpu.pci_address.clone(),
        driver: gpu.driver.clone(),
        power_state: runtime_status,
        usage_pct: 0.0,
        temp_c: 0.0,
        power_w: 0.0,
        power_limit_w: 0.0,
        power_max_limit_w: 0.0,
        vram_used_mb: 0,
        vram_total_mb: 0,
        core_clock_mhz: 0,
        mem_clock_mhz: 0,
        max_core_clock_mhz: 0,
        active_apps: Vec::new(),
    }
}

struct BatteryReading {
    percent: u8,
    health_pct: Option<u8>,
    cycles: Option<u32>,
    status: Option<String>,
    power_w: Option<f32>,
}

fn compute_battery_health_pct(full: u64, design: u64) -> Option<u8> {
    if full == 0 || design == 0 {
        return None;
    }
    let pct = ((full as f64 / design as f64) * 100.0).round();
    if !pct.is_finite() || pct <= 0.0 {
        return None;
    }
    Some(pct.clamp(1.0, 100.0) as u8)
}

fn read_battery_info() -> BatteryReading {
    let Ok(entries) = fs::read_dir("/sys/class/power_supply") else {
        return BatteryReading {
            percent: 0,
            health_pct: None,
            cycles: None,
            status: None,
            power_w: None,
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
        let Some(raw_cap) = read_trimmed(dir.join("capacity")) else {
            continue;
        };
        let Ok(cap) = raw_cap.parse::<u16>() else {
            continue;
        };

        let energy_health = read_trimmed(dir.join("energy_full"))
            .and_then(|v| v.parse::<u64>().ok())
            .zip(read_trimmed(dir.join("energy_full_design")).and_then(|v| v.parse::<u64>().ok()))
            .and_then(|(full, design)| compute_battery_health_pct(full, design));

        let charge_health = read_trimmed(dir.join("charge_full"))
            .and_then(|v| v.parse::<u64>().ok())
            .zip(read_trimmed(dir.join("charge_full_design")).and_then(|v| v.parse::<u64>().ok()))
            .and_then(|(full, design)| compute_battery_health_pct(full, design));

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
            .filter(|w| w.is_finite() && (0.1..=300.0).contains(w))
            .map(|w| (w * 10.0).round() / 10.0);

        return BatteryReading {
            percent: cap.min(100) as u8,
            health_pct: energy_health.or(charge_health),
            cycles,
            status,
            power_w,
        };
    }

    BatteryReading {
        percent: 0,
        health_pct: None,
        cycles: None,
        status: None,
        power_w: None,
    }
}

fn parse_proc_uptime(raw: &str) -> Option<u64> {
    let first = raw.split_ascii_whitespace().next()?;
    let secs = first.parse::<f64>().ok()?;
    if !secs.is_finite() || secs < 0.0 {
        return None;
    }
    Some(secs.floor() as u64)
}

fn read_uptime_secs() -> Option<u64> {
    let raw = fs::read_to_string("/proc/uptime").ok()?;
    parse_proc_uptime(&raw)
}

fn read_fan_inputs_in_dir(dir: &Path) -> Vec<u32> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut fan_files: Vec<(u32, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let fname = e.file_name().to_string_lossy().into_owned();
            if fname.starts_with("fan") && fname.ends_with("_input") {
                Some((extract_trailing_number(&fname, "fan"), e.path()))
            } else {
                None
            }
        })
        .collect();
    fan_files.sort_by_key(|(idx, _)| *idx);

    let mut rpms = Vec::new();
    for (_, fan_path) in fan_files {
        if let Some(raw) = read_trimmed(fan_path) {
            if let Ok(rpm) = raw.parse::<u32>() {
                if rpm <= 25_000 {
                    rpms.push(rpm);
                }
            }
        }
    }
    rpms
}

fn is_linuwu_or_acer_hwmon(dir: &Path) -> bool {
    read_trimmed(dir.join("name")).is_some_and(|name| {
        let lower = name.to_ascii_lowercase();
        lower == "acer" || lower == "linuwu_sense" || lower.contains("acer_wmi")
    })
}

fn read_fans_rpm_from_hwmon_root(hwmon_root: &Path, prefer_acer_linuwu: bool) -> Vec<u32> {
    let dirs = sorted_hwmon_dirs_in(hwmon_root);

    // 1. Prioridad intacta para linuwu_sense cuando está presente
    if prefer_acer_linuwu {
        let mut acer_rpms = Vec::new();
        for dir in &dirs {
            if is_linuwu_or_acer_hwmon(dir) {
                acer_rpms.extend(read_fan_inputs_in_dir(dir));
            }
        }
        if !acer_rpms.is_empty() {
            return acer_rpms;
        }
    }

    // 2. Respaldo automático multi-hardware de solo lectura en /sys/class/hwmon/hwmon*/fan*_input
    let mut fallback_rpms = Vec::new();
    for dir in &dirs {
        fallback_rpms.extend(read_fan_inputs_in_dir(dir));
    }
    fallback_rpms
}

fn last_fans_rpm_cache() -> &'static Mutex<(u32, u32)> {
    static CACHE: OnceLock<Mutex<(u32, u32)>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new((0, 0)))
}

pub(crate) fn last_cached_fans_rpm() -> (u32, u32) {
    last_fans_rpm_cache()
        .lock()
        .map(|g| *g)
        .unwrap_or((0, 0))
}

pub(crate) fn read_fans_rpm(prefer_acer_linuwu: bool) -> Vec<u32> {
    let rpms = read_fans_rpm_from_hwmon_root(Path::new("/sys/class/hwmon"), prefer_acer_linuwu);
    if !rpms.is_empty() {
        let cpu = rpms.first().copied().unwrap_or(0);
        let gpu = rpms.get(1).copied().unwrap_or(0);
        if let Ok(mut guard) = last_fans_rpm_cache().lock() {
            *guard = (cpu, gpu);
        }
    }
    rpms
}

fn compute_disk_usage_gb(total_bytes: u64, available_bytes: u64) -> (u8, f32, f32, f32) {
    if total_bytes == 0 {
        return (0, 0.0, 0.0, 0.0);
    }
    let clamped_avail = available_bytes.min(total_bytes);
    let used = total_bytes.saturating_sub(clamped_avail);
    let pct = ((used as f64 / total_bytes as f64) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u8;
    let used_gb = ((used as f64 / 1_073_741_824.0) * 10.0).round() as f32 / 10.0;
    let free_gb = ((clamped_avail as f64 / 1_073_741_824.0) * 10.0).round() as f32 / 10.0;
    let total_gb = ((total_bytes as f64 / 1_073_741_824.0) * 10.0).round() as f32 / 10.0;
    (pct, used_gb, free_gb, total_gb)
}

fn read_root_disk_usage() -> (u8, f32, f32, f32) {
    let disks = Disks::new_with_refreshed_list();
    let root_disk = disks
        .list()
        .iter()
        .find(|d| d.mount_point() == Path::new("/"))
        .or_else(|| disks.list().iter().find(|d| d.total_space() > 0));

    let Some(disk) = root_disk else {
        return (0, 0.0, 0.0, 0.0);
    };

    compute_disk_usage_gb(disk.total_space(), disk.available_space())
}

#[tauri::command]
pub async fn get_system_metrics(
    state: tauri::State<'_, MetricsState>,
) -> Result<SystemMetrics, String> {
    let system = Arc::clone(&state.system);
    let rapl = Arc::clone(&state.rapl);
    let cached_profile = state.profile.clone();
    let core_types = state.core_types.clone();
    let is_hybrid_cpu = state.is_hybrid_cpu;
    let process_tracker = Arc::clone(&state.process_tracker);

    tauri::async_runtime::spawn_blocking(move || {
        let (cpu_usage, core_usages, ram_used_gb, ram_total_gb, ram_available_gb, ram_cached_gb) = {
            let mut sys = system
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            sys.refresh_cpu_usage();
            sys.refresh_memory();

            let cpu = sys.global_cpu_usage().clamp(0.0, 100.0);
            let per_core: Vec<f32> = sys.cpus().iter().map(|c| c.cpu_usage()).collect();
            let used_gb = (sys.used_memory() as f64 / 1_073_741_824.0) as f32;
            let total_gb = (sys.total_memory() as f64 / 1_073_741_824.0) as f32;
            let avail_bytes = sys.available_memory();
            let free_bytes = sys.free_memory();
            let avail_gb = (avail_bytes as f64 / 1_073_741_824.0) as f32;
            let cached_gb = (avail_bytes.saturating_sub(free_bytes) as f64 / 1_073_741_824.0) as f32;
            (cpu, per_core, used_gb, total_gb, avail_gb, cached_gb)
        };
        let package_power_w = sample_rapl_watts(&rapl);

        let cpu_temp_c = read_cpu_temperature_c();
        let (cores, current_freq_ghz, max_freq_ghz, epp, governor, turbo_enabled) =
            read_cpu_frequencies_and_turbo(&core_usages, &core_types);

        let top_processes = {
            let mut tracker = process_tracker
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            tracker.sample_top_processes(4)
        };

        let dedicated_gpu_def = cached_profile.gpus.iter().find(|g| g.kind == "dedicated");
        let integrated_gpu_def = cached_profile.gpus.iter().find(|g| g.kind == "integrated");

        let dedicated = dedicated_gpu_def.map(read_dedicated_gpu_telemetry);
        let integrated = integrated_gpu_def.map(read_integrated_gpu_telemetry);

        let (gpu_usage, gpu_temp_c, gpu_power_w, dgpu_suspended) = match &dedicated {
            Some(d) => (
                d.usage_pct,
                d.temp_c,
                d.power_w,
                d.power_state == "suspended",
            ),
            None => (0.0, 0.0, 0.0, true),
        };

        let (cpu_peak_temp_c, gpu_peak_temp_c) =
            record_session_temp_sample(cpu_temp_c, gpu_temp_c, dgpu_suspended);

        let total_power_w = package_power_w.unwrap_or(0.0) + gpu_power_w;

        let (ssd_usage_percent, ssd_used_gb, disk_free_gb, ssd_total_gb) = read_root_disk_usage();
        let battery = read_battery_info();
        let uptime_secs = read_uptime_secs();
        let hardware = read_hardware_state();
        let prefer_acer_linuwu = hardware.nitro_sense_available
            || cached_profile.hardware_backend == HardwareBackend::LinuwuSense;
        let fans_rpm = read_fans_rpm(prefer_acer_linuwu);

        let cpu_detail = CpuTelemetry {
            model_name: cached_profile.cpu_model.clone(),
            physical_cores: cached_profile.cpu_physical_cores,
            logical_threads: cached_profile.cpu_logical_threads.max(cores.len()),
            is_hybrid: is_hybrid_cpu,
            global_usage: cpu_usage,
            temp_c: cpu_temp_c,
            current_freq_ghz,
            max_freq_ghz,
            package_power_w,
            epp,
            governor,
            turbo_enabled,
            max_perf_pct: hardware.cpu_max_perf_pct,
            cpu_limit_mode: hardware.cpu_limit_mode,
            cores,
            top_processes,
        };

        let gpu_detail = GpuTelemetry {
            dedicated,
            integrated,
        };

        SystemMetrics {
            product_name: cached_profile.model_name,
            board_name: cached_profile.board_name,
            cpu_usage,
            cpu_temp_c,
            cpu_peak_temp_c,
            cpu_freq_ghz: current_freq_ghz,
            gpu_usage,
            gpu_temp_c,
            gpu_peak_temp_c,
            gpu_power_w,
            total_power_w,
            dgpu_suspended,
            ram_used_gb,
            ram_total_gb,
            ram_available_gb,
            ram_cached_gb,
            ssd_usage_percent,
            ssd_used_gb,
            ssd_total_gb,
            disk_free_gb,
            disk_total_gb: ssd_total_gb,
            battery_percent: battery.percent,
            has_battery: hardware.has_battery,
            battery_limit_supported: hardware.battery_limit_supported,
            battery_health_pct: battery.health_pct,
            battery_cycles: battery.cycles,
            battery_status: battery.status,
            battery_power_w: battery.power_w,
            uptime_secs,
            fans_rpm,
            hardware,
            cpu_detail,
            gpu_detail,
        }
    })
    .await
    .map_err(|e| format!("Error al recolectar métricas: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_battery_health_percentage() {
        assert_eq!(compute_battery_health_pct(5_076_000, 4_930_000), Some(100));
        assert_eq!(compute_battery_health_pct(4_200_000, 5_000_000), Some(84));
        assert_eq!(compute_battery_health_pct(0, 5_000_000), None);
        assert_eq!(compute_battery_health_pct(4_200_000, 0), None);
    }

    #[test]
    fn parses_proc_stat_and_filters_kernel_threads() {
        // User process with spaces and parentheses in comm
        let user_line = "4123 (Web Content (1)) S 1020 4123 1020 0 -1 4194304 1234 0 0 0 850 150 0 0 20 0 12 0 90000 3200000000 65536 18446744073709551615 1 1 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0";
        let parsed = parse_proc_stat(4123, user_line).expect("should parse user process");
        assert_eq!(parsed.pid, 4123);
        assert_eq!(parsed.name, "Web Content (1)");
        assert_eq!(parsed.ppid, 1020);
        assert_eq!(parsed.ticks, 1000);
        assert_eq!(parsed.rss_pages, 65536);

        // Kernel thread (ppid=2, vsize=0)
        let kthread_line = "88 (kworker/0:1-events) I 2 0 0 0 -1 69238880 0 0 0 0 12 48 0 0 20 0 1 0 100 0 0 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0";
        assert_eq!(parse_proc_stat(88, kthread_line), None);

        // kthreadd itself (pid=2)
        let kthreadd_line = "2 (kthreadd) S 0 0 0 0 -1 2129984 0 0 0 0 0 50 0 0 20 0 1 0 2 0 0 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0";
        assert_eq!(parse_proc_stat(2, kthreadd_line), None);
    }

    #[test]
    fn parses_proc_stat_total_ticks() {
        let stat = "cpu  100 20 50 800 10 5 15 0 99 0\ncpu0 50 10 25 400 5 2 8 0 0 0\n";
        assert_eq!(parse_proc_stat_total_ticks(stat), Some(1000));
    }

    #[test]
    fn parses_cpu_list_and_hybrid_classifiers() {
        let p = parse_cpu_list("0-11");
        assert_eq!(p.len(), 12);
        assert!(p.contains(&0));
        assert!(p.contains(&11));
        assert!(!p.contains(&12));

        let mixed = parse_cpu_list("0,2,4-6");
        assert_eq!(mixed, HashSet::from([0, 2, 4, 5, 6]));

        let by_cap = classify_cores_by_capacity(&[Some(1024), Some(1024), Some(512), Some(512)])
            .expect("should detect big.LITTLE");
        assert_eq!(
            by_cap,
            vec![
                Some("P".to_string()),
                Some("P".to_string()),
                Some("E".to_string()),
                Some("E".to_string()),
            ]
        );
        assert_eq!(classify_cores_by_capacity(&[Some(1024), Some(1024)]), None);

        let by_freq = classify_cores_by_freq_and_smt(
            &[Some(5_200_000), Some(5_200_000), Some(4_100_000)],
            &[true, true, false],
        )
        .expect("should detect x86 hybrid");
        assert_eq!(
            by_freq,
            vec![
                Some("P".to_string()),
                Some("P".to_string()),
                Some("E".to_string()),
            ]
        );
    }

    #[test]
    fn parses_and_merges_nvidia_gpu_apps() {
        let compute_csv = "\
1234, /usr/bin/ollama, 2450
5678, /opt/blender/blender, 1280
badline
";
        let compute = parse_nvidia_compute_apps(compute_csv);
        assert_eq!(compute.len(), 2);
        assert_eq!(compute[0].name, "ollama");
        assert_eq!(compute[0].vram_mb, 2450);
        assert_eq!(compute[0].kind, "compute");

        let pmon_out = "\
# gpu         pid   type     sm    mem    enc    dec    jpg    ofa     fb   ccpm    command
# Idx           #    C/G      %      %      %      %      %      %     MB     MB    name
    0        5678      G     18     12      0      0      0      0   1320      0    blender
    0        9012      G     42     30      0      0      0      0    840      0    cyberpunk.exe
    0          -     -      -      -      -      -      -      -      -      -    -
";
        let pmon = parse_nvidia_pmon(pmon_out);
        assert_eq!(pmon.len(), 2);
        assert_eq!(pmon[0].pid, 5678);
        assert_eq!(pmon[0].vram_mb, 1320);
        assert_eq!(pmon[1].name, "cyberpunk");
        assert_eq!(pmon[1].kind, "graphics");

        let merged = merge_gpu_apps(compute, pmon);
        assert_eq!(merged.len(), 3);
        // Sorted by VRAM descending: ollama (2450), blender (1320, both), cyberpunk (840, graphics)
        assert_eq!(merged[0].name, "ollama");
        assert_eq!(merged[0].vram_mb, 2450);
        assert_eq!(merged[1].name, "blender");
        assert_eq!(merged[1].vram_mb, 1320);
        assert_eq!(merged[1].kind, "both");
        assert_eq!(merged[2].name, "cyberpunk");
        assert_eq!(merged[2].vram_mb, 840);
    }

    #[test]
    fn samples_live_proc_processes_and_core_types() {
        let mut tracker = ProcessTracker::new();
        thread::sleep(Duration::from_millis(60));
        let top = tracker.sample_top_processes(4);
        println!("Live Top 4 processes: {top:?}");
        assert!(!top.is_empty());
        assert!(top.len() <= 4);
        assert!(top.iter().all(|p| p.pid != 2 && !p.name.is_empty()));

        let logical = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        let (core_types, is_hybrid) = detect_core_types(logical);
        println!("Live core_types (hybrid={is_hybrid}): {core_types:?}");
        assert_eq!(core_types.len(), logical);
    }

    #[test]
    fn parses_proc_uptime_seconds() {
        assert_eq!(parse_proc_uptime("13345.67 98765.43\n"), Some(13345));
        assert_eq!(parse_proc_uptime("0.42 0.10"), Some(0));
        assert_eq!(parse_proc_uptime("7200 14400"), Some(7200));
        assert_eq!(parse_proc_uptime("  456.9  "), Some(456));
        assert_eq!(parse_proc_uptime("-12.5 0.0"), None);
        assert_eq!(parse_proc_uptime("NaN 0.0"), None);
        assert_eq!(parse_proc_uptime(""), None);
    }

    #[test]
    fn reads_hwmon_fans_with_linuwu_priority_and_generic_fallback() {
        let base = std::env::temp_dir().join(format!(
            "klementine_hwmon_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("hwmon0")).expect("create hwmon0");
        fs::create_dir_all(base.join("hwmon1")).expect("create hwmon1");
        fs::create_dir_all(base.join("hwmon2")).expect("create hwmon2");

        // hwmon0: sensor de temperatura CPU sin ventiladores
        fs::write(base.join("hwmon0/name"), "coretemp\n").unwrap();
        // hwmon1: chip Super-I/O genérico (ej. nct6775)
        fs::write(base.join("hwmon1/name"), "nct6775\n").unwrap();
        fs::write(base.join("hwmon1/fan2_input"), "1820\n").unwrap();
        fs::write(base.join("hwmon1/fan1_input"), "1450\n").unwrap();
        fs::write(base.join("hwmon1/fan3_input"), "99999\n").unwrap();

        // Respaldo genérico sin linuwu_sense: ordenado por número de fan
        let generic_rpms = read_fans_rpm_from_hwmon_root(&base, false);
        assert_eq!(generic_rpms, vec![1450, 1820]);

        // Si se prefiere Acer pero no existe hwmon acer, cae al respaldo genérico
        let fallback_rpms = read_fans_rpm_from_hwmon_root(&base, true);
        assert_eq!(fallback_rpms, vec![1450, 1820]);

        // Cuando está presente hwmon acer / linuwu_sense, prioriza sus sensores sin alterarlos
        fs::write(base.join("hwmon2/name"), "acer\n").unwrap();
        fs::write(base.join("hwmon2/fan1_input"), "2400\n").unwrap();
        fs::write(base.join("hwmon2/fan2_input"), "2650\n").unwrap();

        let acer_rpms = read_fans_rpm_from_hwmon_root(&base, true);
        assert_eq!(acer_rpms, vec![2400, 2650]);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn computes_real_disk_free_and_total_gb() {
        let gib: u64 = 1_073_741_824;
        let (pct, used, free, total) = compute_disk_usage_gb(500 * gib, 175 * gib);
        assert_eq!(pct, 65);
        assert!((used - 325.0).abs() < 0.1);
        assert!((free - 175.0).abs() < 0.1);
        assert!((total - 500.0).abs() < 0.1);

        // Zero-byte guard
        assert_eq!(compute_disk_usage_gb(0, 0), (0, 0.0, 0.0, 0.0));

        // Clamps available <= total
        let (pct2, used2, free2, total2) = compute_disk_usage_gb(100 * gib, 120 * gib);
        assert_eq!(pct2, 0);
        assert!((used2 - 0.0).abs() < 0.1);
        assert!((free2 - 100.0).abs() < 0.1);
        assert!((total2 - 100.0).abs() < 0.1);
    }

    #[test]
    fn resolves_truncated_gpu_process_name_from_cmdline() {
        let cmdline = b"/usr/lib/webkit2gtk-4.1/WebKitWebProcess\0--type=renderer\0";
        assert_eq!(
            resolve_gpu_process_name_from_cmdline("WebKitWebProces", Some(cmdline)),
            "WebKitWebProcess"
        );

        let cmdline_short = b"/usr/bin/blender\0--render\0";
        assert_eq!(
            resolve_gpu_process_name_from_cmdline("blender", Some(cmdline_short)),
            "blender"
        );

        // Generic interpreter should not overwrite a specific process name
        let cmdline_py = b"/usr/bin/python3\0script.py\0";
        assert_eq!(
            resolve_gpu_process_name_from_cmdline("my_custom_worker", Some(cmdline_py)),
            "my_custom_worker"
        );
    }

    #[test]
    fn tracks_and_resets_session_temperature_peaks_safely() {
        let mut peaks = SessionTempPeaks::default();
        assert_eq!(peaks.cpu_peak_temp_c, None);
        assert_eq!(peaks.gpu_peak_temp_c, None);

        // Ignora lecturas inválidas o 0 °C y dGPU dormida
        peaks.record_cpu(0.0);
        peaks.record_cpu(f32::NAN);
        peaks.record_cpu(-5.0);
        peaks.record_gpu(62.0, true);
        peaks.record_gpu(0.0, false);
        assert_eq!(peaks.cpu_peak_temp_c, None);
        assert_eq!(peaks.gpu_peak_temp_c, None);

        // Registra picos máximos crecientes
        peaks.record_cpu(54.0);
        peaks.record_cpu(79.5);
        peaks.record_cpu(61.0);
        assert_eq!(peaks.cpu_peak_temp_c, Some(79.5));

        peaks.record_gpu(58.0, false);
        peaks.record_gpu(73.0, false);
        peaks.record_gpu(88.0, true); // dormida -> ignorada
        peaks.record_gpu(64.0, false);
        assert_eq!(peaks.gpu_peak_temp_c, Some(73.0));

        // Reinicio limpio
        peaks.reset();
        assert_eq!(peaks.cpu_peak_temp_c, None);
        assert_eq!(peaks.gpu_peak_temp_c, None);
    }
}
