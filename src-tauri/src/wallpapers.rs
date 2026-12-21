use serde::Serialize;
use std::fs;
use std::path::Path;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWallpaper {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DominantColorResult {
    pub rgb: Option<[u8; 3]>,
    pub secondary_rgb: Option<[u8; 3]>,
}

const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "avif", "gif", "bmp", "svg",
];

fn rgb_to_hsl_chroma(r: u8, g: u8, b: u8) -> (f64, f64, f64, f64) {
    let rn = f64::from(r) / 255.0;
    let gn = f64::from(g) / 255.0;
    let bn = f64::from(b) / 255.0;

    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let chroma = max - min;
    let l = (max + min) * 0.5;

    if chroma <= 1e-6 {
        return (0.0, 0.0, l, 0.0);
    }

    let s = if l > 0.5 {
        chroma / (2.0 - max - min)
    } else {
        chroma / (max + min)
    };

    let mut h = if (max - rn).abs() < 1e-9 {
        (gn - bn) / chroma + if gn < bn { 6.0 } else { 0.0 }
    } else if (max - gn).abs() < 1e-9 {
        (bn - rn) / chroma + 2.0
    } else {
        (rn - gn) / chroma + 4.0
    };

    h *= 60.0;
    if h < 0.0 {
        h += 360.0;
    }

    (h % 360.0, s, l, chroma)
}

fn circular_bin_distance(a: usize, b: usize, buckets: usize) -> usize {
    let diff = a.abs_diff(b);
    diff.min(buckets - diff)
}

