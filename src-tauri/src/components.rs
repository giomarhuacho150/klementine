use crate::hardware::{read_hardware_state, HardwareState};
use crate::profile::{
    collect_driver_diagnostic, collect_permissions_diagnostic, collect_system_profile,
    detect_pci_gpus, read_distro_name, read_dmi_identity, SystemProfile,
};
use serde::Serialize;
use std::env;
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter, Manager};

const EMBEDDED_HELPER_SCRIPT: &str = include_str!("../../scripts/klementine-helper");
const EMBEDDED_INSTALL_SCRIPT: &str = include_str!("../../scripts/install-helper.sh");
const EMBEDDED_POLKIT_POLICY: &str = include_str!("../../scripts/org.cachyos.klementine.policy");
const EMBEDDED_POLKIT_RULES: &str = include_str!("../../scripts/50-klementine.rules");

const LINUWU_SENSE_REPO_URL: &str = "https://github.com/0x7375646F/Linuwu-Sense";
const GSR_FLATPAK_ID: &str = "com.dec05eba.gpu_screen_recorder";
const INSTALLED_HELPER_PATH: &str = "/usr/local/bin/klementine-helper";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ComponentStatus {
    Installed,
    NotInstalled,
    ActionRequired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DistroFamily {
    Arch,
    Debian,
    Fedora,
    OpenSuse,
    Other,
}

impl DistroFamily {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Arch => "arch",
            Self::Debian => "debian",
            Self::Fedora => "fedora",
            Self::OpenSuse => "opensuse",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentSubItem {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentItem {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: ComponentStatus,
    pub status_label: String,
    pub summary: String,
    pub detail: String,
    pub action_label: Option<String>,
    pub action_kind: Option<String>,
    pub action_url: Option<String>,
    pub guidance_command: Option<String>,
    pub sub_items: Vec<ComponentSubItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentsOverview {
    pub distro_name: String,
    pub distro_family: String,
    pub package_manager: Option<String>,
    pub has_flatpak: bool,
    pub is_acer_laptop: bool,
    pub components: Vec<ComponentItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentActionResult {
    pub ok: bool,
    pub message: String,
    pub overview: ComponentsOverview,
    pub hardware: HardwareState,
    pub profile: SystemProfile,
}

fn normalize_script_text(raw: &str) -> String {
    raw.replace("\r\n", "\n").trim().to_string()
}

pub fn is_helper_outdated(installed_content: &str, bundled_content: &str) -> bool {
    normalize_script_text(installed_content) != normalize_script_text(bundled_content)
}

fn check_installed_helper_outdated() -> bool {
    match fs::read_to_string(INSTALLED_HELPER_PATH) {
        Ok(installed) => is_helper_outdated(&installed, EMBEDDED_HELPER_SCRIPT),
        Err(_) => false,
    }
}

fn emit_live_capabilities_and_hardware(app: &AppHandle) -> (HardwareState, SystemProfile) {
    let hardware = read_hardware_state();
    let profile = collect_system_profile();
    let _ = app.emit("klementine://hardware-changed", hardware.clone());
    let _ = app.emit("klementine://capabilities-changed", profile.clone());
    (hardware, profile)
}

pub fn command_exists(bin: &str) -> bool {
    if bin.contains('/') {
        return Path::new(bin).is_file();
    }
    let Some(path_var) = env::var_os("PATH") else {
        return false;
    };
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            #[cfg(unix)]
            {
                if let Ok(meta) = fs::metadata(&candidate) {
                    if (meta.permissions().mode() & 0o111) != 0 {
                        return true;
                    }
                }
            }
            #[cfg(not(unix))]
            {
                return true;
            }
        }
    }
    false
}

pub fn classify_distro_family(os_release: &str) -> DistroFamily {
    let mut id = String::new();
    let mut id_like = String::new();

    for line in os_release.lines() {
        let trimmed = line.trim();
        if let Some(val) = trimmed.strip_prefix("ID=") {
            id = val.trim_matches('"').trim_matches('\'').to_ascii_lowercase();
        } else if let Some(val) = trimmed.strip_prefix("ID_LIKE=") {
            id_like = val.trim_matches('"').trim_matches('\'').to_ascii_lowercase();
        }
    }

    let combined = format!("{id} {id_like}");
    if combined.contains("arch")
        || combined.contains("cachyos")
        || combined.contains("manjaro")
        || combined.contains("endeavouros")
        || combined.contains("garuda")
    {
        DistroFamily::Arch
    } else if combined.contains("debian")
        || combined.contains("ubuntu")
        || combined.contains("mint")
        || combined.contains("pop")
        || combined.contains("zorin")
        || combined.contains("elementary")
    {
        DistroFamily::Debian
    } else if combined.contains("fedora")
        || combined.contains("nobara")
        || combined.contains("bazzite")
        || combined.contains("rhel")
        || combined.contains("centos")
    {
        DistroFamily::Fedora
    } else if combined.contains("suse") || combined.contains("opensuse") {
        DistroFamily::OpenSuse
    } else {
        DistroFamily::Other
    }
}

fn detect_distro_family_and_pm() -> (DistroFamily, Option<&'static str>) {
    let os_release = fs::read_to_string("/etc/os-release").unwrap_or_default();
    let mut family = classify_distro_family(&os_release);

    let pm = if command_exists("pacman") {
        if family == DistroFamily::Other {
            family = DistroFamily::Arch;
        }
        Some("pacman")
    } else if command_exists("apt-get") {
        if family == DistroFamily::Other {
            family = DistroFamily::Debian;
        }
        Some("apt")
    } else if command_exists("dnf") {
        if family == DistroFamily::Other {
            family = DistroFamily::Fedora;
        }
        Some("dnf")
    } else if command_exists("zypper") {
        if family == DistroFamily::Other {
            family = DistroFamily::OpenSuse;
        }
        Some("zypper")
    } else {
        None
    };

    (family, pm)
}

fn flatpak_app_installed(app_id: &str) -> bool {
    if !command_exists("flatpak") {
        return false;
    }
    Command::new("flatpak")
        .args(["info", app_id])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn modinfo_available(module: &str) -> bool {
    if !command_exists("modinfo") {
        return false;
    }
    Command::new("modinfo")
        .arg(module)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn pacman_repo_has_package(pkg: &str) -> bool {
    if !command_exists("pacman") {
        return false;
    }
    Command::new("pacman")
        .args(["-Si", pkg])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn detect_is_acer_gaming_laptop() -> bool {
    let (vendor, model, board) = read_dmi_identity();
    let combined = format!("{vendor} {model} {board}").to_ascii_lowercase();
    combined.contains("acer") || combined.contains("nitro") || combined.contains("predator")
}

pub fn collect_components_overview() -> ComponentsOverview {
    let distro_name = read_distro_name();
    let (distro_family, package_manager) = detect_distro_family_and_pm();
    let has_flatpak = command_exists("flatpak");
    let is_acer_laptop = detect_is_acer_gaming_laptop();
    let gpus = detect_pci_gpus();
    let has_nvidia = gpus.iter().any(|g| g.vendor == "NVIDIA");

    let mut components = Vec::with_capacity(4);

    // -------------------------------------------------------------------------
    // 1. Control de hardware (klementine-helper + Polkit)
    // -------------------------------------------------------------------------
    let perms = collect_permissions_diagnostic();
    let helper_ready = perms.helper_installed && perms.helper_executable;
    let polkit_ready = perms.policy_installed
        && matches!(
            perms.polkit_rule_status.as_str(),
            "authorized" | "installed" | "protected"
        );
    let helper_outdated = helper_ready && check_installed_helper_outdated();
    let hardware_fully_active = helper_ready && polkit_ready && !helper_outdated;

    let (hw_status, hw_status_label, hw_detail, hw_action_label) = if hardware_fully_active {
        (
            ComponentStatus::Installed,
            "Control activo".to_string(),
            "Permisos al día para cambiar perfiles de potencia, velocidad de ventiladores y límite de batería.".to_string(),
            None,
        )
    } else if helper_ready && polkit_ready && helper_outdated {
        (
            ComponentStatus::ActionRequired,
            "Actualización disponible".to_string(),
            "El asistente de permisos instalado es de una versión anterior. Actualízalo en un clic para mantener compatibilidad completa.".to_string(),
            Some("Actualizar permisos".to_string()),
        )
    } else if helper_ready || perms.policy_installed {
        (
            ComponentStatus::ActionRequired,
            "Requiere acción".to_string(),
            "Faltan permisos para aplicar los cambios de hardware. Pulsa para repararlo en un clic.".to_string(),
            Some("Reparar en 1 clic".to_string()),
        )
    } else {
        (
            ComponentStatus::ActionRequired,
            "Requiere acción".to_string(),
            "Necesario para cambiar modos de potencia, ventiladores y límite de batería al 80%.".to_string(),
            Some("Activar en 1 clic".to_string()),
        )
    };

    components.push(ComponentItem {
        id: "hardware_helper".to_string(),
        name: "Control de hardware".to_string(),
        category: "Permisos del sistema".to_string(),
        status: hw_status,
        status_label: hw_status_label,
        summary: "Activa el control seguro de potencia, ventiladores y batería.".to_string(),
        detail: hw_detail,
        action_label: hw_action_label,
        action_kind: if hardware_fully_active {
            None
        } else {
            Some("install_helper".to_string())
        },
        action_url: None,
        guidance_command: None,
        sub_items: vec![
            ComponentSubItem {
                id: "helper_bin".to_string(),
                label: "Asistente de hardware".to_string(),
                installed: helper_ready && !helper_outdated,
                note: if helper_ready && helper_outdated {
                    "Desactualizado".to_string()
                } else if helper_ready {
                    "Al día".to_string()
                } else {
                    "No instalado".to_string()
                },
            },
            ComponentSubItem {
                id: "polkit_rules".to_string(),
                label: "Autorización del sistema".to_string(),
                installed: polkit_ready,
                note: if polkit_ready {
                    "Activa".to_string()
                } else {
                    "Pendiente".to_string()
                },
            },
        ],
    });

    // -------------------------------------------------------------------------
    // 2. Driver linuwu_sense
    // -------------------------------------------------------------------------
    let driver = collect_driver_diagnostic();
    let linuwu_loaded = driver.module_name == "linuwu_sense"
        || driver
            .interface_path
            .as_deref()
            .is_some_and(|p| p.contains("nitro_sense") || p.contains("predator_sense"));
    let linuwu_mod_present = !linuwu_loaded && modinfo_available("linuwu_sense");
    let linuwu_in_pacman = !linuwu_loaded
        && distro_family == DistroFamily::Arch
        && pacman_repo_has_package("linuwu-sense-dkms-git");

    let (linuwu_status, linuwu_status_label, linuwu_detail, linuwu_action_label, linuwu_action_kind, linuwu_cmd) =
        if linuwu_loaded {
            (
                ComponentStatus::Installed,
                "Instalado".to_string(),
                "Driver activo en este equipo compatible. El control de ventiladores y el límite de batería al 80% están disponibles.".to_string(),
                None,
                None,
                None,
            )
        } else if linuwu_mod_present {
            (
                ComponentStatus::ActionRequired,
                "Requiere acción".to_string(),
                "El driver está instalado, pero aún no se ha activado en esta sesión.".to_string(),
                Some("Activar driver".to_string()),
                Some("install_linuwu".to_string()),
                Some("sudo modprobe linuwu_sense".to_string()),
            )
        } else if is_acer_laptop {
            let (cmd, action_lbl, action_kind) = match distro_family {
                DistroFamily::Arch => {
                    if linuwu_in_pacman {
                        (
                            Some("sudo pacman -S linuwu-sense-dkms-git".to_string()),
                            Some("Instalar en 1 clic".to_string()),
                            Some("install_linuwu".to_string()),
                        )
                    } else if command_exists("paru") {
                        (
                            Some("paru -S linuwu-sense-dkms-git".to_string()),
                            Some("Abrir guía de instalación".to_string()),
                            Some("open_url".to_string()),
                        )
                    } else if command_exists("yay") {
                        (
                            Some("yay -S linuwu-sense-dkms-git".to_string()),
                            Some("Abrir guía de instalación".to_string()),
                            Some("open_url".to_string()),
                        )
                    } else {
                        (
                            Some("git clone https://github.com/0x7375646F/Linuwu-Sense.git && cd Linuwu-Sense && sudo make install".to_string()),
                            Some("Abrir guía de instalación".to_string()),
                            Some("open_url".to_string()),
                        )
                    }
                }
                DistroFamily::Debian => (
                    Some("sudo apt install -y build-essential linux-headers-$(uname -r) dkms git && git clone https://github.com/0x7375646F/Linuwu-Sense.git".to_string()),
                    Some("Abrir guía de instalación".to_string()),
                    Some("open_url".to_string()),
                ),
                DistroFamily::Fedora => (
                    Some("sudo dnf install -y kernel-devel dkms git make gcc && git clone https://github.com/0x7375646F/Linuwu-Sense.git".to_string()),
                    Some("Abrir guía de instalación".to_string()),
                    Some("open_url".to_string()),
                ),
                _ => (
                    Some("git clone https://github.com/0x7375646F/Linuwu-Sense.git && cd Linuwu-Sense && sudo make install".to_string()),
                    Some("Abrir guía de instalación".to_string()),
                    Some("open_url".to_string()),
                ),
            };
            (
                ComponentStatus::ActionRequired,
                "Requiere acción".to_string(),
                format!(
                    "Activa el control de ventiladores y el límite de batería al 80% en equipos compatibles con linuwu_sense ({distro_name})."
                ),
                action_lbl,
                action_kind,
                cmd,
            )
        } else {
            (
                ComponentStatus::NotInstalled,
                "No requerido".to_string(),
                "Solo es necesario en equipos compatibles con linuwu_sense. Tu equipo funciona con el soporte estándar de Linux.".to_string(),
                None,
                None,
                None,
            )
        };

    components.push(ComponentItem {
        id: "linuwu_sense".to_string(),
        name: "Driver de portátil (linuwu_sense)".to_string(),
        category: "Soporte de portátil".to_string(),
        status: linuwu_status,
        status_label: linuwu_status_label,
        summary: "Activa ventiladores y batería al 80% en portátiles compatibles.".to_string(),
        detail: linuwu_detail,
        action_label: linuwu_action_label,
        action_kind: linuwu_action_kind,
        action_url: if linuwu_loaded {
            None
        } else {
            Some(LINUWU_SENSE_REPO_URL.to_string())
        },
        guidance_command: linuwu_cmd,
        sub_items: vec![ComponentSubItem {
            id: "linuwu_mod".to_string(),
            label: "linuwu_sense".to_string(),
            installed: linuwu_loaded,
            note: if linuwu_loaded {
                "Activo".to_string()
            } else if is_acer_laptop {
                "No instalado".to_string()
            } else {
                "No compatible".to_string()
            },
        }],
    });

    // -------------------------------------------------------------------------
    // 3. Grabación de pantalla (gpu-screen-recorder + ffmpeg)
    // -------------------------------------------------------------------------
    let gsr_native = command_exists("gpu-screen-recorder");
    let gsr_flatpak = !gsr_native && flatpak_app_installed(GSR_FLATPAK_ID);
    let gsr_installed = gsr_native || gsr_flatpak;
    let ffmpeg_installed = command_exists("ffmpeg");
    let recorder_ready = gsr_installed && ffmpeg_installed;

    let can_one_click_recorder = package_manager.is_some() || has_flatpak;

    let (rec_status, rec_status_label, rec_detail, rec_action_label) = if recorder_ready {
        let gsr_origin = if gsr_native { "instalación nativa" } else { "Flatpak" };
        (
            ComponentStatus::Installed,
            "Instalado".to_string(),
            format!("Listo para grabar pantalla, audio y GIFs con impacto mínimo ({gsr_origin})."),
            None,
        )
    } else if gsr_installed || ffmpeg_installed {
        let missing = if !gsr_installed {
            "gpu-screen-recorder"
        } else {
            "ffmpeg"
        };
        (
            ComponentStatus::ActionRequired,
            "Requiere acción".to_string(),
            format!("Falta {missing} para grabar pantalla y crear GIFs desde el Modo Píldora."),
            if can_one_click_recorder {
                Some("Instalar faltante".to_string())
            } else {
                None
            },
        )
    } else {
        (
            ComponentStatus::NotInstalled,
            "No instalado".to_string(),
            "Permite grabar tu pantalla, sonido y GIFs directamente desde el Modo Píldora.".to_string(),
            if can_one_click_recorder {
                Some("Instalar en 1 clic".to_string())
            } else {
                None
            },
        )
    };

    components.push(ComponentItem {
        id: "screen_recorder".to_string(),
        name: "Grabación de pantalla".to_string(),
        category: "Captura por hardware".to_string(),
        status: rec_status,
        status_label: rec_status_label,
        summary: "Combina gpu-screen-recorder y ffmpeg para grabar pantalla y clips con codificación directa en GPU.".to_string(),
        detail: rec_detail,
        action_label: rec_action_label,
        action_kind: if recorder_ready || !can_one_click_recorder {
            None
        } else {
            Some("install_recorder".to_string())
        },
        action_url: None,
        guidance_command: None,
        sub_items: vec![
            ComponentSubItem {
                id: "gsr".to_string(),
                label: "gpu-screen-recorder".to_string(),
                installed: gsr_installed,
                note: if gsr_native {
                    "Nativo".to_string()
                } else if gsr_flatpak {
                    "Flatpak".to_string()
                } else {
                    "No instalado".to_string()
                },
            },
            ComponentSubItem {
                id: "ffmpeg".to_string(),
                label: "ffmpeg".to_string(),
                installed: ffmpeg_installed,
                note: if ffmpeg_installed {
                    "Disponible".to_string()
                } else {
                    "No instalado".to_string()
                },
            },
        ],
    });

    // -------------------------------------------------------------------------
    // 4. Utilidades del sistema (nvidia-smi, curl)
    // -------------------------------------------------------------------------
    let nvidia_smi_ok = command_exists("nvidia-smi");
    let curl_ok = command_exists("curl");
    let nvidia_missing_but_needed = has_nvidia && !nvidia_smi_ok;

    let (util_status, util_status_label, util_detail, util_action_label, util_action_kind) =
        if curl_ok && !nvidia_missing_but_needed {
            (
                ComponentStatus::Installed,
                "Instalado".to_string(),
                if nvidia_smi_ok {
                    "Herramientas listas para leer tu gráfica NVIDIA y descargar actualizaciones desde la app.".to_string()
                } else {
                    "Listo para comprobar y descargar actualizaciones desde la app.".to_string()
                },
                None,
                None,
            )
        } else if !curl_ok {
            (
                ComponentStatus::ActionRequired,
                "Requiere acción".to_string(),
                "Falta curl para buscar y descargar nuevas versiones automáticamente.".to_string(),
                if package_manager.is_some() {
                    Some("Instalar curl".to_string())
                } else {
                    None
                },
                if package_manager.is_some() {
                    Some("install_curl".to_string())
                } else {
                    None
                },
            )
        } else {
            (
                ComponentStatus::ActionRequired,
                "Requiere acción".to_string(),
                "Tu equipo tiene gráfica NVIDIA pero falta nvidia-smi para mostrar su temperatura, consumo y procesos.".to_string(),
                None,
                None,
            )
        };

    components.push(ComponentItem {
        id: "system_utilities".to_string(),
        name: "Utilidades del sistema".to_string(),
        category: "Telemetría y red".to_string(),
        status: util_status,
        status_label: util_status_label,
        summary: "Herramientas ligeras que alimentan métricas avanzadas de GPU NVIDIA y el sistema de actualizaciones.".to_string(),
        detail: util_detail,
        action_label: util_action_label,
        action_kind: util_action_kind,
        action_url: None,
        guidance_command: if nvidia_missing_but_needed {
            match distro_family {
                DistroFamily::Arch => Some("sudo pacman -S nvidia-utils".to_string()),
                DistroFamily::Debian => Some("sudo apt install nvidia-utils-550".to_string()),
                DistroFamily::Fedora => Some("sudo dnf install xorg-x11-drv-nvidia-cuda".to_string()),
                _ => None,
            }
        } else {
            None
        },
        sub_items: vec![
            ComponentSubItem {
                id: "nvidia_smi".to_string(),
                label: "nvidia-smi".to_string(),
                installed: nvidia_smi_ok,
                note: if nvidia_smi_ok {
                    "Telemetría NVIDIA, VRAM y procesos".to_string()
                } else if has_nvidia {
                    "Falta nvidia-utils".to_string()
                } else {
                    "No aplica (sin NVIDIA)".to_string()
                },
            },
            ComponentSubItem {
                id: "curl".to_string(),
                label: "curl".to_string(),
                installed: curl_ok,
                note: if curl_ok {
                    "Actualizaciones y buzón".to_string()
                } else {
                    "No instalado".to_string()
                },
            },
        ],
    });

    ComponentsOverview {
        distro_name,
        distro_family: distro_family.as_str().to_string(),
        package_manager: package_manager.map(str::to_string),
        has_flatpak,
        is_acer_laptop,
        components,
    }
}

fn read_bundled_script_file(app: &AppHandle, filename: &str, fallback_content: &str) -> String {
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidate_dirs.push(res_dir.join("scripts"));
        candidate_dirs.push(res_dir);
    }
    candidate_dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts"));
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidate_dirs.push(parent.join("scripts"));
            candidate_dirs.push(parent.join("../lib/Klementine/scripts"));
        }
    }

    for dir in candidate_dirs {
        let candidate = dir.join(filename);
        if let Ok(content) = fs::read_to_string(&candidate) {
            if !content.trim().is_empty() {
                return content;
            }
        }
    }

    fallback_content.to_string()
}

fn run_pkexec_command(program: &str, args: &[&str], cancelled_msg: &str) -> Result<(), String> {
    let output = Command::new("pkexec")
        .arg(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("No se pudo lanzar pkexec: {e}"))?;

    if output.status.success() {
        return Ok(());
    }

    let code = output.status.code().unwrap_or(-1);
    if code == 126 || code == 127 {
        return Err(cancelled_msg.to_string());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if stderr.is_empty() {
        Err(format!("El proceso privilegiado finalizó con código {code}."))
    } else {
        Err(stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or(&stderr)
            .to_string())
    }
}

#[tauri::command]
pub async fn get_components_status() -> Result<ComponentsOverview, String> {
    tauri::async_runtime::spawn_blocking(collect_components_overview)
        .await
        .map_err(|e| format!("Error comprobando componentes del sistema: {e}"))
}

#[tauri::command]
pub async fn install_hardware_helper(app: AppHandle) -> Result<ComponentActionResult, String> {
    let helper_src = read_bundled_script_file(&app, "klementine-helper", EMBEDDED_HELPER_SCRIPT);
    let install_src = read_bundled_script_file(&app, "install-helper.sh", EMBEDDED_INSTALL_SCRIPT);
    let policy_src =
        read_bundled_script_file(&app, "org.cachyos.klementine.policy", EMBEDDED_POLKIT_POLICY);
    let rules_src = read_bundled_script_file(&app, "50-klementine.rules", EMBEDDED_POLKIT_RULES);

    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Staging en /tmp para que root (pkexec) siempre pueda leer los archivos aunque se ejecute desde un AppImage FUSE
        let staging_dir = PathBuf::from("/tmp")
            .join(format!("klementine-helper-setup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&staging_dir);
        fs::create_dir_all(&staging_dir)
            .map_err(|e| format!("No se pudo preparar la carpeta temporal de instalación: {e}"))?;

        #[cfg(unix)]
        let _ = fs::set_permissions(&staging_dir, fs::Permissions::from_mode(0o755));

        let files: [(&str, &str, u32); 4] = [
            ("klementine-helper", &helper_src, 0o755),
            ("install-helper.sh", &install_src, 0o755),
            ("org.cachyos.klementine.policy", &policy_src, 0o644),
            ("50-klementine.rules", &rules_src, 0o644),
        ];

        for (name, content, mode) in files {
            let dest = staging_dir.join(name);
            if let Err(e) = fs::write(&dest, content) {
                let _ = fs::remove_dir_all(&staging_dir);
                return Err(format!("No se pudo preparar {name}: {e}"));
            }
            #[cfg(unix)]
            let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(mode));
        }

        let installer_path = staging_dir.join("install-helper.sh");
        let installer_str = installer_path.to_string_lossy().into_owned();
        let exec_res = run_pkexec_command(
            "/bin/sh",
            &[&installer_str],
            "Instalación cancelada en la ventana de contraseña.",
        );

        let _ = fs::remove_dir_all(&staging_dir);
        exec_res?;

        let (hardware, profile) = emit_live_capabilities_and_hardware(&app_clone);
        let overview = collect_components_overview();

        Ok(ComponentActionResult {
            ok: true,
            message: "Control de hardware activado y actualizado. Los controles ya están listos en vivo.".to_string(),
            overview,
            hardware,
            profile,
        })
    })
    .await
    .map_err(|e| format!("Error interno activando el control de hardware: {e}"))?
}

#[tauri::command]
pub async fn install_linuwu_sense(app: AppHandle) -> Result<ComponentActionResult, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (family, _) = detect_distro_family_and_pm();

        if modinfo_available("linuwu_sense") {
            run_pkexec_command(
                "modprobe",
                &["linuwu_sense"],
                "Carga del módulo cancelada en la ventana de contraseña.",
            )?;
        } else if family == DistroFamily::Arch && pacman_repo_has_package("linuwu-sense-dkms-git") {
            run_pkexec_command(
                "pacman",
                &["-S", "--noconfirm", "--needed", "linuwu-sense-dkms-git"],
                "Instalación cancelada en la ventana de contraseña.",
            )?;
            run_pkexec_command(
                "modprobe",
                &["linuwu_sense"],
                "Carga del módulo cancelada.",
            )?;
        } else {
            return Err(
                "El paquete de linuwu_sense no está en los repositorios directos de esta distro. Usa el comando o la guía oficial en esta tarjeta."
                    .to_string(),
            );
        }

        let (hardware, profile) = emit_live_capabilities_and_hardware(&app_clone);
        let overview = collect_components_overview();

        Ok(ComponentActionResult {
            ok: true,
            message: "Driver linuwu_sense activado. Ventiladores y límite de batería desbloqueados en vivo.".to_string(),
            overview,
            hardware,
            profile,
        })
    })
    .await
    .map_err(|e| format!("Error interno al configurar linuwu_sense: {e}"))?
}

