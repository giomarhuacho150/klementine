use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const WEB3FORMS_ENDPOINT: &str = "https://api.web3forms.com/submit";
const CURL_WALL_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackRequest {
    pub access_key: String,
    pub endpoint: Option<String>,
    pub category: String,
    pub message: String,
    pub reply_email: Option<String>,
    pub diagnostics: Option<String>,
    pub botcheck: bool,
    #[serde(default)]
    pub language: Option<String>,
}

fn is_english(lang: Option<&str>) -> bool {
    lang.is_some_and(|l| l.trim().to_ascii_lowercase().starts_with("en"))
}

#[derive(Debug, Serialize)]
struct Web3FormsPayload<'a> {
    access_key: &'a str,
    subject: String,
    from_name: &'static str,
    category: &'a str,
    message: String,
    botcheck: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    email: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    replyto: Option<&'a str>,
}

#[derive(Debug, Deserialize)]
struct Web3FormsResponse {
    success: Option<bool>,
    message: Option<String>,
}

pub fn validate_feedback_request(req: &FeedbackRequest) -> Result<(), String> {
    let en = is_english(req.language.as_deref());
    let key = req.access_key.trim();
    if key.len() < 16
        || key.len() > 128
        || !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(if en {
            "Invalid submission key.".to_string()
        } else {
            "Clave de envío no válida.".to_string()
        });
    }

    match req.category.trim() {
        "Problema"
        | "Sugerencia"
        | "Soporte de portátil"
        | "Fallo"
        | "Comentario"
        | "Issue"
        | "Suggestion"
        | "Laptop support" => {}
        _ => {
            return Err(if en {
                "Invalid message category.".to_string()
            } else {
                "Categoría de mensaje no válida.".to_string()
            })
        }
    }

    let msg = req.message.trim();
    if msg.len() < 5 {
        return Err(if en {
            "Please write at least 5 characters in your message.".to_string()
        } else {
            "Escribe al menos 5 caracteres en tu mensaje.".to_string()
        });
    }
    if msg.len() > 4000 {
        return Err(if en {
            "Message is too long (maximum 4000 characters).".to_string()
        } else {
            "El mensaje es demasiado largo (máximo 4000 caracteres).".to_string()
        });
    }

    if let Some(ref raw_email) = req.reply_email {
        let email = raw_email.trim();
        if !email.is_empty() {
            let valid = email.len() <= 254
                && !email.chars().any(|c| c.is_whitespace() || c.is_control())
                && email
                    .split_once('@')
                    .is_some_and(|(local, domain)| {
                        !local.is_empty()
                            && domain.contains('.')
                            && !domain.starts_with('.')
                            && !domain.ends_with('.')
                    });
            if !valid {
                return Err(if en {
                    "Your email address format does not look valid.".to_string()
                } else {
                    "El formato de tu correo electrónico no parece válido.".to_string()
                });
            }
        }
    }

    Ok(())
}

pub fn build_web3forms_json(req: &FeedbackRequest) -> Result<String, String> {
    let category = req.category.trim();
    let base_message = req.message.trim();
    let full_message = match req
        .diagnostics
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(diag) => format!("{base_message}\n\n--- Diagnóstico técnico adjunto ---\n{diag}"),
        None => base_message.to_string(),
    };

    let reply_email = req
        .reply_email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let payload = Web3FormsPayload {
        access_key: req.access_key.trim(),
        subject: format!("[Klementine] {category}"),
        from_name: "Klementine Desktop",
        category,
        message: full_message,
        botcheck: false,
        email: reply_email,
        replyto: reply_email,
    };

    serde_json::to_string(&payload)
        .map_err(|e| format!("No se pudo preparar el mensaje: {e}"))
}

fn resolve_feedback_endpoint(raw: Option<&str>, en: bool) -> Result<String, String> {
    let candidate = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(WEB3FORMS_ENDPOINT);

    if !candidate.starts_with("https://")
        || candidate.len() > 256
        || candidate.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(if en {
            "Invalid submission endpoint.".to_string()
        } else {
            "Endpoint de envío no válido.".to_string()
        });
    }
    Ok(candidate.to_string())
}

