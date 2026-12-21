use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

const AUDIO_CMD_TIMEOUT: Duration = Duration::from_millis(1200);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioSink {
    pub id: String,
    pub name: String,
    pub description: String,
    pub is_default: bool,
    pub kind: String, // "speakers" | "headphones" | "hdmi" | "bluetooth" | "other"
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub available: bool,
    pub volume_percent: u32,
    pub muted: bool,
    pub default_sink_id: String,
    pub default_sink_name: String,
    pub sinks: Vec<AudioSink>,
}

impl AudioStatus {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            volume_percent: 0,
            muted: false,
            default_sink_id: String::new(),
            default_sink_name: String::new(),
            sinks: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
enum AudioBackend {
    Pactl(PathBuf),
    Wpctl(PathBuf),
    None,
}

fn find_in_path(binary: &str) -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in path_var.split(':') {
            let trimmed = dir.trim();
            if trimmed.is_empty() {
                continue;
            }
            let candidate = Path::new(trimmed).join(binary);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for fallback in ["/usr/bin", "/usr/local/bin", "/bin"] {
        let candidate = Path::new(fallback).join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn detect_audio_backend() -> &'static AudioBackend {
    static BACKEND: OnceLock<AudioBackend> = OnceLock::new();
    BACKEND.get_or_init(|| {
        if let Some(pactl) = find_in_path("pactl") {
            return AudioBackend::Pactl(pactl);
        }
        if let Some(wpctl) = find_in_path("wpctl") {
            return AudioBackend::Wpctl(wpctl);
        }
        AudioBackend::None
    })
}

fn run_command_with_timeout(
    bin: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<String, String> {
    let mut child = Command::new(bin)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar {}: {e}", bin.display()))?;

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

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err("Tiempo de espera agotado al consultar el audio.".to_string());
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Error esperando proceso de audio: {e}"));
            }
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();

    if !status.success() {
        let err_text = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        if err_text.is_empty() {
            return Err("El servicio de audio devolvió un error.".to_string());
        }
        return Err(err_text);
    }

    Ok(String::from_utf8_lossy(&stdout_bytes).into_owned())
}

pub(crate) fn classify_sink_kind(
    name: &str,
    description: &str,
    active_port: Option<&str>,
    bus: Option<&str>,
    icon_name: Option<&str>,
    form_factor: Option<&str>,
) -> &'static str {
    let mut combined = String::with_capacity(
        name.len()
            + description.len()
            + active_port.map_or(0, str::len)
            + bus.map_or(0, str::len)
            + icon_name.map_or(0, str::len)
            + form_factor.map_or(0, str::len)
            + 8,
    );
    combined.push_str(&name.to_ascii_lowercase());
    combined.push(' ');
    combined.push_str(&description.to_ascii_lowercase());
    if let Some(p) = active_port {
        combined.push(' ');
        combined.push_str(&p.to_ascii_lowercase());
    }
    if let Some(b) = bus {
        combined.push(' ');
        combined.push_str(&b.to_ascii_lowercase());
    }
    if let Some(ic) = icon_name {
        combined.push(' ');
        combined.push_str(&ic.to_ascii_lowercase());
    }
    if let Some(ff) = form_factor {
        combined.push(' ');
        combined.push_str(&ff.to_ascii_lowercase());
    }

    if combined.contains("bluez")
        || combined.contains("bluetooth")
        || combined.contains("a2dp")
        || combined.contains("handsfree")
        || combined.contains("hfp")
        || combined.contains("hsp")
    {
        return "bluetooth";
    }

    if let Some(p) = active_port {
        let port_l = p.to_ascii_lowercase();
        if port_l.contains("hdmi") || port_l.contains("displayport") {
            return "hdmi";
        }
        if (port_l.contains("headphone") || port_l.contains("headset"))
            && !port_l.contains("speaker")
        {
            return "headphones";
        }
        if (port_l.contains("speaker") || port_l.contains("altavoz"))
            && !port_l.contains("headphone")
        {
            return "speakers";
        }
    }

    let is_combo_speaker_headphones =
        combined.contains("speaker + headphones") || combined.contains("speakers + headphones");

    if !is_combo_speaker_headphones
        && (combined.contains("headphone")
            || combined.contains("headset")
            || combined.contains("auricular")
            || combined.contains("earbud")
            || combined.contains("airpod")
            || combined.contains("buds")
            || combined.contains("in-ear"))
    {
        return "headphones";
    }

    if combined.contains("hdmi")
        || combined.contains("displayport")
        || combined.contains("dp-")
        || combined.contains("digital-hdmi")
        || (combined.contains("digital")
            && (combined.contains("nvidia")
                || combined.contains("amd")
                || combined.contains("radeon")
                || combined.contains("gpu")))
    {
        return "hdmi";
    }

    if combined.contains("speaker")
        || combined.contains("altavoz")
        || combined.contains("analog-output")
        || combined.contains("analog stereo")
        || combined.contains("estéreo analógico")
        || combined.contains("built-in")
        || combined.contains("audio interno")
        || combined.contains("internal")
        || combined.contains("lineout")
        || combined.contains("line-out")
    {
        return "speakers";
    }

    "other"
}

fn is_ugly_controller_or_generic_sink(
    raw_desc_lower: &str,
    raw_name_lower: &str,
    bus: Option<&str>,
) -> bool {
    let controller_patterns = [
        "raptor lake",
        "alder lake",
        "tiger lake",
        "meteor lake",
        "arrow lake",
        "lunar lake",
        "ice lake",
        "comet lake",
        "coffee lake",
        "kaby lake",
        "skylake",
        "jasper lake",
        "elkhart lake",
        "cavs",
        "smart sound technology",
        "high definition audio",
        "hd audio controller",
        "built-in audio",
        "audio interno",
        "family 17h",
        "family 19h",
        "starship",
        "matisse",
        "renoir",
        "rembrandt",
        "phoenix",
        "hawk point",
        "strix",
        "ad10",
        "ga10",
        "tu10",
        "gb20",
        "navi ",
        "ellesmere",
        "baffin",
        "alc2",
        "alc8",
        "alc12",
        "nvidia hdmi",
        "amd hdmi",
        "radeon hdmi",
        "digital stereo (hdmi",
        "hdmi / displayport",
        "analog stereo",
        "estéreo analógico",
        "speaker + headphones",
        "speakers + headphones",
    ];

    if controller_patterns
        .iter()
        .any(|pat| raw_desc_lower.contains(pat))
    {
        return true;
    }

    if raw_name_lower.contains("pci-0000_")
        && matches!(bus, Some("pci") | None)
        && !raw_desc_lower.contains("usb")
    {
        return true;
    }

    false
}

fn is_generic_english_sink_label(raw_desc_lower: &str) -> Option<&'static str> {
    let normalized = raw_desc_lower
        .trim()
        .trim_end_matches(" output")
        .trim_end_matches(" sink")
        .trim();

