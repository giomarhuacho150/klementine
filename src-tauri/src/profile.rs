use crate::hardware::{
    detect_fan_backend, has_system_battery, is_battery_limit_supported, FanBackendKind,
};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Read};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use sysinfo::System;

const HELPER_PATH: &str = "/usr/local/bin/klementine-helper";
const POLKIT_POLICY_PATH: &str = "/usr/share/polkit-1/actions/org.cachyos.klementine.policy";
const POLKIT_RULE_PATH: &str = "/etc/polkit-1/rules.d/50-klementine.rules";
const POLKIT_ACTION_ID: &str = "org.cachyos.klementine.helper";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HardwareBackend {
    LinuwuSense,
    Asus,
    Acpi,
    Universal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendCapabilities {
    pub fan_control: bool,
    pub fan_sensors: bool,
    pub fan_backend: FanBackendKind,
    pub battery_limiter: bool,
    pub battery_limit_supported: bool,
    pub has_battery: bool,
    pub cpu_epp: bool,
    pub rapl_power: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedGpu {
    pub pci_address: String,
    pub vendor: String,
    pub name: String,
    pub kind: String, // "integrated" | "dedicated"
    pub driver: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverDiagnostic {
    pub module_name: String,
    pub loaded: bool,
    pub nitro_v4: Option<bool>,
    pub interface_path: Option<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsDiagnostic {
    pub helper_path: String,
    pub helper_installed: bool,
    pub helper_executable: bool,
    pub policy_installed: bool,
    pub polkit_rule_status: String,
    pub polkit_summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemDiagnostics {
    pub app_version: String,
    pub distro_name: String,
    pub kernel_version: String,
    pub model_name: String,
    pub board_name: String,
    pub hardware_backend: HardwareBackend,
    pub driver: DriverDiagnostic,
    pub permissions: PermissionsDiagnostic,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemProfile {
    pub app_version: String,
    pub distro_name: String,
    pub desktop_env: String,
    pub kernel_version: String,
    pub vendor: String,
    pub model_name: String,
    pub board_name: String,
    pub cpu_model: String,
    pub cpu_physical_cores: usize,
    pub cpu_logical_threads: usize,
    pub gpus: Vec<DetectedGpu>,
    pub hardware_backend: HardwareBackend,
    pub capabilities: BackendCapabilities,
}

pub fn read_trimmed(path: impl AsRef<Path>) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn is_placeholder_dmi(val: &str) -> bool {
    let lower = val.to_ascii_lowercase();
    lower.contains("to be filled")
        || lower == "system product name"
        || lower == "default string"
        || lower == "unknown"
        || lower == "family"
}

pub fn read_distro_name() -> String {
    let Ok(content) = fs::read_to_string("/etc/os-release") else {
        return System::name().unwrap_or_else(|| "Linux".to_string());
    };

    let mut pretty_name: Option<String> = None;
    let mut name: Option<String> = None;

    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("PRETTY_NAME=") {
            pretty_name = Some(rest.trim_matches('"').trim_matches('\'').trim().to_string());
        } else if let Some(rest) = trimmed.strip_prefix("NAME=") {
            name = Some(rest.trim_matches('"').trim_matches('\'').trim().to_string());
        }
    }

    pretty_name
        .filter(|s| !s.is_empty())
        .or_else(|| name.filter(|s| !s.is_empty()))
        .unwrap_or_else(|| "Linux".to_string())
}

pub fn read_kernel_version() -> String {
    read_trimmed("/proc/sys/kernel/osrelease")
        .or_else(System::kernel_version)
        .unwrap_or_else(|| "Linux".to_string())
}

pub fn read_desktop_env() -> String {
    let raw_de = std::env::var("XDG_CURRENT_DESKTOP")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("DESKTOP_SESSION")
                .ok()
                .filter(|s| !s.trim().is_empty())
        });

    let de_label = raw_de.map(|raw| {
        let first = raw
            .split(':')
            .map(str::trim)
            .find(|part| !part.is_empty())
            .unwrap_or(&raw);
        let lower = first.to_ascii_lowercase();
        if lower.contains("kde") || lower.contains("plasma") {
            "KDE".to_string()
        } else if lower.contains("gnome") {
            "GNOME".to_string()
        } else if lower.contains("hyprland") {
            "Hyprland".to_string()
        } else if lower.contains("sway") {
            "Sway".to_string()
        } else if lower.contains("xfce") {
            "Xfce".to_string()
        } else if lower.contains("cinnamon") {
            "Cinnamon".to_string()
        } else if lower.contains("cosmic") {
            "COSMIC".to_string()
        } else {
            first.to_string()
        }
    });

    let session_label = std::env::var("XDG_SESSION_TYPE")
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .and_then(|s| match s.as_str() {
            "wayland" => Some("Wayland"),
            "x11" => Some("X11"),
            _ => None,
        });

    match (de_label, session_label) {
        (Some(de), Some(sess)) => format!("{de} {sess}"),
        (Some(de), None) => de,
        (None, Some(sess)) => sess.to_string(),
        (None, None) => "Escritorio Linux".to_string(),
    }
}

pub fn read_dmi_identity() -> (String, String, String) {
    let raw_vendor =
        read_trimmed("/sys/class/dmi/id/sys_vendor").filter(|v| !is_placeholder_dmi(v));
    let raw_family =
        read_trimmed("/sys/class/dmi/id/product_family").filter(|v| !is_placeholder_dmi(v));
    let raw_product =
        read_trimmed("/sys/class/dmi/id/product_name").filter(|v| !is_placeholder_dmi(v));
    let raw_board =
        read_trimmed("/sys/class/dmi/id/board_name").filter(|v| !is_placeholder_dmi(v));

    let vendor = raw_vendor.clone().unwrap_or_else(|| "Linux".to_string());

    let model_name = if let Some(ref prod) = raw_product {
        if let Some(ref fam) = raw_family {
            let normalized = fam.replace("V 15", "V15").replace("V 16", "V16");
            if let Some(ref v) = raw_vendor {
                if !normalized.to_ascii_lowercase().starts_with(&v.to_ascii_lowercase()) {
                    format!("{v} {normalized}")
                } else {
                    normalized
                }
            } else {
                normalized
            }
        } else if let Some(ref v) = raw_vendor {
            if !prod.to_ascii_lowercase().starts_with(&v.to_ascii_lowercase()) {
                format!("{v} {prod}")
            } else {
                prod.clone()
            }
        } else {
            prod.clone()
        }
    } else {
        raw_family
            .or_else(|| raw_board.clone())
            .unwrap_or_else(|| "Equipo Linux".to_string())
    };

    let board_name = raw_board
        .or(raw_product)
        .unwrap_or_else(|| model_name.clone());

    (vendor, model_name, board_name)
}

pub fn read_cpu_model_name() -> String {
    if let Ok(cpuinfo) = fs::read_to_string("/proc/cpuinfo") {
        for line in cpuinfo.lines() {
            if let Some((key, val)) = line.split_once(':') {
                if key.trim() == "model name" {
                    let cleaned = val
                        .trim()
                        .replace("(R)", "")
                        .replace("(TM)", "")
                        .replace("(tm)", "")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    if !cleaned.is_empty() {
                        return cleaned;
                    }
                }
            }
        }
    }
    "Procesador x86_64".to_string()
}

fn run_command_stdout_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<String> {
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
                return status
                    .success()
                    .then(|| String::from_utf8_lossy(&bytes).into_owned());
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

fn run_command_exit_code_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<i32> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.code(),
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn read_lspci_gpu_names() -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(text) = run_command_stdout_with_timeout("lspci", &[], Duration::from_secs(3)) else {
        return map;
    };
    for line in text.lines() {
        // Example: "00:02.0 VGA compatible controller: Vendor Device [Integrated Graphics] (rev 04)"
        let Some((slot, rest)) = line.split_once(' ') else {
            continue;
        };
        let Some((_, desc_raw)) = rest.split_once(": ") else {
            continue;
        };
        // Strip trailing "(rev xx)"
        let desc = match desc_raw.rfind(" (rev ") {
            Some(idx) => desc_raw[..idx].trim(),
            None => desc_raw.trim(),
        };

        // Extract clean bracketed marketing name if present, e.g. [Integrated Graphics] or [Dedicated GPU]
        let friendly = if let (Some(open), Some(close)) = (desc.find('['), desc.rfind(']')) {
            if close > open + 1 {
                let bracketed = desc[open + 1..close].trim();
                let prefix_vendor = if desc.contains("Intel") {
                    "Intel "
                } else if desc.contains("NVIDIA") {
                    "NVIDIA "
                } else if desc.contains("AMD") || desc.contains("Advanced Micro Devices") {
                    "AMD "
                } else {
                    ""
                };
                if bracketed
                    .to_ascii_lowercase()
                    .starts_with(&prefix_vendor.trim().to_ascii_lowercase())
                {
                    bracketed.to_string()
                } else {
                    format!("{prefix_vendor}{bracketed}")
                }
            } else {
                desc.to_string()
            }
        } else {
            desc.to_string()
        };

        let full_slot = if slot.matches(':').count() == 1 {
            format!("0000:{slot}")
        } else {
            slot.to_string()
        };
        map.insert(full_slot, friendly);
    }

    map
}

pub fn detect_pci_gpus() -> Vec<DetectedGpu> {
    let Ok(entries) = fs::read_dir("/sys/bus/pci/devices") else {
        return Vec::new();
    };

    let lspci_names = read_lspci_gpu_names();
    let mut gpus = Vec::new();

    let mut pci_dirs: Vec<_> = entries.flatten().collect();
    pci_dirs.sort_by_key(|e| e.file_name());

    for entry in pci_dirs {
        let path = entry.path();
        let class = read_trimmed(path.join("class")).unwrap_or_default();
        if !class.starts_with("0x03") {
            continue;
        }

        let pci_address = entry.file_name().to_string_lossy().into_owned();
        let vendor_id = read_trimmed(path.join("vendor")).unwrap_or_default();

        let vendor = match vendor_id.as_str() {
            "0x10de" => "NVIDIA",
            "0x8086" => "Intel",
            "0x1002" | "0x1022" => "AMD",
            _ => "PCI",
        }
        .to_string();

        let mut driver = String::from("desconocido");
        if let Ok(uevent) = fs::read_to_string(path.join("uevent")) {
            for line in uevent.lines() {
                if let Some(drv) = line.strip_prefix("DRIVER=") {
                    driver = drv.trim().to_string();
                    break;
                }
            }
        }

        // Determine integrated vs dedicated:
        // NVIDIA (0x10de) is dedicated; bus 00:02.0 Intel iGPU or AMD APU on root/internal bus with another dGPU is integrated
        let kind = if vendor_id == "0x10de" {
            "dedicated"
        } else if pci_address.ends_with("00:02.0")
            || driver == "i915"
            || (vendor_id == "0x8086" && pci_address.starts_with("0000:00:"))
        {
            "integrated"
        } else if vendor_id == "0x1002" && pci_address.starts_with("0000:00:") {
            "integrated"
        } else {
            // Check if AMD APU on internal PCIe bus vs discrete card by checking if another 0x10de exists or boot_vga
            let boot_vga = read_trimmed(path.join("boot_vga")).unwrap_or_default();
            if boot_vga == "1" && vendor_id != "0x10de" {
                "integrated"
            } else {
                "dedicated"
            }
        }
        .to_string();

        let name = lspci_names
            .get(&pci_address)
            .cloned()
            .unwrap_or_else(|| format!("{vendor} Graphics ({pci_address})"));

        gpus.push(DetectedGpu {
            pci_address,
            vendor,
            name,
            kind,
            driver,
        });
    }

    gpus
}

fn has_any_hwmon_fan_sensor(hwmon_root: &Path) -> bool {
    let Ok(entries) = fs::read_dir(hwmon_root) else {
        return false;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("hwmon") {
            continue;
        }
        let Ok(files) = fs::read_dir(entry.path()) else {
            continue;
        };
        for file in files.flatten() {
            let fname = file.file_name().to_string_lossy().into_owned();
            if fname.starts_with("fan")
                && fname.ends_with("_input")
                && read_trimmed(file.path())
                    .and_then(|v| v.parse::<u32>().ok())
                    .is_some()
            {
                return true;
            }
        }
    }
    false
}

pub fn detect_backend_and_capabilities() -> (HardwareBackend, BackendCapabilities) {
    let linuwu_dir = if Path::new("/sys/devices/platform/acer-wmi/nitro_sense").is_dir() {
        Some(Path::new("/sys/devices/platform/acer-wmi/nitro_sense"))
    } else if Path::new("/sys/devices/platform/acer-wmi/predator_sense").is_dir() {
        Some(Path::new("/sys/devices/platform/acer-wmi/predator_sense"))
    } else {
        None
    };

    let backend = if linuwu_dir.is_some() {
        HardwareBackend::LinuwuSense
    } else if Path::new("/sys/devices/platform/asus-nb-wmi").is_dir() {
        HardwareBackend::Asus
    } else if Path::new("/sys/firmware/acpi/platform_profile").exists() {
        HardwareBackend::Acpi
    } else {
        HardwareBackend::Universal
    };

    let (fan_backend, fan_control_writable) = detect_fan_backend();
    let fan_control = linuwu_dir.is_some_and(|d| d.join("fan_speed").exists()) || fan_control_writable;
    let fan_sensors = has_any_hwmon_fan_sensor(Path::new("/sys/class/hwmon"));
    let has_battery = has_system_battery();
    let battery_limit_supported = has_battery && is_battery_limit_supported();
    let battery_limiter = battery_limit_supported;
    let cpu_epp = Path::new("/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference")
        .exists()
        || Path::new("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor").exists();
    let rapl_power = fs::read_to_string("/sys/class/powercap/intel-rapl:0/energy_uj").is_ok();

    (
        backend,
        BackendCapabilities {
            fan_control,
            fan_sensors,
            fan_backend,
            battery_limiter,
            battery_limit_supported,
            has_battery,
            cpu_epp,
            rapl_power,
        },
    )
}

pub fn collect_system_profile() -> SystemProfile {
    let distro_name = read_distro_name();
    let desktop_env = read_desktop_env();
    let kernel_version = read_kernel_version();
    let (vendor, model_name, board_name) = read_dmi_identity();
    let cpu_model = read_cpu_model_name();
    let sys = System::new();
    let cpu_physical_cores = sys.physical_core_count().unwrap_or(1);
    let cpu_logical_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(cpu_physical_cores);
    let gpus = detect_pci_gpus();
    let (hardware_backend, capabilities) = detect_backend_and_capabilities();

    SystemProfile {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        distro_name,
        desktop_env,
        kernel_version,
        vendor,
        model_name,
        board_name,
        cpu_model,
        cpu_physical_cores,
        cpu_logical_threads,
        gpus,
        hardware_backend,
        capabilities,
    }
}

fn parse_kernel_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "y" | "1" | "true" | "yes" => Some(true),
        "n" | "0" | "false" | "no" => Some(false),
        _ => None,
    }
}

pub fn collect_driver_diagnostic() -> DriverDiagnostic {
    let interface_path = if Path::new("/sys/devices/platform/acer-wmi/nitro_sense").is_dir() {
        Some("/sys/devices/platform/acer-wmi/nitro_sense".to_string())
    } else if Path::new("/sys/devices/platform/acer-wmi/predator_sense").is_dir() {
        Some("/sys/devices/platform/acer-wmi/predator_sense".to_string())
    } else {
        None
    };

    if Path::new("/sys/module/linuwu_sense").is_dir() {
        let nitro_v4 = read_trimmed("/sys/module/linuwu_sense/parameters/nitro_v4")
            .and_then(|v| parse_kernel_bool(&v));
        let summary = match nitro_v4 {
            Some(true) => "linuwu_sense (v4)".to_string(),
            Some(false) => "linuwu_sense (legacy)".to_string(),
            None => "linuwu_sense".to_string(),
        };
        return DriverDiagnostic {
            module_name: "linuwu_sense".to_string(),
            loaded: true,
            nitro_v4,
            interface_path,
            summary,
        };
    }

    if Path::new("/sys/module/acer_wmi").is_dir() {
        let nitro_v4 = read_trimmed("/sys/module/acer_wmi/parameters/nitro_v4")
            .and_then(|v| parse_kernel_bool(&v));
        let summary = match nitro_v4 {
            Some(true) => "acer_wmi (v4)".to_string(),
            Some(false) => "acer_wmi (legacy)".to_string(),
            None => "acer_wmi".to_string(),
        };
        return DriverDiagnostic {
            module_name: "acer_wmi".to_string(),
            loaded: true,
            nitro_v4,
            interface_path,
            summary,
        };
    }

    if Path::new("/sys/devices/platform/asus-nb-wmi").is_dir() {
        return DriverDiagnostic {
            module_name: "asus_nb_wmi".to_string(),
            loaded: true,
            nitro_v4: None,
            interface_path: Some("/sys/devices/platform/asus-nb-wmi".to_string()),
            summary: "asus_nb_wmi".to_string(),
        };
    }

    if Path::new("/sys/firmware/acpi/platform_profile").exists() {
        return DriverDiagnostic {
            module_name: "acpi_platform_profile".to_string(),
            loaded: true,
            nitro_v4: None,
            interface_path: Some("/sys/firmware/acpi/platform_profile".to_string()),
            summary: "ACPI Profile".to_string(),
        };
    }

    DriverDiagnostic {
        module_name: "sysfs".to_string(),
        loaded: false,
        nitro_v4: None,
        interface_path,
        summary: "sysfs genérico".to_string(),
    }
}

pub fn collect_permissions_diagnostic() -> PermissionsDiagnostic {
    let helper_meta = fs::metadata(HELPER_PATH).ok();
    let helper_installed = helper_meta.as_ref().is_some_and(|m| m.is_file());
    #[cfg(unix)]
    let helper_executable = helper_meta
        .as_ref()
        .is_some_and(|m| m.is_file() && (m.permissions().mode() & 0o111) != 0);
    #[cfg(not(unix))]
    let helper_executable = helper_installed;

    let policy_installed = Path::new(POLKIT_POLICY_PATH).is_file();

    let pid_arg = std::process::id().to_string();
    let pkcheck_code = run_command_exit_code_with_timeout(
        "pkcheck",
        &["--action-id", POLKIT_ACTION_ID, "--process", &pid_arg],
        Duration::from_secs(3),
    );

    let (polkit_rule_status, polkit_summary) = match pkcheck_code {
        Some(0) => (
            "authorized".to_string(),
            "Regla Polkit activa (autorizada sin contraseña)".to_string(),
        ),
        Some(2) => (
            "auth_required".to_string(),
            if policy_installed {
                "Política activa · requiere contraseña (regla wheel/sudo inactiva)".to_string()
            } else {
                "Requiere autenticación Polkit".to_string()
            },
        ),
        _ => match fs::metadata(POLKIT_RULE_PATH) {
            Ok(meta) if meta.is_file() => (
                "installed".to_string(),
                "Regla Polkit instalada".to_string(),
            ),
            Err(err) if err.kind() == ErrorKind::PermissionDenied => {
                if policy_installed {
                    (
                        "protected".to_string(),
                        "Política instalada · /etc/polkit-1/rules.d protegido".to_string(),
                    )
                } else {
                    (
                        "missing".to_string(),
                        "Política Polkit no instalada".to_string(),
                    )
                }
            }
            _ => (
                "missing".to_string(),
                "Regla Polkit no encontrada".to_string(),
            ),
        },
    };

    PermissionsDiagnostic {
        helper_path: HELPER_PATH.to_string(),
        helper_installed,
        helper_executable,
        policy_installed,
        polkit_rule_status,
        polkit_summary,
    }
}

pub fn collect_system_diagnostics() -> SystemDiagnostics {
    let distro_name = read_distro_name();
    let kernel_version = read_kernel_version();
    let (_, model_name, board_name) = read_dmi_identity();
    let (hardware_backend, _) = detect_backend_and_capabilities();
    let driver = collect_driver_diagnostic();
    let permissions = collect_permissions_diagnostic();

    SystemDiagnostics {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        distro_name,
        kernel_version,
        model_name,
        board_name,
        hardware_backend,
        driver,
        permissions,
    }
}

pub fn validate_external_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL externa no válida.".to_string());
    }
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .ok_or_else(|| "Solo se permiten enlaces http:// o https://.".to_string())?;

    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("La URL contiene caracteres no permitidos.".to_string());
    }

    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.starts_with('-') || !host.contains('.') {
        return Err("Dominio de enlace externo no válido.".to_string());
    }

    Ok(trimmed)
}