#[tauri::command]
pub async fn install_screen_recorder_stack(app: AppHandle) -> Result<ComponentActionResult, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (family, pm) = detect_distro_family_and_pm();
        let has_gsr = command_exists("gpu-screen-recorder") || flatpak_app_installed(GSR_FLATPAK_ID);
        let has_ffmpeg = command_exists("ffmpeg");

        if has_gsr && has_ffmpeg {
            let (hardware, profile) = emit_live_capabilities_and_hardware(&app_clone);
            return Ok(ComponentActionResult {
                ok: true,
                message: "La grabación de pantalla (gpu-screen-recorder y ffmpeg) ya está instalada."
                    .to_string(),
                overview: collect_components_overview(),
                hardware,
                profile,
            });
        }

        let mut need_flatpak_gsr = false;

        match family {
            DistroFamily::Arch => {
                let mut pacman_pkgs: Vec<&str> = Vec::new();
                if !has_ffmpeg {
                    pacman_pkgs.push("ffmpeg");
                }
                if !has_gsr {
                    if pacman_repo_has_package("gpu-screen-recorder") {
                        pacman_pkgs.push("gpu-screen-recorder");
                    } else {
                        need_flatpak_gsr = true;
                    }
                }
                if !pacman_pkgs.is_empty() {
                    let mut args = vec!["-S", "--noconfirm", "--needed"];
                    args.extend(pacman_pkgs);
                    run_pkexec_command(
                        "pacman",
                        &args,
                        "Instalación cancelada en la ventana de contraseña.",
                    )?;
                }
            }
            DistroFamily::Debian => {
                let mut apt_pkgs: Vec<&str> = Vec::new();
                if !has_ffmpeg {
                    apt_pkgs.push("ffmpeg");
                }
                if !has_gsr {
                    if !command_exists("flatpak") {
                        apt_pkgs.push("flatpak");
                    }
                    need_flatpak_gsr = true;
                }
                if !apt_pkgs.is_empty() {
                    let mut args = vec!["install", "-y"];
                    args.extend(apt_pkgs);
                    run_pkexec_command(
                        "apt-get",
                        &args,
                        "Instalación cancelada en la ventana de contraseña.",
                    )?;
                }
            }
            DistroFamily::Fedora => {
                let mut dnf_pkgs: Vec<&str> = Vec::new();
                if !has_ffmpeg {
                    dnf_pkgs.push("ffmpeg-free");
                }
                if !has_gsr {
                    if !command_exists("flatpak") {
                        dnf_pkgs.push("flatpak");
                    }
                    need_flatpak_gsr = true;
                }
                if !dnf_pkgs.is_empty() {
                    let mut args = vec!["install", "-y"];
                    args.extend(dnf_pkgs);
                    run_pkexec_command(
                        "dnf",
                        &args,
                        "Instalación cancelada en la ventana de contraseña.",
                    )?;
                }
            }
            DistroFamily::OpenSuse => {
                let mut zyp_pkgs: Vec<&str> = Vec::new();
                if !has_ffmpeg {
                    zyp_pkgs.push("ffmpeg");
                }
                if !has_gsr {
                    if !command_exists("flatpak") {
                        zyp_pkgs.push("flatpak");
                    }
                    need_flatpak_gsr = true;
                }
                if !zyp_pkgs.is_empty() {
                    let mut args = vec!["--non-interactive", "install"];
                    args.extend(zyp_pkgs);
                    run_pkexec_command(
                        "zypper",
                        &args,
                        "Instalación cancelada en la ventana de contraseña.",
                    )?;
                }
            }
            DistroFamily::Other => {
                if !has_gsr && command_exists("flatpak") {
                    need_flatpak_gsr = true;
                } else if pm.is_none() {
                    return Err(
                        "No se detectó un gestor de paquetes compatible (pacman, apt, dnf o flatpak)."
                            .to_string(),
                    );
                }
            }
        }

        if need_flatpak_gsr {
            if !command_exists("flatpak") {
                return Err(
                    "gpu-screen-recorder requiere Flatpak en esta distribución. Instala Flatpak y vuelve a intentarlo."
                        .to_string(),
                );
            }
            let _ = Command::new("flatpak")
                .args([
                    "remote-add",
                    "--user",
                    "--if-not-exists",
                    "flathub",
                    "https://dl.flathub.org/repo/flathub.flatpakrepo",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();

            let fp_out = Command::new("flatpak")
                .args(["install", "--user", "-y", "flathub", GSR_FLATPAK_ID])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .output()
                .map_err(|e| format!("No se pudo ejecutar flatpak: {e}"))?;

            if !fp_out.status.success() {
                let stderr = String::from_utf8_lossy(&fp_out.stderr).trim().to_string();
                return Err(if stderr.is_empty() {
                    "No se pudo instalar gpu-screen-recorder desde Flathub.".to_string()
                } else {
                    stderr
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or(&stderr)
                        .to_string()
                });
            }
        }

        let (hardware, profile) = emit_live_capabilities_and_hardware(&app_clone);
        Ok(ComponentActionResult {
            ok: true,
            message: "Componentes de grabación de pantalla instalados correctamente.".to_string(),
            overview: collect_components_overview(),
            hardware,
            profile,
        })
    })
    .await
    .map_err(|e| format!("Error interno instalando grabación de pantalla: {e}"))?
}