    match normalized {
        "headphones"
        | "headphone"
        | "headset"
        | "wired headphones"
        | "analog headphones"
        | "built-in headphones"
        | "internal headphones"
        | "[out] headphones"
        | "analog-output-headphones" => Some("Auriculares"),
        "speaker"
        | "speakers"
        | "internal speaker"
        | "internal speakers"
        | "built-in speaker"
        | "built-in speakers"
        | "laptop speaker"
        | "laptop speakers"
        | "line out"
        | "line-out"
        | "lineout"
        | "analog output"
        | "built-in audio"
        | "audio interno"
        | "[out] speaker"
        | "analog-output-speaker" => Some("Altavoces"),
        "hdmi"
        | "hdmi audio"
        | "hdmi / displayport"
        | "displayport"
        | "digital output"
        | "digital stereo"
        | "spdif" => Some("Audio HDMI"),
        _ => None,
    }
}

pub(crate) fn clean_audio_device_name_with_context(
    raw_desc: &str,
    raw_name: &str,
    active_port: Option<&str>,
    bus: Option<&str>,
    kind: &str,
) -> String {
    let desc_trimmed = raw_desc.trim();
    let name_trimmed = raw_name.trim();
    let desc_lower = desc_trimmed.to_ascii_lowercase();
    let name_lower = name_trimmed.to_ascii_lowercase();
    let port_lower = active_port
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    // 1. Easy Effects siempre con nombre limpio unificado
    if desc_lower.contains("easy effects")
        || desc_lower.contains("easyeffects")
        || name_lower.contains("easyeffects")
        || name_lower.contains("easy_effects")
    {
        return "Easy Effects".to_string();
    }

    // 1b. Etiquetas genéricas en inglés (Headphones, Speakers, HDMI Output...) -> siempre en español
    if let Some(spanish_generic) = is_generic_english_sink_label(&desc_lower) {
        return spanish_generic.to_string();
    }

    let is_external_branded = matches!(bus, Some("bluetooth") | Some("usb"))
        || kind == "bluetooth"
        || name_lower.starts_with("bluez_")
        || name_lower.contains(".usb-");

    // 2. Controladoras PCI/ALSA/HDMI internas o técnicas → etiquetas limpias en español
    if !is_external_branded
        && is_ugly_controller_or_generic_sink(&desc_lower, &name_lower, bus)
    {
        if kind == "hdmi"
            || desc_lower.contains("hdmi")
            || desc_lower.contains("displayport")
            || desc_lower.contains("dp-")
            || port_lower.contains("hdmi")
            || port_lower.contains("displayport")
        {
            return "Audio HDMI".to_string();
        }

        if port_lower.contains("headphone")
            || port_lower.contains("headset")
            || port_lower.contains("auricular")
            || (desc_lower.contains("headphone") && !desc_lower.contains("speaker"))
            || kind == "headphones"
        {
            return "Auriculares".to_string();
        }

        return "Altavoces".to_string();
    }

    // 3. Dispositivos reales (Bluetooth, USB, DACs dedicados): conserva marca y modelo limpio
    let mut text = if !desc_trimmed.is_empty() {
        desc_trimmed.to_string()
    } else {
        name_trimmed.to_string()
    };
    if text.is_empty() {
        return "Salida de audio".to_string();
    }

    for prefix in [
        "alsa_output.",
        "bluez_output.",
        "bluez_sink.",
        "alsa_card.",
    ] {
        if let Some(stripped) = text.strip_prefix(prefix) {
            text = stripped.to_string();
        }
    }

    for suffix in [
        " Analog Stereo",
        " Estéreo analógico",
        " Digital Stereo (IEC958)",
        " Headset Head Unit",
        " A2DP Sink",
        " Handsfree",
        " Output",
        " Sink",
        " Pro",
    ] {
        if text.len() > suffix.len() + 3 {
            if let Some(stripped) = text.strip_suffix(suffix) {
                let trimmed = stripped.trim();
                if !trimmed.is_empty() {
                    text = trimmed.to_string();
                }
            }
        }
    }

    if !text.contains(' ') && text.contains('_') {
        text = text.replace('_', " ");
    }

    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        "Salida de audio".to_string()
    } else {
        cleaned
    }
}