fn post_via_curl(endpoint: &str, json_body: &str, en: bool) -> Result<(), String> {
    let mut child = Command::new("curl")
        .args([
            "--silent",
            "--show-error",
            "--connect-timeout",
            "8",
            "--max-time",
            "15",
            "--request",
            "POST",
            "--header",
            "Content-Type: application/json",
            "--header",
            "Accept: application/json",
            "--data-binary",
            "@-",
            endpoint,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("CURL_UNAVAILABLE: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(json_body.as_bytes()).map_err(|e| {
            if en {
                format!("Could not prepare request body: {e}")
            } else {
                format!("No se pudo escribir el cuerpo de envío: {e}")
            }
        })?;
    }

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= CURL_WALL_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(if en {
                        "Connection timed out. Check your internet connection and try again."
                            .to_string()
                    } else {
                        "Tiempo de espera agotado. Comprueba tu conexión e inténtalo de nuevo."
                            .to_string()
                    });
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(if en {
                    format!("Error waiting for network response: {e}")
                } else {
                    format!("Error esperando respuesta de red: {e}")
                });
            }
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();

    if !status.success() {
        let code = status.code().unwrap_or(-1);
        if matches!(code, 6 | 7 | 28 | 35 | 56) {
            return Err(if en {
                "No internet connection or server unreachable. Check your network and try again."
                    .to_string()
            } else {
                "Sin conexión a internet o servidor inaccesible. Comprueba tu red e inténtalo de nuevo."
                    .to_string()
            });
        }
        let stderr = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        return Err(if stderr.is_empty() {
            if en {
                "Could not connect to the feedback service.".to_string()
            } else {
                "No se pudo conectar con el servicio de envío.".to_string()
            }
        } else if en {
            format!("Network error while sending: {stderr}")
        } else {
            format!("Error de red al enviar: {stderr}")
        });
    }

    let stdout = String::from_utf8_lossy(&stdout_bytes);
    if let Ok(parsed) = serde_json::from_str::<Web3FormsResponse>(&stdout) {
        if parsed.success == Some(true) {
            return Ok(());
        }
        return Err(parsed
            .message
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| {
                if en {
                    "The service rejected the submission. Please try again.".to_string()
                } else {
                    "El servicio rechazó el envío. Inténtalo de nuevo.".to_string()
                }
            }));
    }

    Err(if en {
        "Unexpected response from the mail server.".to_string()
    } else {
        "Respuesta inesperada del servidor de correo.".to_string()
    })
}

#[tauri::command]
pub async fn submit_feedback(request: FeedbackRequest) -> Result<(), String> {
    // Honeypot anti-spam: si el campo oculto fue marcado, ignorar silenciosamente
    if request.botcheck {
        return Ok(());
    }

    let en = is_english(request.language.as_deref());
    validate_feedback_request(&request)?;
    let endpoint = resolve_feedback_endpoint(request.endpoint.as_deref(), en)?;
    let body = build_web3forms_json(&request)?;

    tauri::async_runtime::spawn_blocking(move || post_via_curl(&endpoint, &body, en))
        .await
        .map_err(|e| {
            if en {
                format!("Internal error while sending feedback: {e}")
            } else {
                format!("Error interno al enviar sugerencia: {e}")
            }
        })?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_req() -> FeedbackRequest {
        FeedbackRequest {
            access_key: "d9034270-5349-4455-8ff0-b9c4936f68a0".to_string(),
            endpoint: None,
            category: "Sugerencia".to_string(),
            message: "Me gustaría poder exportar el diagnóstico en JSON.".to_string(),
            reply_email: Some("usuario@ejemplo.org".to_string()),
            diagnostics: Some("Distro: Linux\nKernel: 6.12".to_string()),
            botcheck: false,
            language: Some("es".to_string()),
        }
    }

    #[test]
    fn validates_valid_and_invalid_feedback_requests() {
        assert!(validate_feedback_request(&sample_req()).is_ok());

        for cat in [
            "Problema",
            "Sugerencia",
            "Soporte de portátil",
            "Issue",
            "Suggestion",
            "Laptop support",
        ] {
            let mut req = sample_req();
            req.category = cat.to_string();
            assert!(validate_feedback_request(&req).is_ok(), "category {cat}");
        }

        let mut short_msg = sample_req();
        short_msg.message = "hola".to_string();
        assert!(validate_feedback_request(&short_msg).is_err());

        let mut short_msg_en = sample_req();
        short_msg_en.message = "hi".to_string();
        short_msg_en.language = Some("en".to_string());
        let err_en = validate_feedback_request(&short_msg_en).unwrap_err();
        assert!(err_en.contains("at least 5 characters"));

        let mut bad_cat = sample_req();
        bad_cat.category = "Otro".to_string();
        assert!(validate_feedback_request(&bad_cat).is_err());

        let mut bad_email = sample_req();
        bad_email.reply_email = Some("correo-invalido".to_string());
        assert!(validate_feedback_request(&bad_email).is_err());

        let mut empty_email = sample_req();
        empty_email.reply_email = Some("   ".to_string());
        assert!(validate_feedback_request(&empty_email).is_ok());
    }

    #[test]
    fn builds_web3forms_payload_with_optional_diagnostics() {
        let json = build_web3forms_json(&sample_req()).expect("valid json");
        assert!(json.contains("[Klementine] Sugerencia"));
        assert!(json.contains("Diagnóstico técnico adjunto"));
        assert!(json.contains("usuario@ejemplo.org"));
        assert!(json.contains("\"botcheck\":false"));
    }
}