#[tauri::command]
pub async fn install_system_curl(app: AppHandle) -> Result<ComponentActionResult, String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if command_exists("curl") {
            let (hardware, profile) = emit_live_capabilities_and_hardware(&app_clone);
            return Ok(ComponentActionResult {
                ok: true,
                message: "curl ya está instalado en el sistema.".to_string(),
                overview: collect_components_overview(),
                hardware,
                profile,
            });
        }

        let (family, _) = detect_distro_family_and_pm();
        match family {
            DistroFamily::Arch => run_pkexec_command(
                "pacman",
                &["-S", "--noconfirm", "--needed", "curl"],
                "Instalación cancelada en la ventana de contraseña.",
            )?,
            DistroFamily::Debian => run_pkexec_command(
                "apt-get",
                &["install", "-y", "curl"],
                "Instalación cancelada en la ventana de contraseña.",
            )?,
            DistroFamily::Fedora => run_pkexec_command(
                "dnf",
                &["install", "-y", "curl"],
                "Instalación cancelada en la ventana de contraseña.",
            )?,
            DistroFamily::OpenSuse => run_pkexec_command(
                "zypper",
                &["--non-interactive", "install", "curl"],
                "Instalación cancelada en la ventana de contraseña.",
            )?,
            DistroFamily::Other => {
                return Err("Instala el paquete curl usando el gestor de tu distribución.".to_string());
            }
        }

        let (hardware, profile) = emit_live_capabilities_and_hardware(&app_clone);
        Ok(ComponentActionResult {
            ok: true,
            message: "curl instalado correctamente.".to_string(),
            overview: collect_components_overview(),
            hardware,
            profile,
        })
    })
    .await
    .map_err(|e| format!("Error interno instalando curl: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_outdated_helper_script_reliably() {
        let bundled = "#!/bin/sh\n# KLEMENTINE_HELPER_VERSION=1.2.0\necho ok\n";
        assert!(!is_helper_outdated(bundled, bundled));
        assert!(!is_helper_outdated(
            "#!/bin/sh\r\n# KLEMENTINE_HELPER_VERSION=1.2.0\r\necho ok\r\n",
            bundled
        ));
        assert!(is_helper_outdated("#!/bin/sh\necho old\n", bundled));
    }

    #[test]
    fn classifies_distro_families_from_os_release() {
        assert_eq!(
            classify_distro_family("ID=cachyos\nID_LIKE=arch\n"),
            DistroFamily::Arch
        );
        assert_eq!(
            classify_distro_family("ID=ubuntu\nID_LIKE=debian\n"),
            DistroFamily::Debian
        );
        assert_eq!(
            classify_distro_family("ID=fedora\n"),
            DistroFamily::Fedora
        );
        assert_eq!(
            classify_distro_family("ID=opensuse-tumbleweed\nID_LIKE=\"opensuse suse\"\n"),
            DistroFamily::OpenSuse
        );
    }

    #[test]
    fn collects_all_four_component_cards() {
        let overview = collect_components_overview();
        assert_eq!(overview.components.len(), 4);
        let ids: Vec<&str> = overview.components.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "hardware_helper",
                "linuwu_sense",
                "screen_recorder",
                "system_utilities"
            ]
        );
    }
}
