use crate::profile::validate_external_url;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::process::{Command, Stdio};

const USER_AGENT: &str = concat!("Klementine/", env!("CARGO_PKG_VERSION"));
const HTTP_STATUS_MARKER: &str = "\n__KM_HTTP_STATUS__:";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatus {
    UpdateAvailable,
    UpToDate,
    NoReleases,
    Offline,
    Unavailable,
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
}

#[derive(Debug, Deserialize)]
struct GitHubReleasePayload {
    tag_name: Option<String>,
    name: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    draft: Option<bool>,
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
                for ( left, right ) in a.iter().zip(b.iter()) {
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

fn evaluate_github_response(
    current_version: &str,
    http_code: u16,
    body: &str,
    fallback_release_url: &str,
) -> UpdateCheckResult {
    let current = current_version.to_string();

    match http_code {
        200 => {
            let parsed: GitHubReleasePayload = match serde_json::from_str(body) {
                Ok(p) => p,
                Err(_) => {
                    return UpdateCheckResult {
                        current_version: current,
                        latest_version: None,
                        update_available: false,
                        release_url: None,
                        notes: None,
                        status: UpdateStatus::Unavailable,
                        message: "No se pudo interpretar la información de versiones publicada."
                            .to_string(),
                    };
                }
            };

            if parsed.draft == Some(true) {
                return UpdateCheckResult {
                    current_version: current.clone(),
                    latest_version: None,
                    update_available: false,
                    release_url: None,
                    notes: None,
                    status: UpdateStatus::NoReleases,
                    message: format!(
                        "Aún no hay versiones públicas definitivas en el repositorio. Estás usando v{current}."
                    ),
                };
            }

            let raw_tag = parsed.tag_name.as_deref().unwrap_or("").trim();
            let normalized_latest = match normalize_version_display(raw_tag) {
                Some(v) => v,
                None => {
                    return UpdateCheckResult {
                        current_version: current.clone(),
                        latest_version: None,
                        update_available: false,
                        release_url: None,
                        notes: None,
                        status: UpdateStatus::NoReleases,
                        message: format!(
                            "Aún no hay una versión etiquetada compatible publicada. Estás usando v{current}."
                        ),
                    };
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
                }
            } else {
                UpdateCheckResult {
                    current_version: current,
                    latest_version: Some(normalized_latest),
                    update_available: false,
                    release_url: safe_release_url,
                    notes: clean_notes,
                    status: UpdateStatus::UpToDate,
                    message: "Estás al día. Tienes instalada la versión más reciente de Klementine."
                        .to_string(),
                }
            }
        }
        401 | 404 => UpdateCheckResult {
            current_version: current.clone(),
            latest_version: None,
            update_available: false,
            release_url: None,
            notes: None,
            status: UpdateStatus::NoReleases,
            message: format!(
                "Aún no hay versiones publicadas en GitHub Releases (o el repositorio es privado). Estás usando v{current}."
            ),
        },
        403 | 429 => UpdateCheckResult {
            current_version: current,
            latest_version: None,
            update_available: false,
            release_url: None,
            notes: None,
            status: UpdateStatus::Unavailable,
            message: "GitHub ha limitado temporalmente las consultas desde esta red. Inténtalo de nuevo en unos minutos."
                .to_string(),
        },
        0 => offline_result(&current),
        _ => UpdateCheckResult {
            current_version: current,
            latest_version: None,
            update_available: false,
            release_url: None,
            notes: None,
            status: UpdateStatus::Unavailable,
            message:
                "El servicio de actualizaciones no está disponible ahora mismo. Inténtalo más tarde."
                    .to_string(),
        },
    }
}

fn offline_result(current_version: &str) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: None,
        update_available: false,
        release_url: None,
        notes: None,
        status: UpdateStatus::Offline,
        message: "No se pudo conectar a internet para comprobar actualizaciones. Revisa tu conexión e inténtalo más tarde."
            .to_string(),
    }
}

