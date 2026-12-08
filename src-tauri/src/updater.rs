use crate::profile::validate_external_url;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const USER_AGENT: &str = concat!("Klementine/", env!("CARGO_PKG_VERSION"));
const HTTP_STATUS_MARKER: &str = "\n__KM_HTTP_STATUS__:";
const UPDATE_PROGRESS_EVENT: &str = "klementine://update-progress";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatus {
    UpdateAvailable,
    UpToDate,
    NoReleases,
    Offline,
    Unavailable,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InstallPackageKind {
    AppImage,
    Deb,
    External,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: Option<String>,
    pub notes: Option<String>,
    pub status: UpdateStatus,
    pub message: String,
    pub install_kind: InstallPackageKind,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: Option<u64>,
    pub can_auto_update: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub progress: u8,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    pub restarted: bool,
    pub requires_restart: bool,
    pub install_kind: InstallPackageKind,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAsset {
    name: Option<String>,
    browser_download_url: Option<String>,
    size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct GitHubReleasePayload {
    tag_name: Option<String>,
    name: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    draft: Option<bool>,
    assets: Option<Vec<GitHubReleaseAsset>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre_release: Option<Vec<PreIdent>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreIdent {
    Numeric(u64),
    AlphaNumeric(String),
}

impl Ord for PreIdent {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.cmp(b),
            // Per SemVer 2.0.0 §11.4.1: numeric identifiers always have lower precedence than non-numeric
            (Self::Numeric(_), Self::AlphaNumeric(_)) => Ordering::Less,
            (Self::AlphaNumeric(_), Self::Numeric(_)) => Ordering::Greater,
            (Self::AlphaNumeric(a), Self::AlphaNumeric(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreIdent {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        match self
            .major
            .cmp(&other.major)
            .then_with(|| self.minor.cmp(&other.minor))
            .then_with(|| self.patch.cmp(&other.patch))
        {
            Ordering::Equal => {}
            non_eq => return non_eq,
        }

        // Per SemVer 2.0.0 §11.3: a normal version has higher precedence than a pre-release version
        match (&self.pre_release, &other.pre_release) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(a), Some(b)) => {
                for (left, right) in a.iter().zip(b.iter()) {
                    match left.cmp(right) {
                        Ordering::Equal => continue,
                        non_eq => return non_eq,
                    }
                }
                a.len().cmp(&b.len())
            }
        }
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Extrae una cadena de versión limpia desde tags como `v1.1.0`, `1.1.0`, `klementine-v1.2.0-rc.1`.
pub fn clean_version_tag(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Some(stripped) = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
    {
        if stripped.starts_with(|c: char| c.is_ascii_digit()) {
            return Some(stripped);
        }
    }

    if trimmed.starts_with(|c: char| c.is_ascii_digit()) {
        return Some(trimmed);
    }

    // Soporta prefijos tipo `klementine-v1.2.0` o `release-1.2.0`
    for sep in ["-v", "-V", "_v", "_V", "-", "_", "/v", "/"] {
        if let Some((_, tail)) = trimmed.rsplit_once(sep) {
            if tail.starts_with(|c: char| c.is_ascii_digit()) {
                return Some(tail);
            }
        }
    }

    None
}

pub fn parse_semver(raw: &str) -> Option<SemVer> {
    let cleaned = clean_version_tag(raw)?;

    // Ignorar metadatos de compilación (+build.123) según SemVer 2.0.0 §10
    let without_build = cleaned.split('+').next()?.trim();
    if without_build.is_empty() {
        return None;
    }

    let (core_part, pre_part) = match without_build.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (without_build, None),
    };

    let mut nums = core_part.split('.');
    let major = nums.next()?.parse::<u64>().ok()?;
    let minor = match nums.next() {
        Some(s) => s.parse::<u64>().ok()?,
        None => 0,
    };
    let patch = match nums.next() {
        Some(s) => s.parse::<u64>().ok()?,
        None => 0,
    };

    if nums.next().is_some() {
        return None;
    }

    let pre_release = match pre_part {
        Some(pre) => {
            if pre.is_empty() {
                return None;
            }
            let mut idents = Vec::new();
            for piece in pre.split('.') {
                if piece.is_empty()
                    || !piece
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-')
                {
                    return None;
                }
                if piece.chars().all(|c| c.is_ascii_digit()) {
                    idents.push(PreIdent::Numeric(piece.parse::<u64>().ok()?));
                } else {
                    idents.push(PreIdent::AlphaNumeric(piece.to_string()));
                }
            }
            Some(idents)
        }
        None => None,
    };

    Some(SemVer {
        major,
        minor,
        patch,
        pre_release,
    })
}

pub fn normalize_version_display(raw: &str) -> Option<String> {
    let cleaned = clean_version_tag(raw)?;
    let without_build = cleaned.split('+').next()?.trim();
    let parsed = parse_semver(without_build)?;
    match without_build.split_once('-') {
        Some((_, pre)) => Some(format!(
            "{}.{}.{}-{}",
            parsed.major, parsed.minor, parsed.patch, pre
        )),
        None => Some(format!("{}.{}.{}", parsed.major, parsed.minor, parsed.patch)),
    }
}

/// Devuelve `Some(true)` si `candidate` es semánticamente superior a `current`.
pub fn is_newer_version(current: &str, candidate: &str) -> Option<bool> {
    let cur = parse_semver(current)?;
    let cand = parse_semver(candidate)?;
    Some(cand > cur)
}

fn is_valid_github_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 100
        && seg != "."
        && seg != ".."
        && seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

pub fn validate_github_asset_url(url: &str) -> Result<String, String> {
    let valid = validate_external_url(url)?;
    if valid.starts_with("https://github.com/")
        || valid.starts_with("https://objects.githubusercontent.com/")
    {
        Ok(valid.to_string())
    } else {
        Err("La URL de descarga debe pertenecer oficialmente a GitHub Releases.".to_string())
    }
}

/// Convierte una URL de repositorio `https://github.com/<owner>/<repo>` en
/// `(api_latest_url, fallback_releases_url)`.
pub fn resolve_github_release_urls(repo_url: &str) -> Result<(String, String), String> {
    let trimmed = repo_url.trim().trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("https://www.github.com/"))
        .ok_or_else(|| {
            "La URL configurada del proyecto debe apuntar a un repositorio en GitHub.".to_string()
        })?;

    let mut parts = rest.split('/').filter(|s| !s.is_empty());
    let owner = parts
        .next()
        .ok_or_else(|| "Falta el propietario del repositorio en la URL configurada.".to_string())?;
    let raw_repo = parts
        .next()
        .ok_or_else(|| "Falta el nombre del repositorio en la URL configurada.".to_string())?;
    let repo = raw_repo.strip_suffix(".git").unwrap_or(raw_repo);

    if !is_valid_github_segment(owner) || !is_valid_github_segment(repo) {
        return Err("Identificador de repositorio GitHub no válido.".to_string());
    }

    let api_url = format!("https://api.github.com/repos/{owner}/{repo}/releases/latest");
    let web_url = format!("https://github.com/{owner}/{repo}/releases/latest");
    Ok((api_url, web_url))
}

fn default_local_appimage_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join(".local/bin/Klementine.AppImage"))
}

pub fn detect_install_context() -> (InstallPackageKind, Option<PathBuf>) {
    if let Ok(appimage_env) = std::env::var("APPIMAGE") {
        let trimmed = appimage_env.trim();
        if !trimmed.is_empty() {
            return (InstallPackageKind::AppImage, Some(PathBuf::from(trimmed)));
        }
    }

    if let Some(local_appimage) = default_local_appimage_path() {
        if local_appimage.is_file() {
            return (InstallPackageKind::AppImage, Some(local_appimage));
        }
    }

    let deb_installed = Command::new("dpkg-query")
        .args(["-W", "-f=${Status}", "klementine"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .is_some_and(|o| String::from_utf8_lossy(&o.stdout).contains("install ok installed"));

    if deb_installed {
        return (InstallPackageKind::Deb, None);
    }

    if Path::new("/etc/debian_version").exists() {
        if let Ok(exe) = std::env::current_exe() {
            let exe_str = exe.to_string_lossy();
            if exe_str.starts_with("/usr/bin/") || exe_str.starts_with("/usr/local/bin/") {
                return (InstallPackageKind::Deb, None);
            }
        }
    }

    (InstallPackageKind::External, None)
}

fn matches_arch_hint(name_lower: &str, arch: &str) -> bool {
    match arch {
        "x86_64" => {
            name_lower.contains("amd64")
                || name_lower.contains("x86_64")
                || name_lower.contains("x64")
        }
        "aarch64" => name_lower.contains("arm64") || name_lower.contains("aarch64"),
        _ => true,
    }
}

fn select_release_asset(
    assets: &[GitHubReleaseAsset],
    install_kind: InstallPackageKind,
    arch: &str,
) -> Option<(String, String, Option<u64>)> {
    let ext = match install_kind {
        InstallPackageKind::AppImage => ".appimage",
        InstallPackageKind::Deb => ".deb",
        InstallPackageKind::External => return None,
    };

    let candidates: Vec<(String, String, Option<u64>)> = assets
        .iter()
        .filter_map(|asset| {
            let name = asset.name.as_deref()?.trim();
            if !name.to_ascii_lowercase().ends_with(ext) {
                return None;
            }
            let url = asset
                .browser_download_url
                .as_deref()
                .and_then(|u| validate_github_asset_url(u).ok())?;
            Some((url, name.to_string(), asset.size))
        })
        .collect();

    if let Some(exact) = candidates
        .iter()
        .find(|(_, name, _)| matches_arch_hint(&name.to_ascii_lowercase(), arch))
    {
        return Some(exact.clone());
    }

    candidates.into_iter().next()
}

fn build_empty_result(
    current: String,
    status: UpdateStatus,
    message: String,
    install_kind: InstallPackageKind,
) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version: current,
        latest_version: None,
        update_available: false,
        release_url: None,
        notes: None,
        status,
        message,
        install_kind,
        download_url: None,
        asset_name: None,
        asset_size: None,
        can_auto_update: false,
    }
}

fn evaluate_github_response_with_context(
    current_version: &str,
    http_code: u16,
    body: &str,
    fallback_release_url: &str,
    install_kind: InstallPackageKind,
    arch: &str,
) -> UpdateCheckResult {
    let current = current_version.to_string();

    match http_code {
        200 => {
            let parsed: GitHubReleasePayload = match serde_json::from_str(body) {
                Ok(p) => p,
                Err(_) => {
                    return build_empty_result(
                        current,
                        UpdateStatus::Unavailable,
                        "No se pudo interpretar la información de versiones publicada.".to_string(),
                        install_kind,
                    );
                }
            };

            if parsed.draft == Some(true) {
                return build_empty_result(
                    current.clone(),
                    UpdateStatus::NoReleases,
                    format!(
                        "Aún no hay versiones públicas definitivas en el repositorio. Estás usando v{current}."
                    ),
                    install_kind,
                );
            }

            let raw_tag = parsed.tag_name.as_deref().unwrap_or("").trim();
            let normalized_latest = match normalize_version_display(raw_tag) {
                Some(v) => v,
                None => {
                    return build_empty_result(
                        current.clone(),
                        UpdateStatus::NoReleases,
                        format!(
                            "Aún no hay una versión etiquetada compatible publicada. Estás usando v{current}."
                        ),
                        install_kind,
                    );
                }
            };

            let update_available =
                is_newer_version(&current, &normalized_latest).unwrap_or(false);

            let safe_release_url = parsed
                .html_url
                .as_deref()
                .and_then(|u| validate_external_url(u).ok())
                .filter(|u| u.starts_with("https://github.com/"))
                .map(str::to_string)
                .or_else(|| Some(fallback_release_url.to_string()));

            let clean_notes = parsed
                .body
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    parsed
                        .name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });

            let matched_asset = parsed
                .assets
                .as_deref()
                .and_then(|list| select_release_asset(list, install_kind, arch));
            let (download_url, asset_name, asset_size) = match matched_asset {
                Some((url, name, size)) => (Some(url), Some(name), size),
                None => (None, None, None),
            };
            let can_auto_update = update_available
                && install_kind != InstallPackageKind::External
                && download_url.is_some();

            if update_available {
                UpdateCheckResult {
                    current_version: current,
                    latest_version: Some(normalized_latest.clone()),
                    update_available: true,
                    release_url: safe_release_url,
                    notes: clean_notes,
                    status: UpdateStatus::UpdateAvailable,
                    message: format!(
                        "Hay una nueva versión disponible: Klementine v{normalized_latest}."
                    ),
                    install_kind,
                    download_url,
                    asset_name,
                    asset_size,
                    can_auto_update,
                }
            } else {
                UpdateCheckResult {
                    current_version: current,
                    latest_version: Some(normalized_latest),
                    update_available: false,
                    release_url: safe_release_url,
                    notes: clean_notes,
                    status: UpdateStatus::UpToDate,
                    message: "Todo está actualizado. Tienes instalada la versión más reciente de Klementine."
                        .to_string(),
                    install_kind,
                    download_url,
                    asset_name,
                    asset_size,
                    can_auto_update: false,
                }
            }
        }
        401 | 404 => build_empty_result(
            current.clone(),
            UpdateStatus::NoReleases,
            format!(
                "Aún no hay versiones publicadas en GitHub Releases (o el repositorio es privado). Estás usando v{current}."
            ),
            install_kind,
        ),
        403 | 429 => build_empty_result(
            current,
            UpdateStatus::Unavailable,
            "GitHub ha limitado temporalmente las consultas desde esta red. Inténtalo de nuevo en unos minutos."
                .to_string(),
            install_kind,
        ),
        0 => offline_result(&current, install_kind),
        _ => build_empty_result(
            current,
            UpdateStatus::Unavailable,
            "El servicio de actualizaciones no está disponible ahora mismo. Inténtalo más tarde."
                .to_string(),
            install_kind,
        ),
    }
}