#[cfg(test)]
pub(crate) fn clean_audio_device_name(raw_desc: &str, raw_name: &str) -> String {
    let kind = classify_sink_kind(raw_name, raw_desc, None, None, None, None);
    clean_audio_device_name_with_context(raw_desc, raw_name, None, None, kind)
}

struct ParsedSinkEntry {
    sink: AudioSink,
    volume: u32,
    muted: bool,
}

fn finalize_audio_status(
    raw_entries: Vec<ParsedSinkEntry>,
    default_vol_override: Option<u32>,
    default_mute_override: Option<bool>,
) -> AudioStatus {
    if raw_entries.is_empty() {
        return AudioStatus::unavailable();
    }

    let has_real_sink = raw_entries.iter().any(|e| {
        let id_l = e.sink.id.to_ascii_lowercase();
        let name_l = e.sink.name.to_ascii_lowercase();
        !id_l.contains("auto_null") && !name_l.contains("dummy output")
    });

    let mut deduped: Vec<ParsedSinkEntry> = Vec::with_capacity(raw_entries.len());
    for entry in raw_entries {
        if has_real_sink {
            let id_l = entry.sink.id.to_ascii_lowercase();
            let name_l = entry.sink.name.to_ascii_lowercase();
            if id_l.contains("auto_null") || name_l.contains("dummy output") {
                continue;
            }
        }

        let norm_name = entry.sink.name.to_ascii_lowercase();
        let existing_pos = deduped.iter().position(|existing| {
            existing.sink.id == entry.sink.id
                || (existing.sink.name.to_ascii_lowercase() == norm_name
                    && existing.sink.kind == entry.sink.kind)
        });

        match existing_pos {
            Some(idx) => {
                // Conserva siempre la entrada marcada como predeterminada si hay duplicados
                if entry.sink.is_default && !deduped[idx].sink.is_default {
                    deduped[idx] = entry;
                }
            }
            None => deduped.push(entry),
        }
    }

    if deduped.is_empty() {
        return AudioStatus::unavailable();
    }

    let active_idx = deduped
        .iter()
        .position(|e| e.sink.is_default)
        .unwrap_or(0);
    for (idx, entry) in deduped.iter_mut().enumerate() {
        entry.sink.is_default = idx == active_idx;
    }

    let volume_percent = default_vol_override
        .unwrap_or(deduped[active_idx].volume)
        .min(100);
    let muted = default_mute_override.unwrap_or(deduped[active_idx].muted);
    let default_sink_id = deduped[active_idx].sink.id.clone();
    let default_sink_name = deduped[active_idx].sink.name.clone();
    let sinks = deduped.into_iter().map(|e| e.sink).collect();

    AudioStatus {
        available: true,
        volume_percent,
        muted,
        default_sink_id,
        default_sink_name,
        sinks,
    }
}

fn parse_percent_str(raw: &str) -> Option<u32> {
    let digits: String = raw
        .trim()
        .trim_end_matches('%')
        .trim()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u32>().ok().map(|v| v.min(100))
}