/// Extracción ponderada por croma y saturación en 36 cubetas de matiz (10° c/u).
/// Prioriza píxeles bien saturados para evitar promedios apagados y detecta además
/// un color secundario fuerte (separado al menos 50°) si la imagen lo tiene.
/// Devuelve `(None, None)` en imágenes acromáticas / blanco y negro.
pub fn extract_dominant_and_secondary_from_pixels(
    pixels: &[u8],
    width: usize,
    height: usize,
    rowstride: usize,
    n_channels: usize,
    has_alpha: bool,
) -> (Option<[u8; 3]>, Option<[u8; 3]>) {
    if width == 0 || height == 0 || n_channels < 3 {
        return (None, None);
    }

    const BUCKETS: usize = 36;
    let mut bucket_weight = [0.0f64; BUCKETS];
    let mut bucket_r = [0.0f64; BUCKETS];
    let mut bucket_g = [0.0f64; BUCKETS];
    let mut bucket_b = [0.0f64; BUCKETS];

    let mut opaque_pixels = 0usize;
    let mut chromatic_pixels = 0usize;

    for y in 0..height {
        let row_start = y * rowstride;
        if row_start >= pixels.len() {
            break;
        }
        for x in 0..width {
            let idx = row_start + x * n_channels;
            if idx + 2 >= pixels.len() {
                break;
            }
            if has_alpha && n_channels >= 4 && idx + 3 < pixels.len() && pixels[idx + 3] < 128 {
                continue;
            }

            opaque_pixels += 1;

            let r = pixels[idx];
            let g = pixels[idx + 1];
            let b = pixels[idx + 2];

            let (h, s, l, chroma) = rgb_to_hsl_chroma(r, g, b);

            // Ignora casi negros, casi blancos y grises apagados
            if l < 0.08 || l > 0.92 || s < 0.16 || chroma < 0.07 {
                continue;
            }

            chromatic_pixels += 1;

            let midtone_bias = (1.0 - (l - 0.52).abs() * 1.15).clamp(0.18, 1.0);
            let sat_boost = 0.22 + s.powf(1.55);
            let weight = chroma.powf(2.1) * sat_boost * midtone_bias;
            let bin = ((h / (360.0 / BUCKETS as f64)).floor() as usize) % BUCKETS;

            bucket_weight[bin] += weight;
            bucket_r[bin] += f64::from(r) * weight;
            bucket_g[bin] += f64::from(g) * weight;
            bucket_b[bin] += f64::from(b) * weight;
        }
    }

    if opaque_pixels == 0 || chromatic_pixels == 0 {
        return (None, None);
    }

    let chromatic_ratio = chromatic_pixels as f64 / opaque_pixels as f64;
    if chromatic_ratio < 0.015 {
        return (None, None);
    }

    let mut scores = [0.0f64; BUCKETS];
    let mut best_bin = 0usize;
    let mut best_score = 0.0f64;
    for i in 0..BUCKETS {
        let prev = (i + BUCKETS - 1) % BUCKETS;
        let next = (i + 1) % BUCKETS;
        let score = bucket_weight[prev] * 0.22 + bucket_weight[i] + bucket_weight[next] * 0.22;
        scores[i] = score;
        if score > best_score {
            best_score = score;
            best_bin = i;
        }
    }

    if best_score <= 0.0 {
        return (None, None);
    }

    let resolve_bin = |center: usize| -> Option<[u8; 3]> {
        let prev = (center + BUCKETS - 1) % BUCKETS;
        let next = (center + 1) % BUCKETS;
        let total_w =
            bucket_weight[prev] * 0.22 + bucket_weight[center] + bucket_weight[next] * 0.22;
        if total_w <= 0.0 {
            return None;
        }
        let r = (bucket_r[prev] * 0.22 + bucket_r[center] + bucket_r[next] * 0.22) / total_w;
        let g = (bucket_g[prev] * 0.22 + bucket_g[center] + bucket_g[next] * 0.22) / total_w;
        let b = (bucket_b[prev] * 0.22 + bucket_b[center] + bucket_b[next] * 0.22) / total_w;
        Some([
            r.round().clamp(0.0, 255.0) as u8,
            g.round().clamp(0.0, 255.0) as u8,
            b.round().clamp(0.0, 255.0) as u8,
        ])
    };

    let primary = resolve_bin(best_bin);

    // Buscar un segundo pico fuerte separado al menos 50° (5 cubetas de 10°)
    let mut second_bin: Option<usize> = None;
    let mut second_score = 0.0f64;
    for (i, &score) in scores.iter().enumerate() {
        if circular_bin_distance(i, best_bin, BUCKETS) < 5 {
            continue;
        }
        if score > second_score {
            second_score = score;
            second_bin = Some(i);
        }
    }

    let secondary = second_bin
        .filter(|_| second_score >= best_score * 0.18)
        .and_then(resolve_bin);

    (primary, secondary)
}

#[cfg(test)]
pub fn extract_dominant_rgb_from_pixels(
    pixels: &[u8],
    width: usize,
    height: usize,
    rowstride: usize,
    n_channels: usize,
    has_alpha: bool,
) -> Option<[u8; 3]> {
    extract_dominant_and_secondary_from_pixels(
        pixels,
        width,
        height,
        rowstride,
        n_channels,
        has_alpha,
    )
    .0
}

#[cfg(target_os = "linux")]
fn decode_and_extract_colors(
    path: &Path,
) -> Result<(Option<[u8; 3]>, Option<[u8; 3]>), String> {
    let pixbuf = gtk::gdk_pixbuf::Pixbuf::from_file_at_scale(path, 64, 64, false)
        .map_err(|e| format!("No se pudo decodificar la imagen: {e}"))?;

    let width = pixbuf.width().max(0) as usize;
    let height = pixbuf.height().max(0) as usize;
    let rowstride = pixbuf.rowstride().max(0) as usize;
    let n_channels = pixbuf.n_channels().max(0) as usize;
    let has_alpha = pixbuf.has_alpha();
    let bytes = pixbuf.read_pixel_bytes();

    Ok(extract_dominant_and_secondary_from_pixels(
        bytes.as_ref(),
        width,
        height,
        rowstride,
        n_channels,
        has_alpha,
    ))
}