#[tauri::command]
pub async fn get_system_profile() -> Result<SystemProfile, String> {
    tauri::async_runtime::spawn_blocking(collect_system_profile)
        .await
        .map_err(|e| format!("Error detectando perfil del sistema: {e}"))
}

#[tauri::command]
pub async fn get_system_diagnostics() -> Result<SystemDiagnostics, String> {
    tauri::async_runtime::spawn_blocking(collect_system_diagnostics)
        .await
        .map_err(|e| format!("Error obteniendo diagnóstico del sistema: {e}"))
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let valid_url = validate_external_url(&url)?.to_string();

    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "linux")]
        {
            let candidates: &[(&str, &[&str])] = &[
                ("xdg-open", &[]),
                ("kde-open", &[]),
                ("gio", &["open"]),
            ];

            let mut last_err: Option<String> = None;
            for (bin, prefix_args) in candidates {
                let mut cmd = Command::new(bin);
                cmd.args(*prefix_args)
                    .arg(&valid_url)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());

                match cmd.spawn() {
                    Ok(_) => return Ok(()),
                    Err(e) => {
                        last_err = Some(format!("{bin}: {e}"));
                    }
                }
            }

            Err(format!(
                "No se pudo abrir el navegador del sistema ({}).",
                last_err.unwrap_or_else(|| "sin launcher disponible".to_string())
            ))
        }

        #[cfg(not(target_os = "linux"))]
        {
            let _ = valid_url;
            Err("Apertura externa no soportada en esta plataforma.".to_string())
        }
    })
    .await
    .map_err(|e| format!("Error abriendo enlace externo: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_live_system_profile() {
        let p = collect_system_profile();
        println!("Detected SystemProfile: {p:?}");
        assert!(!p.distro_name.is_empty());
        assert!(!p.kernel_version.is_empty());
        assert!(!p.cpu_model.is_empty());
        assert!(p.cpu_logical_threads >= p.cpu_physical_cores);
    }

    #[test]
    fn collects_live_system_diagnostics() {
        let diag = collect_system_diagnostics();
        println!("Detected SystemDiagnostics: {diag:?}");
        assert!(!diag.app_version.is_empty());
        assert!(!diag.distro_name.is_empty());
        assert!(!diag.driver.summary.is_empty());
        assert!(!diag.permissions.polkit_summary.is_empty());
    }

    #[test]
    fn validates_external_urls_safely() {
        assert!(validate_external_url("https://github.com/example/klementine").is_ok());
        assert!(validate_external_url("https://example.org/docs").is_ok());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("https://example.com/a b").is_err());
        assert!(validate_external_url("https://-flag.example.com").is_err());
        assert!(validate_external_url("").is_err());
    }
}