fn parse_pactl_json_volume(vol_obj: Option<&Value>) -> Option<u32> {
    let map = vol_obj?.as_object()?;
    let mut sum = 0u64;
    let mut count = 0u64;
    for channel in map.values() {
        if let Some(pct_str) = channel.get("value_percent").and_then(Value::as_str) {
            if let Some(pct) = parse_percent_str(pct_str) {
                sum += u64::from(pct);
                count += 1;
            }
        }
    }
    if count > 0 {
        Some(((sum + count / 2) / count).min(100) as u32)
    } else {
        None
    }
}

pub(crate) fn parse_pactl_json_sinks(
    json_raw: &str,
    default_sink_name: &str,
) -> Result<AudioStatus, String> {
    let parsed: Value = serde_json::from_str(json_raw)
        .map_err(|e| format!("JSON de pactl inválido: {e}"))?;
    let arr = parsed
        .as_array()
        .ok_or_else(|| "Respuesta JSON de pactl sin lista de salidas.".to_string())?;

    if arr.is_empty() {
        return Ok(AudioStatus::unavailable());
    }

    let default_trimmed = default_sink_name.trim();
    let mut entries = Vec::with_capacity(arr.len());

    for item in arr {
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let raw_desc = item
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or(&name);
        let active_port = item.get("active_port").and_then(Value::as_str);
        let props = item.get("properties").and_then(Value::as_object);
        let bus = props
            .and_then(|p| p.get("device.bus"))
            .and_then(Value::as_str);
        let icon_name = props
            .and_then(|p| p.get("device.icon_name"))
            .and_then(Value::as_str);
        let form_factor = props
            .and_then(|p| p.get("device.form_factor"))
            .and_then(Value::as_str);

        let kind = classify_sink_kind(&name, raw_desc, active_port, bus, icon_name, form_factor);
        let friendly =
            clean_audio_device_name_with_context(raw_desc, &name, active_port, bus, kind);
        let is_default = !default_trimmed.is_empty() && name == default_trimmed;
        let vol = parse_pactl_json_volume(item.get("volume")).unwrap_or(0);
        let muted = item.get("mute").and_then(Value::as_bool).unwrap_or(false);

        entries.push(ParsedSinkEntry {
            sink: AudioSink {
                id: name,
                name: friendly.clone(),
                description: friendly,
                is_default,
                kind: kind.to_string(),
            },
            volume: vol,
            muted,
        });
    }

    Ok(finalize_audio_status(entries, None, None))
}

pub(crate) fn parse_pactl_volume_output(raw: &str) -> Option<u32> {
    let mut sum = 0u64;
    let mut count = 0u64;
    for token in raw.split_whitespace() {
        let cleaned = token.trim_end_matches(',');
        if cleaned.ends_with('%') {
            if let Some(pct) = parse_percent_str(cleaned) {
                sum += u64::from(pct);
                count += 1;
            }
        }
    }
    if count > 0 {
        Some(((sum + count / 2) / count).min(100) as u32)
    } else {
        None
    }
}

pub(crate) fn parse_pactl_mute_output(raw: &str) -> Option<bool> {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("yes") {
        Some(true)
    } else if lower.contains("no") {
        Some(false)
    } else {
        None
    }
}

pub(crate) fn parse_pactl_text_sinks(
    raw_list: &str,
    default_sink_name: &str,
    default_vol_override: Option<u32>,
    default_mute_override: Option<bool>,
) -> AudioStatus {
    let default_trimmed = default_sink_name.trim();
    let mut entries = Vec::new();

    for block in raw_list.split("Sink #").skip(1) {
        let mut name = String::new();
        let mut description = String::new();
        let mut active_port: Option<String> = None;
        let mut bus: Option<String> = None;
        let mut icon_name: Option<String> = None;
        let mut form_factor: Option<String> = None;
        let mut vol = 0u32;
        let mut muted = false;

        for raw_line in block.lines() {
            let line = raw_line.trim();
            if let Some(val) = line.strip_prefix("Name:") {
                name = val.trim().to_string();
            } else if let Some(val) = line.strip_prefix("Description:") {
                description = val.trim().to_string();
            } else if let Some(val) = line.strip_prefix("Mute:") {
                muted = val.trim().eq_ignore_ascii_case("yes");
            } else if let Some(val) = line.strip_prefix("Volume:") {
                if let Some(parsed) = parse_pactl_volume_output(val) {
                    vol = parsed;
                }
            } else if let Some(val) = line.strip_prefix("Active Port:") {
                active_port = Some(val.trim().to_string());
            } else if let Some(val) = line.strip_prefix("device.bus =") {
                bus = Some(val.trim().trim_matches('"').to_string());
            } else if let Some(val) = line.strip_prefix("device.icon_name =") {
                icon_name = Some(val.trim().trim_matches('"').to_string());
            } else if let Some(val) = line.strip_prefix("device.form_factor =") {
                form_factor = Some(val.trim().trim_matches('"').to_string());
            }
        }

        if name.is_empty() {
            continue;
        }
        let kind = classify_sink_kind(
            &name,
            &description,
            active_port.as_deref(),
            bus.as_deref(),
            icon_name.as_deref(),
            form_factor.as_deref(),
        );
        let friendly = clean_audio_device_name_with_context(
            &description,
            &name,
            active_port.as_deref(),
            bus.as_deref(),
            kind,
        );
        let is_default = !default_trimmed.is_empty() && name == default_trimmed;

        entries.push(ParsedSinkEntry {
            sink: AudioSink {
                id: name,
                name: friendly.clone(),
                description: friendly,
                is_default,
                kind: kind.to_string(),
            },
            volume: vol,
            muted,
        });
    }

    finalize_audio_status(entries, default_vol_override, default_mute_override)
}