#[cfg(not(target_os = "linux"))]
fn decode_and_extract_colors(
    _path: &Path,
) -> Result<(Option<[u8; 3]>, Option<[u8; 3]>), String> {
    Err("Native pixbuf decoder only available on Linux".to_string())
}

fn extract_image_dominant_color_sync(path: &str) -> Result<DominantColorResult, String> {
    let img_path = Path::new(path);
    if !img_path.is_file() {
        return Err("El archivo de imagen no existe.".to_string());
    }
    let (rgb, secondary_rgb) = decode_and_extract_colors(img_path)?;
    Ok(DominantColorResult { rgb, secondary_rgb })
}

#[tauri::command]
pub async fn extract_image_dominant_color(path: String) -> Result<DominantColorResult, String> {
    tauri::async_runtime::spawn_blocking(move || extract_image_dominant_color_sync(&path))
        .await
        .map_err(|e| format!("Error al analizar la imagen: {e}"))?
}

pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(target_os = "linux")]
fn build_thumbnail_data_url_sync(path: &str) -> Result<String, String> {
    let img_path = Path::new(path);
    if !img_path.is_file() {
        return Err("El archivo de imagen no existe.".to_string());
    }
    let pixbuf = gtk::gdk_pixbuf::Pixbuf::from_file_at_scale(img_path, 192, 108, true)
        .map_err(|e| format!("No se pudo generar miniatura: {e}"))?;
    let bytes = pixbuf
        .save_to_bufferv("jpeg", &[("quality", "76")])
        .map_err(|e| format!("No se pudo codificar miniatura: {e}"))?;
    Ok(format!("data:image/jpeg;base64,{}", encode_base64(&bytes)))
}

#[cfg(not(target_os = "linux"))]
fn build_thumbnail_data_url_sync(_path: &str) -> Result<String, String> {
    Err("Miniaturas nativas disponibles solo en Linux.".to_string())
}

#[tauri::command]
pub async fn get_wallpaper_thumbnail(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || build_thumbnail_data_url_sync(&path))
        .await
        .map_err(|e| format!("Error generando miniatura: {e}"))?
}