fn check_via_curl_blocking(repo_url: &str) -> UpdateCheckResult {
    let current_version = env!("CARGO_PKG_VERSION");

    let (api_url, fallback_release_url) = match resolve_github_release_urls(repo_url) {
        Ok(urls) => urls,
        Err(friendly_msg) => {
            return UpdateCheckResult {
                current_version: current_version.to_string(),
                latest_version: None,
                update_available: false,
                release_url: None,
                notes: None,
                status: UpdateStatus::Unavailable,
                message: friendly_msg,
            };
        }
    };

    let output = match Command::new("curl")
        .args([
            "--silent",
            "--location",
            "--connect-timeout",
            "4",
            "--max-time",
            "6",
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
        Err(_) => return offline_result(current_version),
    };

    if !output.status.success() {
        return offline_result(current_version);
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let (body, status_str) = match stdout.rsplit_once(HTTP_STATUS_MARKER) {
        Some((b, code)) => (b.trim(), code.trim()),
        None => return offline_result(current_version),
    };

    let http_code = status_str.parse::<u16>().unwrap_or(0);
    evaluate_github_response(current_version, http_code, body, &fallback_release_url)
}

#[tauri::command]
pub async fn check_for_updates(repo_url: String) -> Result<UpdateCheckResult, String> {
    tauri::async_runtime::spawn_blocking(move || check_via_curl_blocking(&repo_url))
        .await
        .map_err(|_| {
            "No se pudo completar la comprobación de actualizaciones en segundo plano.".to_string()
        })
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
            resolve_github_release_urls("https://github.com/klementine-app/klementine/").unwrap();
        assert_eq!(
            api,
            "https://api.github.com/repos/klementine-app/klementine/releases/latest"
        );
        assert_eq!(
            web,
            "https://github.com/klementine-app/klementine/releases/latest"
        );

        let (api_git, _) =
            resolve_github_release_urls("https://github.com/klementine-app/klementine.git")
                .unwrap();
        assert_eq!(
            api_git,
            "https://api.github.com/repos/klementine-app/klementine/releases/latest"
        );

        assert!(resolve_github_release_urls("http://insecure.example.com/a/b").is_err());
        assert!(resolve_github_release_urls("https://github.com/only-owner").is_err());
        assert!(resolve_github_release_urls("https://github.com/../etc").is_err());
    }

    #[test]
    fn handles_update_available_up_to_date_and_404_gracefully() {
        let fallback = "https://github.com/klementine-app/klementine/releases/latest";

        let newer_json = r#"{
            "tag_name": "v1.2.0",
            "name": "Klementine v1.2.0",
            "body": "- Mejoras de rendimiento\n- Corrección de sensores",
            "html_url": "https://github.com/klementine-app/klementine/releases/tag/v1.2.0",
            "draft": false
        }"#;
        let newer = evaluate_github_response("1.1.0", 200, newer_json, fallback);
        assert!(newer.update_available);
        assert_eq!(newer.status, UpdateStatus::UpdateAvailable);
        assert_eq!(newer.latest_version.as_deref(), Some("1.2.0"));
        assert_eq!(
            newer.release_url.as_deref(),
            Some("https://github.com/klementine-app/klementine/releases/tag/v1.2.0")
        );
        assert!(newer
            .notes
            .as_deref()
            .unwrap_or("")
            .contains("Mejoras de rendimiento"));

        let same_json = r#"{
            "tag_name": "v1.1.0",
            "body": "Lanzamiento público v1.1.0",
            "html_url": "https://github.com/klementine-app/klementine/releases/tag/v1.1.0"
        }"#;
        let same = evaluate_github_response("1.1.0", 200, same_json, fallback);
        assert!(!same.update_available);
        assert_eq!(same.status, UpdateStatus::UpToDate);
        assert_eq!(same.latest_version.as_deref(), Some("1.1.0"));

        let not_found = evaluate_github_response("1.1.0", 404, r#"{"message":"Not Found"}"#, fallback);
        assert!(!not_found.update_available);
        assert_eq!(not_found.status, UpdateStatus::NoReleases);
        assert!(!not_found.message.contains("Not Found"));

        let offline = evaluate_github_response("1.1.0", 0, "", fallback);
        assert!(!offline.update_available);
        assert_eq!(offline.status, UpdateStatus::Offline);
    }
}