pub(crate) fn parse_wpctl_volume(raw: &str) -> Option<(u32, bool)> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("Volume:")
        .or_else(|| trimmed.strip_prefix("volume:"))?
        .trim();
    let num_token = rest.split_whitespace().next()?;
    let float_val = num_token.parse::<f64>().ok()?;
    let pct = (float_val * 100.0).round().clamp(0.0, 100.0) as u32;
    let muted = rest.to_ascii_uppercase().contains("MUTED");
    Some((pct, muted))
}

pub(crate) fn parse_wpctl_status(
    status_raw: &str,
    default_volume_raw: Option<&str>,
) -> AudioStatus {
    let mut in_audio = false;
    let mut in_sinks = false;
    let mut entries = Vec::new();

    for raw_line in status_raw.lines() {
        let trimmed_end = raw_line.trim_end();
        let trimmed = trimmed_end.trim();

        if trimmed == "Audio" {
            in_audio = true;
            in_sinks = false;
            continue;
        }
        if in_audio && !trimmed.is_empty() && !trimmed_end.starts_with(' ') && !trimmed_end.starts_with('├') && !trimmed_end.starts_with('└') && !trimmed_end.starts_with('│') {
            // Siguiente sección de primer nivel (Video, Settings, ...)
            in_audio = false;
            in_sinks = false;
            continue;
        }
        if !in_audio {
            continue;
        }

        if trimmed.contains("Sinks:") {
            in_sinks = true;
            continue;
        }
        if in_sinks {
            // Fin del sub-bloque Sinks al encontrar otro encabezado o línea de separación vacía
            let stripped_tree = trimmed
                .trim_start_matches(['│', '├', '└', '─', ' ']);
            if stripped_tree.is_empty()
                || stripped_tree.ends_with(':')
                || stripped_tree.starts_with("Sources:")
                || stripped_tree.starts_with("Filters:")
                || stripped_tree.starts_with("Streams:")
                || stripped_tree.starts_with("Devices:")
            {
                in_sinks = false;
                continue;
            }

            let is_default = stripped_tree.starts_with('*');
            let body = stripped_tree.trim_start_matches('*').trim();
            let Some((id_part, rest)) = body.split_once('.') else {
                continue;
            };
            let id = id_part.trim();
            if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }

            let (desc_part, vol_bracket) = match rest.split_once("[vol:") {
                Some((d, v)) => (d.trim(), Some(v.trim_end_matches(']').trim())),
                None => (rest.trim(), None),
            };

            let mut vol = 0u32;
            let mut muted = false;
            if let Some(vb) = vol_bracket {
                if let Some(num_tok) = vb.split_whitespace().next() {
                    if let Ok(fv) = num_tok.parse::<f64>() {
                        vol = (fv * 100.0).round().clamp(0.0, 100.0) as u32;
                    }
                }
                muted = vb.to_ascii_uppercase().contains("MUTED");
            }

            let kind = classify_sink_kind(id, desc_part, None, None, None, None);
            let friendly = clean_audio_device_name_with_context(desc_part, id, None, None, kind);

            entries.push(ParsedSinkEntry {
                sink: AudioSink {
                    id: id.to_string(),
                    name: friendly.clone(),
                    description: friendly,
                    is_default,
                    kind: kind.to_string(),
                },
                volume: vol,
                muted,
            });
        }
    }

    let (vol_override, mute_override) = match default_volume_raw.and_then(parse_wpctl_volume) {
        Some((v, m)) => (Some(v), Some(m)),
        None => (None, None),
    };
    finalize_audio_status(entries, vol_override, mute_override)
}

fn validate_sink_id(sink_id: &str) -> Result<&str, String> {
    let trimmed = sink_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 256
        || trimmed.starts_with('-')
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Identificador de dispositivo de audio no válido.".to_string());
    }
    Ok(trimmed)
}