#[cfg(test)]
fn evaluate_github_response(
    current_version: &str,
    http_code: u16,
    body: &str,
    fallback_release_url: &str,
) -> UpdateCheckResult {
    evaluate_github_response_with_context(
        current_version,
        http_code,
        body,
        fallback_release_url,
        InstallPackageKind::AppImage,
        "x86_64",
    )
}

fn offline_result(current_version: &str, install_kind: InstallPackageKind) -> UpdateCheckResult {
    build_empty_result(
        current_version.to_string(),
        UpdateStatus::Offline,
        "No se pudo conectar a internet para comprobar actualizaciones. Revisa tu conexión e inténtalo más tarde."
            .to_string(),
        install_kind,
    )
}

fn check_via_curl_blocking(repo_url: &str) -> UpdateCheckResult {
    let current_version = env!("CARGO_PKG_VERSION");
    let (install_kind, _) = detect_install_context();

    let (api_url, fallback_release_url) = match resolve_github_release_urls(repo_url) {
        Ok(urls) => urls,
        Err(friendly_msg) => {
            return build_empty_result(
                current_version.to_string(),
                UpdateStatus::Unavailable,
                friendly_msg,
                install_kind,
            );
        }
    };

    let output = match Command::new("curl")
        .args([
            "--silent",
            "--location",
            "--connect-timeout",
            "5",
            "--max-time",
            "8",
            "--header",
            "Accept: application/vnd.github+json",
            "--header",
            &format!("User-Agent: {USER_AGENT}"),
            "--write-out",
            &format!("{HTTP_STATUS_MARKER}%{{http_code}}"),
            &api_url,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    {
        Ok(out) => out,
        Err(_) => return offline_result(current_version, install_kind),
    };

    if !output.status.success() {
        return offline_result(current_version, install_kind);
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let (body, status_str) = match stdout.rsplit_once(HTTP_STATUS_MARKER) {
        Some((b, code)) => (b.trim(), code.trim()),
        None => return offline_result(current_version, install_kind),
    };

    let http_code = status_str.parse::<u16>().unwrap_or(0);
    evaluate_github_response_with_context(
        current_version,
        http_code,
        body,
        &fallback_release_url,
        install_kind,
        std::env::consts::ARCH,
    )
}

fn emit_progress(
    app: &AppHandle,
    stage: &str,
    progress: u8,
    downloaded_bytes: u64,
    total_bytes: u64,
    message: impl Into<String>,
) {
    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        UpdateProgressEvent {
            stage: stage.to_string(),
            progress: progress.min(100),
            downloaded_bytes,
            total_bytes,
            message: message.into(),
        },
    );
}

fn download_file_with_progress(
    app: &AppHandle,
    url: &str,
    dest_path: &Path,
    expected_size: Option<u64>,
    max_progress_pct: u8,
) -> Result<u64, String> {
    let total_bytes = expected_size.unwrap_or(0);
    emit_progress(
        app,
        "downloading",
        2,
        0,
        total_bytes,
        "Conectando con GitHub Releases…",
    );

    let mut child = Command::new("curl")
        .args([
            "--location",
            "--fail",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "15",
            "--max-time",
            "600",
            "--header",
            &format!("User-Agent: {USER_AGENT}"),
            "--output",
        ])
        .arg(dest_path)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("No se pudo iniciar la descarga con curl: {e}"))?;

    let mut synthetic_pct: u8 = 4;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    let mut err_buf = String::new();
                    if let Some(mut stderr) = child.stderr.take() {
                        use std::io::Read;
                        let _ = stderr.read_to_string(&mut err_buf);
                    }
                    let _ = fs::remove_file(dest_path);
                    let detail = err_buf.trim();
                    return Err(if detail.is_empty() {
                        "La descarga falló antes de completarse. Revisa tu conexión e inténtalo de nuevo."
                            .to_string()
                    } else {
                        format!("Error descargando actualización: {detail}")
                    });
                }
                break;
            }
            Ok(None) => {
                let downloaded = fs::metadata(dest_path).map(|m| m.len()).unwrap_or(0);
                let pct = if total_bytes > 0 {
                    let ratio = (downloaded as f64 / total_bytes as f64).clamp(0.0, 1.0);
                    ((ratio * max_progress_pct as f64).round() as u8).clamp(3, max_progress_pct)
                } else {
                    if synthetic_pct < max_progress_pct.saturating_sub(4) {
                        synthetic_pct = synthetic_pct.saturating_add(2);
                    }
                    synthetic_pct
                };

                let mb_done = downloaded as f64 / (1024.0 * 1024.0);
                let msg = if total_bytes > 0 {
                    let mb_total = total_bytes as f64 / (1024.0 * 1024.0);
                    format!("Descargando actualización… {mb_done:.1} / {mb_total:.1} MB")
                } else {
                    format!("Descargando actualización… {mb_done:.1} MB")
                };

                emit_progress(app, "downloading", pct, downloaded, total_bytes, msg);
                thread::sleep(Duration::from_millis(160));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = fs::remove_file(dest_path);
                return Err(format!("Error supervisando la descarga: {e}"));
            }
        }
    }

    let final_size = fs::metadata(dest_path)
        .map(|m| m.len())
        .map_err(|_| "El archivo descargado no se encontró al finalizar.".to_string())?;
    if final_size == 0 {
        let _ = fs::remove_file(dest_path);
        return Err("El paquete descargado está vacío.".to_string());
    }

    emit_progress(
        app,
        "downloading",
        max_progress_pct,
        final_size,
        total_bytes.max(final_size),
        "Descarga completada. Verificando paquete…",
    );

    Ok(final_size)
}