#[tauri::command]
pub async fn list_local_images(
    folder_path: String,
    app: AppHandle,
) -> Result<Vec<LocalWallpaper>, String> {
    let dir_check = Path::new(&folder_path);
    if !dir_check.exists() || !dir_check.is_dir() {
        return Err("La ruta seleccionada no es una carpeta válida.".to_string());
    }

    // Explicitly register selected folder in Tauri's runtime asset protocol scope
    let _ = app.asset_protocol_scope().allow_directory(dir_check, false);

    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&folder_path);
        let entries = fs::read_dir(dir)
            .map_err(|e| format!("No se pudo leer la carpeta seleccionada: {e}"))?;

        let mut images: Vec<LocalWallpaper> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if !path.is_file() {
                    return None;
                }
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())?;
                if !IMAGE_EXTENSIONS.contains(&ext.as_str()) {
                    return None;
                }
                let name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Imagen")
                    .to_string();
                let full_path = path.to_string_lossy().into_owned();
                Some(LocalWallpaper {
                    name,
                    path: full_path,
                })
            })
            .collect();

        images.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(images)
    })
    .await
    .map_err(|e| format!("Error leyendo la carpeta de fondos: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_dominant_violet_over_dark_gray_background() {
        // 10x10 RGBA buffer: 70% dark gray background + 30% violet subject
        let mut pixels = Vec::with_capacity(10 * 10 * 4);
        for i in 0..100 {
            if i < 70 {
                pixels.extend_from_slice(&[28, 28, 30, 255]);
            } else {
                pixels.extend_from_slice(&[148, 86, 214, 255]);
            }
        }
        let dominant = extract_dominant_rgb_from_pixels(&pixels, 10, 10, 40, 4, true)
            .expect("should detect violet");
        let (h, s, _, _) = rgb_to_hsl_chroma(dominant[0], dominant[1], dominant[2]);
        assert!((255.0..=285.0).contains(&h), "expected violet hue, got {h}");
        assert!(s > 0.4, "expected chromatic violet, got sat {s}");
    }

    #[test]
    fn returns_none_for_grayscale_image() {
        let mut pixels = Vec::with_capacity(10 * 10 * 3);
        for i in 0..100 {
            let v = ((i * 2) % 255) as u8;
            pixels.extend_from_slice(&[v, v, v]);
        }
        let dominant = extract_dominant_rgb_from_pixels(&pixels, 10, 10, 30, 3, false);
        assert_eq!(dominant, None);
    }

    #[test]
    fn distinguishes_green_from_violet() {
        let mut green_pixels = Vec::with_capacity(16 * 3);
        for _ in 0..16 {
            green_pixels.extend_from_slice(&[54, 178, 124]);
        }
        let green = extract_dominant_rgb_from_pixels(&green_pixels, 4, 4, 12, 3, false)
            .expect("should detect green");
        let (h, _, _, _) = rgb_to_hsl_chroma(green[0], green[1], green[2]);
        assert!((140.0..=165.0).contains(&h), "expected emerald green hue, got {h}");
    }

    #[test]
    fn detects_strong_secondary_color_in_dual_tone_image() {
        let mut pixels = Vec::with_capacity(100 * 3);
        for i in 0..100 {
            if i < 65 {
                pixels.extend_from_slice(&[240, 124, 34]); // vivid orange
            } else {
                pixels.extend_from_slice(&[24, 152, 232]); // vivid cyan-blue
            }
        }
        let (primary, secondary) =
            extract_dominant_and_secondary_from_pixels(&pixels, 10, 10, 30, 3, false);
        let p = primary.expect("should detect primary orange");
        let s = secondary.expect("should detect secondary cyan-blue");
        let (hp, _, _, _) = rgb_to_hsl_chroma(p[0], p[1], p[2]);
        let (hs, _, _, _) = rgb_to_hsl_chroma(s[0], s[1], s[2]);
        assert!((15.0..=40.0).contains(&hp), "expected orange primary hue, got {hp}");
        assert!((190.0..=220.0).contains(&hs), "expected cyan-blue secondary hue, got {hs}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn decodes_local_image_files_via_gdk_pixbuf() {
        let dir = std::env::temp_dir().join("klementine_test_adaptive_colors");
        let _ = fs::create_dir_all(&dir);

        let write_ppm = |name: &str, rgb: [u8; 3]| -> std::path::PathBuf {
            let p = dir.join(name);
            let mut buf = b"P6\n8 8\n255\n".to_vec();
            for _ in 0..64 {
                buf.extend_from_slice(&rgb);
            }
            fs::write(&p, buf).expect("write test ppm");
            p
        };

        let violet_path = write_ppm("violet.ppm", [138, 72, 212]);
        let green_path = write_ppm("green.ppm", [42, 168, 128]);
        let bw_path = write_ppm("bw.ppm", [110, 110, 110]);

        let violet = extract_image_dominant_color_sync(&violet_path.to_string_lossy())
            .expect("decode violet")
            .rgb
            .expect("violet rgb");
        let (hv, _, _, _) = rgb_to_hsl_chroma(violet[0], violet[1], violet[2]);
        assert!((255.0..=285.0).contains(&hv), "expected violet hue, got {hv}");

        let green = extract_image_dominant_color_sync(&green_path.to_string_lossy())
            .expect("decode green")
            .rgb
            .expect("green rgb");
        let (hg, _, _, _) = rgb_to_hsl_chroma(green[0], green[1], green[2]);
        assert!((145.0..=175.0).contains(&hg), "expected green-teal hue, got {hg}");

        let bw = extract_image_dominant_color_sync(&bw_path.to_string_lossy())
            .expect("decode bw")
            .rgb;
        assert_eq!(bw, None, "B&W image must fall back to neutral charcoal");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn encodes_base64_correctly() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"Klementine"), "S2xlbWVudGluZQ==");
    }
}