fn get_audio_status_blocking() -> AudioStatus {
    match detect_audio_backend() {
        AudioBackend::Pactl(bin) => {
            let default_sink = run_command_with_timeout(bin, &["get-default-sink"], AUDIO_CMD_TIMEOUT)
                .unwrap_or_default();

            if let Ok(json_out) =
                run_command_with_timeout(bin, &["-f", "json", "list", "sinks"], AUDIO_CMD_TIMEOUT)
            {
                if let Ok(status) = parse_pactl_json_sinks(&json_out, &default_sink) {
                    return status;
                }
            }

            let Ok(text_list) =
                run_command_with_timeout(bin, &["list", "sinks"], AUDIO_CMD_TIMEOUT)
            else {
                return AudioStatus::unavailable();
            };
            let vol_override = run_command_with_timeout(
                bin,
                &["get-sink-volume", "@DEFAULT_SINK@"],
                AUDIO_CMD_TIMEOUT,
            )
            .ok()
            .and_then(|s| parse_pactl_volume_output(&s));
            let mute_override = run_command_with_timeout(
                bin,
                &["get-sink-mute", "@DEFAULT_SINK@"],
                AUDIO_CMD_TIMEOUT,
            )
            .ok()
            .and_then(|s| parse_pactl_mute_output(&s));

            parse_pactl_text_sinks(&text_list, &default_sink, vol_override, mute_override)
        }
        AudioBackend::Wpctl(bin) => {
            let Ok(status_out) = run_command_with_timeout(bin, &["status"], AUDIO_CMD_TIMEOUT) else {
                return AudioStatus::unavailable();
            };
            let vol_out = run_command_with_timeout(
                bin,
                &["get-volume", "@DEFAULT_AUDIO_SINK@"],
                AUDIO_CMD_TIMEOUT,
            )
            .ok();
            parse_wpctl_status(&status_out, vol_out.as_deref())
        }
        AudioBackend::None => AudioStatus::unavailable(),
    }
}

fn set_audio_volume_blocking(percent: u32) -> Result<(), String> {
    let clamped = percent.min(100);
    let pct_arg = format!("{clamped}%");
    match detect_audio_backend() {
        AudioBackend::Pactl(bin) => {
            run_command_with_timeout(
                bin,
                &["set-sink-volume", "@DEFAULT_SINK@", &pct_arg],
                AUDIO_CMD_TIMEOUT,
            )?;
            Ok(())
        }
        AudioBackend::Wpctl(bin) => {
            run_command_with_timeout(
                bin,
                &["set-volume", "-l", "1.0", "@DEFAULT_AUDIO_SINK@", &pct_arg],
                AUDIO_CMD_TIMEOUT,
            )?;
            Ok(())
        }
        AudioBackend::None => Err("Control de audio no disponible en este sistema.".to_string()),
    }
}

fn toggle_audio_mute_blocking() -> Result<(), String> {
    match detect_audio_backend() {
        AudioBackend::Pactl(bin) => {
            run_command_with_timeout(
                bin,
                &["set-sink-mute", "@DEFAULT_SINK@", "toggle"],
                AUDIO_CMD_TIMEOUT,
            )?;
            Ok(())
        }
        AudioBackend::Wpctl(bin) => {
            run_command_with_timeout(
                bin,
                &["set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"],
                AUDIO_CMD_TIMEOUT,
            )?;
            Ok(())
        }
        AudioBackend::None => Err("Control de audio no disponible en este sistema.".to_string()),
    }
}