fn spawn_app_binary(binary: &Path) -> Result<(), String> {
    Command::new(binary)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("No se pudo relanzar Klementine ({}): {e}", binary.display()))?;
    Ok(())
}

fn resolve_restart_binary() -> Result<PathBuf, String> {
    if let Ok(appimage) = std::env::var("APPIMAGE") {
        let path = PathBuf::from(appimage.trim());
        if path.is_file() {
            return Ok(path);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        let raw = exe.to_string_lossy();
        if let Some(stripped) = raw.strip_suffix(" (deleted)") {
            let clean = PathBuf::from(stripped);
            if clean.is_file() {
                return Ok(clean);
            }
        }
        if exe.is_file() {
            return Ok(exe);
        }
    }

    if Path::new("/usr/bin/klementine").is_file() {
        return Ok(PathBuf::from("/usr/bin/klementine"));
    }

    if let Some(local) = default_local_appimage_path() {
        if local.is_file() {
            return Ok(local);
        }
    }

    Err("No se encontró el ejecutable de Klementine para reiniciar.".to_string())
}

fn install_appimage_update(
    app: &AppHandle,
    url: &str,
    target_path: &Path,
    expected_size: Option<u64>,
) -> Result<UpdateInstallResult, String> {
    let parent = target_path
        .parent()
        .ok_or_else(|| "Ruta de AppImage no válida.".to_string())?;
    if !parent.exists() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("No se pudo preparar la carpeta de destino: {e}"))?;
    }

    let tmp_name = format!(
        ".{}.update.{}.tmp",
        target_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Klementine.AppImage"),
        std::process::id()
    );
    let tmp_path = parent.join(tmp_name);

    let size = download_file_with_progress(app, url, &tmp_path, expected_size, 90)?;

    emit_progress(
        app,
        "installing",
        94,
        size,
        size,
        "Aplicando permisos y reemplazando AppImage de forma atómica…",
    );

    #[cfg(unix)]
    {
        let perms = fs::Permissions::from_mode(0o755);
        fs::set_permissions(&tmp_path, perms).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("No se pudieron aplicar permisos de ejecución al AppImage: {e}")
        })?;
    }

    if let Err(rename_err) = fs::rename(&tmp_path, target_path) {
        // Fallback si el sistema de archivos requiere copia previa
        fs::copy(&tmp_path, target_path).map_err(|copy_err| {
            let _ = fs::remove_file(&tmp_path);
            format!("No se pudo reemplazar el AppImage ({rename_err} / {copy_err}).")
        })?;
        let _ = fs::remove_file(&tmp_path);
        #[cfg(unix)]
        {
            let _ = fs::set_permissions(target_path, fs::Permissions::from_mode(0o755));
        }
    }

    emit_progress(
        app,
        "restarting",
        100,
        size,
        size,
        "Actualización instalada. Reiniciando Klementine…",
    );

    spawn_app_binary(target_path)?;

    let app_handle = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(650));
        app_handle.exit(0);
    });

    Ok(UpdateInstallResult {
        restarted: true,
        requires_restart: false,
        install_kind: InstallPackageKind::AppImage,
        message: "Klementine se ha actualizado correctamente y se está reiniciando.".to_string(),
    })
}

fn install_deb_update(
    app: &AppHandle,
    url: &str,
    asset_name: Option<&str>,
    expected_size: Option<u64>,
) -> Result<UpdateInstallResult, String> {
    let safe_name = asset_name
        .map(|s| {
            s.chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
                .collect::<String>()
        })
        .filter(|s| s.to_ascii_lowercase().ends_with(".deb") && s.len() > 4)
        .unwrap_or_else(|| format!("klementine-update-{}.deb", std::process::id()));

    let deb_path = PathBuf::from("/tmp").join(format!("km-{}-{safe_name}", std::process::id()));
    let size = download_file_with_progress(app, url, &deb_path, expected_size, 82)?;

    emit_progress(
        app,
        "installing",
        88,
        size,
        size,
        "Solicitando autorización para instalar el paquete .deb…",
    );

    let output = Command::new("pkexec")
        .args(["apt", "install", "-y"])
        .arg(&deb_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output();

    let _ = fs::remove_file(&deb_path);

    let output = match output {
        Ok(o) => o,
        Err(e) => {
            emit_progress(
                app,
                "error",
                0,
                size,
                size,
                format!("No se pudo iniciar pkexec: {e}"),
            );
            return Err(format!("No se pudo iniciar pkexec para instalar el paquete .deb: {e}"));
        }
    };

    if !output.status.success() {
        let code = output.status.code().unwrap_or(-1);
        let msg = if code == 126 || code == 127 {
            "Instalación cancelada en la ventana de autorización.".to_string()
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if stderr.is_empty() {
                format!("apt install finalizó con código {code}.")
            } else {
                stderr
                    .lines()
                    .last()
                    .unwrap_or("Error instalando el paquete .deb.")
                    .to_string()
            }
        };
        emit_progress(app, "error", 0, size, size, &msg);
        return Err(msg);
    }

    emit_progress(
        app,
        "done",
        100,
        size,
        size,
        "Paquete instalado correctamente. Reinicia Klementine para aplicar los cambios.",
    );

    Ok(UpdateInstallResult {
        restarted: false,
        requires_restart: true,
        install_kind: InstallPackageKind::Deb,
        message: "Actualización instalada correctamente. Pulsa Reiniciar para abrir la nueva versión."
            .to_string(),
    })
}

#[tauri::command]
pub async fn check_for_updates(repo_url: String) -> Result<UpdateCheckResult, String> {
    tauri::async_runtime::spawn_blocking(move || check_via_curl_blocking(&repo_url))
        .await
        .map_err(|_| {
            "No se pudo completar la comprobación de actualizaciones en segundo plano.".to_string()
        })
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    download_url: String,
    asset_name: Option<String>,
    asset_size: Option<u64>,
) -> Result<UpdateInstallResult, String> {
    let valid_url = validate_github_asset_url(&download_url)?;

    tauri::async_runtime::spawn_blocking(move || {
        let (install_kind, appimage_path) = detect_install_context();
        match install_kind {
            InstallPackageKind::AppImage => {
                let target = appimage_path
                    .or_else(default_local_appimage_path)
                    .ok_or_else(|| {
                        "No se pudo determinar la ubicación del archivo AppImage.".to_string()
                    })?;
                install_appimage_update(&app, &valid_url, &target, asset_size)
            }
            InstallPackageKind::Deb => {
                install_deb_update(&app, &valid_url, asset_name.as_deref(), asset_size)
            }
            InstallPackageKind::External => Err(
                "Esta instalación no es AppImage ni paquete .deb; descarga la nueva versión desde GitHub Releases."
                    .to_string(),
            ),
        }
    })
    .await
    .map_err(|_| "Error interno durante la actualización automática.".to_string())?
}

#[tauri::command]
pub fn restart_application(app: AppHandle) -> Result<(), String> {
    let binary = resolve_restart_binary()?;
    spawn_app_binary(&binary)?;
    let app_handle = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(250));
        app_handle.exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semantic_versions_accurately() {
        // Misma versión (con o sin prefijo v y metadatos +build)
        assert_eq!(is_newer_version("1.1.0", "1.1.0"), Some(false));
        assert_eq!(is_newer_version("1.1.0", "v1.1.0"), Some(false));
        assert_eq!(is_newer_version("1.1.0", "V1.1.0+20261207"), Some(false));

        // Versiones anteriores
        assert_eq!(is_newer_version("1.1.0", "1.0.9"), Some(false));
        assert_eq!(is_newer_version("1.1.0", "v0.9.9"), Some(false));

        // Versiones superiores (patch, minor multi-dígito, major y prefijos de release)
        assert_eq!(is_newer_version("1.1.0", "v1.1.1"), Some(true));
        assert_eq!(is_newer_version("1.2.0", "v1.10.0"), Some(true));
        assert_eq!(is_newer_version("1.1.0", "v2.0.0"), Some(true));
        assert_eq!(is_newer_version("1.1.0", "klementine-v1.2.0"), Some(true));
        assert_eq!(is_newer_version("1.1.0", "v1.2"), Some(true));

        // Precedencia de pre-releases según SemVer 2.0.0
        assert_eq!(is_newer_version("1.1.0", "v1.1.0-rc.1"), Some(false));
        assert_eq!(is_newer_version("1.1.0-rc.1", "v1.1.0"), Some(true));
        assert_eq!(is_newer_version("1.1.0", "v1.2.0-beta.1"), Some(true));
        assert_eq!(
            is_newer_version("1.2.0-beta.2", "v1.2.0-beta.10"),
            Some(true)
        );

        // Tags no semánticos
        assert_eq!(is_newer_version("1.1.0", "latest"), None);
        assert_eq!(is_newer_version("1.1.0", ""), None);
    }

    #[test]
    fn resolves_and_validates_github_release_urls() {
        let (api, web) =
            resolve_github_release_urls("https://github.com/giomarhuacho150/klementine/").unwrap();
        assert_eq!(
            api,
            "https://api.github.com/repos/giomarhuacho150/klementine/releases/latest"
        );
        assert_eq!(
            web,
            "https://github.com/giomarhuacho150/klementine/releases/latest"
        );

        let (api_git, _) =
            resolve_github_release_urls("https://github.com/giomarhuacho150/klementine.git")
                .unwrap();
        assert_eq!(
            api_git,
            "https://api.github.com/repos/giomarhuacho150/klementine/releases/latest"
        );

        assert!(resolve_github_release_urls("http://insecure.example.com/a/b").is_err());
        assert!(resolve_github_release_urls("https://github.com/only-owner").is_err());
        assert!(resolve_github_release_urls("https://github.com/../etc").is_err());
    }

    #[test]
    fn selects_matching_appimage_and_deb_assets() {
        let fallback = "https://github.com/giomarhuacho150/klementine/releases/latest";
        let release_json = r#"{
            "tag_name": "v1.2.0",
            "name": "Klementine v1.2.0",
            "body": "- Actualización automática",
            "html_url": "https://github.com/giomarhuacho150/klementine/releases/tag/v1.2.0",
            "draft": false,
            "assets": [
                {
                    "name": "Klementine_1.2.0_amd64.AppImage",
                    "browser_download_url": "https://github.com/giomarhuacho150/klementine/releases/download/v1.2.0/Klementine_1.2.0_amd64.AppImage",
                    "size": 78643200
                },
                {
                    "name": "klementine_1.2.0_amd64.deb",
                    "browser_download_url": "https://github.com/giomarhuacho150/klementine/releases/download/v1.2.0/klementine_1.2.0_amd64.deb",
                    "size": 12451840
                }
            ]
        }"#;

        let appimage_res = evaluate_github_response_with_context(
            "1.1.0",
            200,
            release_json,
            fallback,
            InstallPackageKind::AppImage,
            "x86_64",
        );
        assert!(appimage_res.can_auto_update);
        assert_eq!(
            appimage_res.asset_name.as_deref(),
            Some("Klementine_1.2.0_amd64.AppImage")
        );
        assert_eq!(appimage_res.asset_size, Some(78_643_200));

        let deb_res = evaluate_github_response_with_context(
            "1.1.0",
            200,
            release_json,
            fallback,
            InstallPackageKind::Deb,
            "x86_64",
        );
        assert!(deb_res.can_auto_update);
        assert_eq!(
            deb_res.asset_name.as_deref(),
            Some("klementine_1.2.0_amd64.deb")
        );

        let ext_res = evaluate_github_response_with_context(
            "1.1.0",
            200,
            release_json,
            fallback,
            InstallPackageKind::External,
            "x86_64",
        );
        assert!(!ext_res.can_auto_update);
        assert!(ext_res.download_url.is_none());

        assert!(validate_github_asset_url("https://evil.example.com/a.AppImage").is_err());
        assert!(validate_github_asset_url(
            "https://github.com/giomarhuacho150/klementine/releases/download/v1.2.0/Klementine.AppImage"
        )
        .is_ok());
    }

    #[test]
    fn handles_update_available_up_to_date_and_404_gracefully() {
        let fallback = "https://github.com/giomarhuacho150/klementine/releases/latest";

        let newer_json = r#"{
            "tag_name": "v1.2.0",
            "name": "Klementine v1.2.0",
            "body": "- Mejoras de rendimiento\n- Corrección de sensores",
            "html_url": "https://github.com/giomarhuacho150/klementine/releases/tag/v1.2.0",
            "draft": false
        }"#;
        let newer = evaluate_github_response("1.1.0", 200, newer_json, fallback);
        assert!(newer.update_available);
        assert_eq!(newer.status, UpdateStatus::UpdateAvailable);
        assert_eq!(newer.latest_version.as_deref(), Some("1.2.0"));
        assert_eq!(
            newer.release_url.as_deref(),
            Some("https://github.com/giomarhuacho150/klementine/releases/tag/v1.2.0")
        );
        assert!(newer
            .notes
            .as_deref()
            .unwrap_or("")
            .contains("Mejoras de rendimiento"));

        let same_json = r#"{
            "tag_name": "v1.1.0",
            "body": "Lanzamiento público v1.1.0",
            "html_url": "https://github.com/giomarhuacho150/klementine/releases/tag/v1.1.0"
        }"#;
        let same = evaluate_github_response("1.1.0", 200, same_json, fallback);
        assert!(!same.update_available);
        assert_eq!(same.status, UpdateStatus::UpToDate);
        assert_eq!(same.latest_version.as_deref(), Some("1.1.0"));

        let not_found =
            evaluate_github_response("1.1.0", 404, r#"{"message":"Not Found"}"#, fallback);
        assert!(!not_found.update_available);
        assert_eq!(not_found.status, UpdateStatus::NoReleases);
        assert!(!not_found.message.contains("Not Found"));

        let offline = evaluate_github_response("1.1.0", 0, "", fallback);
        assert!(!offline.update_available);
        assert_eq!(offline.status, UpdateStatus::Offline);
    }
}