fn set_default_audio_sink_blocking(sink_id: &str) -> Result<(), String> {
    let clean_id = validate_sink_id(sink_id)?;
    match detect_audio_backend() {
        AudioBackend::Pactl(bin) => {
            run_command_with_timeout(bin, &["set-default-sink", clean_id], AUDIO_CMD_TIMEOUT)?;
            Ok(())
        }
        AudioBackend::Wpctl(bin) => {
            if !clean_id.bytes().all(|b| b.is_ascii_digit()) {
                return Err("Identificador de salida wpctl no válido.".to_string());
            }
            run_command_with_timeout(bin, &["set-default", clean_id], AUDIO_CMD_TIMEOUT)?;
            Ok(())
        }
        AudioBackend::None => Err("Control de audio no disponible en este sistema.".to_string()),
    }
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn get_audio_status() -> Result<AudioStatus, String> {
    tauri::async_runtime::spawn_blocking(get_audio_status_blocking)
        .await
        .map_err(|e| format!("Error consultando el estado de audio: {e}"))
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn get_audio_status() -> Result<AudioStatus, String> {
    Ok(AudioStatus::unavailable())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn set_audio_volume(percent: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_audio_volume_blocking(percent))
        .await
        .map_err(|e| format!("Error ajustando el volumen: {e}"))?
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn set_audio_volume(_percent: u32) -> Result<(), String> {
    Err("Control de audio disponible solo en Linux.".to_string())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn toggle_audio_mute() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(toggle_audio_mute_blocking)
        .await
        .map_err(|e| format!("Error cambiando silencio: {e}"))?
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn toggle_audio_mute() -> Result<(), String> {
    Err("Control de audio disponible solo en Linux.".to_string())
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn set_default_audio_sink(sink_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_default_audio_sink_blocking(&sink_id))
        .await
        .map_err(|e| format!("Error cambiando dispositivo de salida: {e}"))?
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub async fn set_default_audio_sink(_sink_id: String) -> Result<(), String> {
    Err("Control de audio disponible solo en Linux.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pactl_json_sinks_with_default_volume_and_kinds() {
        let json = r#"[
          {
            "index": 47,
            "name": "alsa_output.pci-0000_00_1f.3.analog-stereo",
            "description": "Built-in Audio Analog Stereo",
            "mute": false,
            "volume": {
              "front-left": { "value": 42598, "value_percent": "65%" },
              "front-right": { "value": 42598, "value_percent": "65%" }
            },
            "active_port": "analog-output-speaker",
            "properties": {
              "device.bus": "pci",
              "device.form_factor": "internal"
            }
          },
          {
            "index": 52,
            "name": "bluez_output.AA_BB_CC.a2dp-sink",
            "description": "Sony WH-1000XM5",
            "mute": true,
            "volume": {
              "front-left": { "value": 52428, "value_percent": "80%" },
              "front-right": { "value": 52428, "value_percent": "80%" }
            },
            "active_port": "headphone-output",
            "properties": {
              "device.bus": "bluetooth",
              "device.icon_name": "audio-headphones-bluetooth"
            }
          },
          {
            "index": 58,
            "name": "alsa_output.pci-0000_01_00.1.hdmi-stereo",
            "description": "GA106 High Definition Audio Controller Digital Stereo (HDMI)",
            "mute": false,
            "volume": {
              "front-left": { "value": 65536, "value_percent": "100%" }
            },
            "active_port": "hdmi-output-0",
            "properties": {
              "device.bus": "pci"
            }
          }
        ]"#;

        let status =
            parse_pactl_json_sinks(json, "bluez_output.AA_BB_CC.a2dp-sink\n").expect("parse json");
        assert!(status.available);
        assert_eq!(status.volume_percent, 80);
        assert!(status.muted);
        assert_eq!(status.default_sink_id, "bluez_output.AA_BB_CC.a2dp-sink");
        assert_eq!(status.default_sink_name, "Sony WH-1000XM5");
        assert_eq!(status.sinks.len(), 3);

        assert_eq!(status.sinks[0].name, "Altavoces");
        assert_eq!(status.sinks[0].kind, "speakers");
        assert!(!status.sinks[0].is_default);

        assert_eq!(status.sinks[1].name, "Sony WH-1000XM5");
        assert_eq!(status.sinks[1].kind, "bluetooth");
        assert!(status.sinks[1].is_default);

        assert_eq!(status.sinks[2].name, "Audio HDMI");
        assert_eq!(status.sinks[2].kind, "hdmi");
        assert!(!status.sinks[2].is_default);
    }

    #[test]
    fn deduplicates_identical_sinks_and_maps_ugly_pci_and_easy_effects_names() {
        let json = r#"[
          {
            "index": 40,
            "name": "easyeffects_sink",
            "description": "Easy Effects Sink",
            "mute": false,
            "volume": { "front-left": { "value_percent": "60%" } },
            "properties": {}
          },
          {
            "index": 41,
            "name": "easyeffects_sink_2",
            "description": "Easy Effects Sink",
            "mute": false,
            "volume": { "front-left": { "value_percent": "72%" } },
            "properties": {}
          },
          {
            "index": 45,
            "name": "alsa_output.pci-0000_00_1f.3-platform-skl_hda_dsp_generic.HiFi__Speaker__sink",
            "description": "Raptor Lake-P/U/H cAVS Speaker + Headphones",
            "mute": false,
            "volume": { "front-left": { "value_percent": "50%" } },
            "active_port": "[Out] Speaker",
            "properties": { "device.bus": "pci" }
          },
          {
            "index": 46,
            "name": "alsa_output.pci-0000_00_1f.3-platform-skl_hda_dsp_generic.HiFi__Headphones__sink",
            "description": "Raptor Lake-P/U/H cAVS Headphones",
            "mute": false,
            "volume": { "front-left": { "value_percent": "55%" } },
            "active_port": "[Out] Headphones",
            "properties": { "device.bus": "pci" }
          },
          {
            "index": 48,
            "name": "alsa_output.pci-0000_01_00.1.hdmi-stereo",
            "description": "AD107 High Definition Audio Controller Digital Stereo (HDMI)",
            "mute": false,
            "volume": { "front-left": { "value_percent": "100%" } },
            "active_port": "hdmi-output-0",
            "properties": { "device.bus": "pci" }
          },
          {
            "index": 49,
            "name": "alsa_output.pci-0000_01_00.1.hdmi-stereo-extra1",
            "description": "AD107 High Definition Audio Controller Digital Stereo (HDMI 2)",
            "mute": false,
            "volume": { "front-left": { "value_percent": "100%" } },
            "active_port": "hdmi-output-1",
            "properties": { "device.bus": "pci" }
          }
        ]"#;

        let status = parse_pactl_json_sinks(json, "easyeffects_sink_2").expect("parse json");
        assert!(status.available);
        assert_eq!(status.default_sink_id, "easyeffects_sink_2");
        assert_eq!(status.default_sink_name, "Easy Effects");
        assert_eq!(status.volume_percent, 72);

        let names: Vec<&str> = status.sinks.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["Easy Effects", "Altavoces", "Auriculares", "Audio HDMI"]);
        assert!(status.sinks[0].is_default);
        assert_eq!(clean_audio_device_name("Raptor Lake-P/U/H cAVS Speaker + Headphones", "pci-0000_00_1f.3"), "Altavoces");
        assert_eq!(clean_audio_device_name("AD107 High Definition Audio Controller Digital Stereo (HDMI)", "pci-0000_01_00.1"), "Audio HDMI");
    }

    #[test]
    fn parses_pactl_text_fallback_and_clamps_volume() {
        let text = "\
Sink #47
\tState: RUNNING
\tName: alsa_output.usb-HyperX_Cloud.analog-stereo
\tDescription: HyperX Cloud II Headset Analog Stereo
\tMute: no
\tVolume: front-left: 78643 / 120% / 4.75 dB,   front-right: 78643 / 120% / 4.75 dB
\tProperties:
\t\tdevice.bus = \"usb\"
\t\tdevice.form_factor = \"headset\"
\tActive Port: analog-output-headphones
";

        let status = parse_pactl_text_sinks(
            text,
            "alsa_output.usb-HyperX_Cloud.analog-stereo",
            None,
            None,
        );
        assert!(status.available);
        assert_eq!(status.volume_percent, 100);
        assert!(!status.muted);
        assert_eq!(status.sinks.len(), 1);
        assert_eq!(status.sinks[0].name, "HyperX Cloud II Headset");
        assert_eq!(status.sinks[0].kind, "headphones");
        assert!(status.sinks[0].is_default);
    }

    #[test]
    fn parses_wpctl_status_and_volume_fallback() {
        let status_txt = "\
PipeWire 'pipewire-0' [1.2.7, user@cachyos]
Audio
 ├─ Devices:
 │      44. Built-in Audio                      [alsa]
 ├─ Sinks:
 │  *   47. Raptor Lake-P/U/H cAVS Speaker + Headphones [vol: 0.52]
 │      53. Anker Soundcore Q30                 [vol: 0.75 MUTED]
 │      61. NVIDIA HDMI / DisplayPort 1 Output  [vol: 1.00]
 ├─ Sources:
 │  *   48. Built-in Audio Digital Microphone   [vol: 1.00]
Video
 ├─ Devices:
";

        let status = parse_wpctl_status(status_txt, Some("Volume: 0.52 [MUTED]"));
        assert!(status.available);
        assert_eq!(status.default_sink_id, "47");
        assert_eq!(status.volume_percent, 52);
        assert!(status.muted);
        assert_eq!(status.sinks.len(), 3);
        assert!(status.sinks[0].is_default);
        assert_eq!(status.sinks[1].id, "53");
        assert_eq!(status.sinks[1].name, "Anker Soundcore Q30");
        assert_eq!(status.sinks[2].kind, "hdmi");
    }

    #[test]
    fn maps_generic_english_sink_names_to_spanish_cleanly() {
        assert_eq!(clean_audio_device_name("Headphones", "47"), "Auriculares");
        assert_eq!(clean_audio_device_name("Speakers", "48"), "Altavoces");
        assert_eq!(clean_audio_device_name("Speaker", "49"), "Altavoces");
        assert_eq!(clean_audio_device_name("Internal Speakers", "50"), "Altavoces");
        assert_eq!(clean_audio_device_name("HDMI Output", "51"), "Audio HDMI");
        assert_eq!(
            clean_audio_device_name("Sony WH-1000XM5", "bluez_output.AA_BB"),
            "Sony WH-1000XM5"
        );
    }

    #[test]
    fn rejects_unsafe_sink_ids() {
        assert!(validate_sink_id("--help").is_err());
        assert!(validate_sink_id("").is_err());
        assert!(validate_sink_id("sink 1").is_err());
        assert!(validate_sink_id("alsa_output.pci-0000_00_1f.3.analog-stereo").is_ok());
        assert!(validate_sink_id("47").is_ok());
    }
}
