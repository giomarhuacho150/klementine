import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type {
  AppearanceMode,
  SurfaceStyle,
  WallpaperSlide,
} from "../types/system";
import {
  setWallpaperAspectRatio,
  syncAllGlassSurfaces,
  syncViewportGlassVars,
} from "../utils/glassSync";

type Rgb = [number, number, number];

interface ExtractedColors {
  primary: Rgb | null;
}

interface DominantColorResult {
  rgb: Rgb | null;
}

const ACCENT_VAR_KEYS = [
  "--km-accent",
  "--km-accent-hover",
  "--km-accent-soft",
  "--km-accent-border",
  "--km-accent-fg",
  "--km-accent-text",
  "--km-control-border",
] as const;

const SURFACE_VAR_KEYS = [
  "--km-glass-tint",
  "--km-glass-tint-hover",
  "--km-glass-pill-tint",
  "--km-glass-pill-tint-hover",
  "--km-glass-sheen",
  "--km-glass-border-tint",
  "--km-glass-modal-bg",
  "--km-glass-sidebar-bg",
  "--km-pill-surface",
  "--km-pill-drawer-surface",
  "--km-floating-menu-bg",
] as const;

const MAX_CACHE_ENTRIES = 12;
const extractedCache = new Map<string, ExtractedColors>();

let currentBlurredKey: string | null = null;
let currentBlurredUrl: string | null = null;
let currentBlurredAspect = 16 / 9;
let currentWallpaperBrightness = 0.42;

function setBoundedCache<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rgbToHslChroma(
  r: number,
  g: number,
  b: number,
): [number, number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const chroma = max - min;
  const l = (max + min) / 2;

  if (chroma <= 1e-6) return [0, 0, l, 0];

  const s = l > 0.5 ? chroma / (2 - max - min) : chroma / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / chroma + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / chroma + 2;
  else h = (rn - gn) / chroma + 4;

  return [(h * 60 + 360) % 360, s, l, chroma];
}

function hslStr(h: number, sPct: number, lPct: number): string {
  return `hsl(${Math.round(((h % 360) + 360) % 360)}, ${Math.round(sPct)}%, ${Math.round(lPct)}%)`;
}

function hslaStr(h: number, sPct: number, lPct: number, alpha: number): string {
  return `hsla(${Math.round(((h % 360) + 360) % 360)}, ${Math.round(sPct)}%, ${Math.round(lPct)}%, ${Number(alpha.toFixed(3))})`;
}

function extractDominantFromPixels(data: Uint8ClampedArray): ExtractedColors {
  const BUCKETS = 36;
  const w = new Float64Array(BUCKETS);
  const br = new Float64Array(BUCKETS);
  const bg = new Float64Array(BUCKETS);
  const bb = new Float64Array(BUCKETS);
  let total = 0;
  let chromatic = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    total += 1;
    const [h, s, l, chroma] = rgbToHslChroma(data[i], data[i + 1], data[i + 2]);
    if (l < 0.08 || l > 0.92 || s < 0.16 || chroma < 0.07) continue;
    chromatic += 1;
    const mid = clamp(1 - Math.abs(l - 0.52) * 1.15, 0.18, 1);
    const weight = Math.pow(chroma, 2.0) * (0.24 + Math.pow(s, 1.5)) * mid;
    const bin = Math.floor(h / (360 / BUCKETS)) % BUCKETS;
    w[bin] += weight;
    br[bin] += data[i] * weight;
    bg[bin] += data[i + 1] * weight;
    bb[bin] += data[i + 2] * weight;
  }

  if (total === 0 || chromatic / total < 0.015) return { primary: null };

  let best = 0;
  let bestScore = 0;
  for (let i = 0; i < BUCKETS; i++) {
    const prev = (i + BUCKETS - 1) % BUCKETS;
    const next = (i + 1) % BUCKETS;
    const score = w[prev] * 0.22 + w[i] + w[next] * 0.22;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }

  if (bestScore <= 0) return { primary: null };
  const prev = (best + BUCKETS - 1) % BUCKETS;
  const next = (best + 1) % BUCKETS;
  const sumW = w[prev] * 0.22 + w[best] + w[next] * 0.22;
  return {
    primary: [
      Math.round(
        clamp((br[prev] * 0.22 + br[best] + br[next] * 0.22) / sumW, 0, 255),
      ),
      Math.round(
        clamp((bg[prev] * 0.22 + bg[best] + bg[next] * 0.22) / sumW, 0, 255),
      ),
      Math.round(
        clamp((bb[prev] * 0.22 + bb[best] + bb[next] * 0.22) / sumW, 0, 255),
      ),
    ],
  };
}

async function decodeScaledBitmap(
  blob: Blob,
  width: number,
  height: number,
): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: "medium",
    });
  } catch {
    return await createImageBitmap(blob);
  }
}

async function sampleSlideColor(
  slide: WallpaperSlide,
): Promise<ExtractedColors> {
  if (
    slide.localPath &&
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window
  ) {
    try {
      const res = await invoke<DominantColorResult>(
        "extract_image_dominant_color",
        { path: slide.localPath },
      );
      return { primary: res.rgb ?? null };
    } catch {
      // Fallback en navegador
    }
  }

  let canvas: HTMLCanvasElement | null = null;
  try {
    const res = await fetch(slide.src);
    if (res.ok) {
      const blob = await res.blob();
      const bitmap = await decodeScaledBitmap(blob, 64, 64);
      try {
        canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, 64, 64);
          return extractDominantFromPixels(ctx.getImageData(0, 0, 64, 64).data);
        }
      } finally {
        bitmap.close();
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
          canvas = null;
        }
      }
    }
  } catch {
    // Fallback por defecto
  }

  return { primary: null };
}

/**
 * Desenfoque separable suave (3 pasadas de box-blur) ejecutado UNA SOLA VEZ
 * por fondo en un canvas temporal (~360×202), evitando `backdrop-filter` vivo.
 */
function boxBlurRgba(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
) {
  const tmp = new Uint8ClampedArray(src.length);
  const span = radius * 2 + 1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const sx = clamp(dx, 0, width - 1);
      const idx = rowOffset + sx * 4;
      r += src[idx];
      g += src[idx + 1];
      b += src[idx + 2];
    }
    for (let x = 0; x < width; x++) {
      const outIdx = rowOffset + x * 4;
      tmp[outIdx] = (r / span) | 0;
      tmp[outIdx + 1] = (g / span) | 0;
      tmp[outIdx + 2] = (b / span) | 0;
      tmp[outIdx + 3] = 255;

      const removeX = clamp(x - radius, 0, width - 1);
      const addX = clamp(x + radius + 1, 0, width - 1);
      const remIdx = rowOffset + removeX * 4;
      const addIdx = rowOffset + addX * 4;
      r += src[addIdx] - src[remIdx];
      g += src[addIdx + 1] - src[remIdx + 1];
      b += src[addIdx + 2] - src[remIdx + 2];
    }
  }

  for (let x = 0; x < width; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      const sy = clamp(dy, 0, height - 1);
      const idx = (sy * width + x) * 4;
      r += tmp[idx];
      g += tmp[idx + 1];
      b += tmp[idx + 2];
    }
    for (let y = 0; y < height; y++) {
      const outIdx = (y * width + x) * 4;
      dst[outIdx] = (r / span) | 0;
      dst[outIdx + 1] = (g / span) | 0;
      dst[outIdx + 2] = (b / span) | 0;
      dst[outIdx + 3] = 255;

      const removeY = clamp(y - radius, 0, height - 1);
      const addY = clamp(y + radius + 1, 0, height - 1);
      const remIdx = (removeY * width + x) * 4;
      const addIdx = (addY * width + x) * 4;
      r += tmp[addIdx] - tmp[remIdx];
      g += tmp[addIdx + 1] - tmp[remIdx + 1];
      b += tmp[addIdx + 2] - tmp[remIdx + 2];
    }
  }
}

function boostSaturationInPlace(data: Uint8ClampedArray, factor: number) {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    data[i] = clamp(Math.round(lum + (r - lum) * factor), 0, 255);
    data[i + 1] = clamp(Math.round(lum + (g - lum) * factor), 0, 255);
    data[i + 2] = clamp(Math.round(lum + (b - lum) * factor), 0, 255);
  }
}

interface PreblurredWallpaperResult {
  dataUrl: string;
  aspect: number;
  brightness: number;
}

/**
 * Estima la luminosidad relevante del fondo (media + percentil alto de zonas claras)
 * para elevar automáticamente el suelo de contraste sobre fondos cian/blancos brillantes.
 */
function estimateWallpaperBrightness(data: Uint8ClampedArray): number {
  const hist = new Uint32Array(32);
  let count = 0;
  let sumLum = 0;

  for (let i = 0; i < data.length; i += 16) {
    const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    sumLum += lum;
    const bin = Math.min(31, Math.max(0, Math.floor(lum * 32)));
    hist[bin] += 1;
    count += 1;
  }

  if (count === 0) return 0.42;
  const avg = sumLum / count;
  const targetP85 = Math.floor(count * 0.85);
  let acc = 0;
  let p85 = avg;
  for (let b = 0; b < 32; b++) {
    acc += hist[b];
    if (acc >= targetP85) {
      p85 = (b + 0.5) / 32;
      break;
    }
  }
  return clamp(avg * 0.45 + p85 * 0.55, 0, 1);
}

async function renderPreblurredWallpaperDataUrl(
  slide: WallpaperSlide,
): Promise<PreblurredWallpaperResult | null> {
  let canvas: HTMLCanvasElement | null = null;
  try {
    const res = await fetch(slide.src);
    if (!res.ok) return null;
    const blob = await res.blob();
    const rawBitmap = await createImageBitmap(blob);
    const naturalW = Math.max(1, rawBitmap.width);
    const naturalH = Math.max(1, rawBitmap.height);
    const aspect = naturalW / naturalH;

    const targetW = aspect >= 1 ? 360 : Math.max(180, Math.round(280 * aspect));
    const targetH = Math.max(
      140,
      Math.min(360, Math.round(targetW / aspect)),
    );

    try {
      canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(rawBitmap, 0, 0, targetW, targetH);

      const imgData = ctx.getImageData(0, 0, targetW, targetH);
      const brightness = estimateWallpaperBrightness(imgData.data);
      const bufA = new Uint8ClampedArray(imgData.data);
      const bufB = new Uint8ClampedArray(imgData.data.length);

      boxBlurRgba(bufA, bufB, targetW, targetH, 12);
      boxBlurRgba(bufB, bufA, targetW, targetH, 10);
      boxBlurRgba(bufA, imgData.data, targetW, targetH, 8);
      boostSaturationInPlace(imgData.data, 1.24);

      ctx.putImageData(imgData, 0, 0);
      return {
        dataUrl: canvas.toDataURL("image/jpeg", 0.82),
        aspect,
        brightness,
      };
    } finally {
      rawBitmap.close();
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
        canvas = null;
      }
    }
  } catch {
    return null;
  }
}

function applyThemeSurfaces(params: {
  appearanceMode: AppearanceMode;
  surfaceStyle: SurfaceStyle;
  glassOpacity: number;
  ambientTint: number;
  borderGlow: boolean;
  colors: ExtractedColors;
  wallpaperBrightness: number;
}) {
  const {
    appearanceMode,
    surfaceStyle,
    glassOpacity,
    ambientTint,
    borderGlow,
    colors,
    wallpaperBrightness,
  } = params;
  const style = document.documentElement.style;

  const op = clamp(glassOpacity, 25, 90) / 100;
  const tint = clamp(ambientTint, 0, 100) / 100;
  const dominant = colors.primary;

  let h = 215;
  let rawS = 0;
  if (dominant) {
    const [dh, ds] = rgbToHslChroma(dominant[0], dominant[1], dominant[2]);
    h = dh;
    rawS = ds;
  }
  const hasChromatic = Boolean(dominant && rawS >= 0.14);
  const satFactor = hasChromatic ? clamp((rawS - 0.14) / 0.56, 0, 1) : 0;

  // 1. Acento dinámico solo en tema Adaptativo con fondo cromático y tinte > 0
  if (appearanceMode === "adaptive" && hasChromatic && tint > 0.02) {
    const accentS = clamp(28 + tint * (34 + satFactor * 24), 28, 84);
    const accentL = 73;
    const softAlpha = Number((0.15 + tint * 0.09).toFixed(3));
    const borderAlpha = Number((0.35 + tint * 0.19).toFixed(3));

    style.setProperty("--km-accent", hslStr(h, accentS, accentL));
    style.setProperty(
      "--km-accent-hover",
      hslStr(h, accentS, clamp(accentL + 6, 70, 86)),
    );
    style.setProperty(
      "--km-accent-soft",
      hslaStr(h, accentS, accentL, softAlpha),
    );
    style.setProperty(
      "--km-accent-border",
      hslaStr(h, accentS, clamp(accentL + 5, 70, 88), borderAlpha),
    );
    style.setProperty("--km-accent-fg", hslStr(h, 36, 10));
    style.setProperty("--km-accent-text", hslStr(h, Math.min(60, accentS), 95));
    style.setProperty(
      "--km-control-border",
      hslaStr(h, accentS, clamp(accentL + 5, 70, 88), borderAlpha),
    );
  } else {
    for (const key of ACCENT_VAR_KEYS) {
      style.removeProperty(key);
    }
  }

  // 2. Superficies de cristal/ahumado/mate (suaves en tiempo real, 0% blur vivo)
  if (appearanceMode === "light") {
    // Suelo de contraste elevado para texto oscuro nítido incluso sobre zonas oscuras/marrones del fondo
    const darkBgBoost = clamp((0.65 - wallpaperBrightness) * 0.28, 0, 0.16);
    const lightOp = clamp(op * 0.42 + 0.54 + darkBgBoost, 0.72, 0.96);
    const topAlpha = clamp(lightOp, 0.72, 0.95);
    const botAlpha = clamp(lightOp + 0.06, 0.78, 0.98);
    const hoverTop = clamp(topAlpha + 0.04, 0.76, 0.98);
    const hoverBot = clamp(botAlpha + 0.03, 0.81, 0.99);
    const pillTop = clamp(lightOp + 0.05, 0.78, 0.97);
    const pillBot = clamp(lightOp + 0.09, 0.84, 0.99);
    const modalAlpha = clamp(Math.max(0.94, lightOp + 0.08), 0.94, 0.99);

    const tintS = hasChromatic
      ? tint * clamp(20 + satFactor * 22, 18, 42)
      : 14;
    const topL =
      surfaceStyle === "crystal" ? 98.5 : surfaceStyle === "matte" ? 97 : 96.5;
    const botL =
      surfaceStyle === "crystal" ? 93.5 : surfaceStyle === "matte" ? 92.5 : 90.5;
    const sheenAlpha = !borderGlow
      ? 0
      : surfaceStyle === "crystal"
        ? 0.58
        : surfaceStyle === "matte"
          ? 0.2
          : 0.42;

    style.setProperty(
      "--km-glass-tint",
      `linear-gradient(155deg, ${hslaStr(h, tintS, topL, topAlpha)} 0%, ${hslaStr(h, Math.max(8, tintS * 0.85), botL, botAlpha)} 100%)`,
    );
    style.setProperty(
      "--km-glass-tint-hover",
      `linear-gradient(155deg, ${hslaStr(h, tintS, Math.min(99.5, topL + 1.2), hoverTop)} 0%, ${hslaStr(h, Math.max(8, tintS * 0.85), Math.min(96, botL + 2), hoverBot)} 100%)`,
    );
    style.setProperty(
      "--km-glass-pill-tint",
      `linear-gradient(180deg, ${hslaStr(h, tintS, topL, pillTop)} 0%, ${hslaStr(h, Math.max(8, tintS * 0.85), botL + 1, pillBot)} 100%)`,
    );
    style.setProperty(
      "--km-glass-pill-tint-hover",
      `linear-gradient(180deg, ${hslaStr(h, tintS, 99.5, clamp(pillTop + 0.06, 0.66, 0.99))} 0%, ${hslaStr(h, Math.max(8, tintS * 0.85), botL + 2.5, clamp(pillBot + 0.04, 0.72, 0.99))} 100%)`,
    );
    style.setProperty(
      "--km-glass-sheen",
      sheenAlpha > 0
        ? `linear-gradient(145deg, rgba(255, 255, 255, ${sheenAlpha}) 0%, rgba(255, 255, 255, ${(sheenAlpha * 0.28).toFixed(3)}) 40%, rgba(255, 255, 255, 0) 68%)`
        : "none",
    );
    style.setProperty(
      "--km-glass-border-tint",
      hasChromatic && tint > 0.12
        ? hslaStr(h, Math.min(34, tintS + 8), 24, borderGlow ? 0.18 : 0.14)
        : `rgba(15, 23, 42, ${borderGlow ? 0.16 : 0.13})`,
    );
    style.setProperty(
      "--km-glass-modal-bg",
      `linear-gradient(160deg, ${hslaStr(h, Math.min(22, tintS * 0.55), 98.5, modalAlpha)} 0%, ${hslaStr(h, Math.min(20, tintS * 0.45), 94.5, clamp(modalAlpha + 0.015, 0.95, 0.99))} 100%)`,
    );
    style.setProperty(
      "--km-glass-sidebar-bg",
      `linear-gradient(180deg, ${hslaStr(h, Math.min(24, tintS * 0.6), 95, 0.82)} 0%, ${hslaStr(h, Math.min(22, tintS * 0.5), 91.5, 0.88)} 100%)`,
    );
    style.setProperty(
      "--km-pill-surface",
      `linear-gradient(180deg, ${hslaStr(h, Math.min(24, tintS * 0.65), 98.5, 0.94)} 0%, ${hslaStr(h, Math.min(20, tintS * 0.55), 93.5, 0.95)} 100%)`,
    );
    style.setProperty(
      "--km-pill-drawer-surface",
      `linear-gradient(180deg, ${hslaStr(h, Math.min(20, tintS * 0.55), 98, 0.97)} 0%, ${hslaStr(h, Math.min(18, tintS * 0.5), 94, 0.98)} 100%)`,
    );
    style.setProperty(
      "--km-floating-menu-bg",
      `linear-gradient(165deg, ${hslaStr(h, Math.min(22, tintS * 0.55), 98.5, 0.97)} 0%, ${hslaStr(h, Math.min(18, tintS * 0.45), 94, 0.98)} 100%)`,
    );
    return;
  }

  // Oscuro y Adaptativo — con suelo de contraste dinámico sobre fondos claros/cian
  const isAdaptive = appearanceMode === "adaptive";
  const brightFloorBoost = clamp((wallpaperBrightness - 0.42) * 0.36, 0, 0.22);
  const minReadableTop = 0.35 + brightFloorBoost;
  const minReadableBot = 0.45 + brightFloorBoost;

  const topAlpha = clamp(Math.max(op - 0.04, minReadableTop), 0.35, 0.92);
  const botAlpha = clamp(Math.max(op + 0.07, minReadableBot), 0.45, 0.96);
  const hoverTop = clamp(topAlpha + 0.06, 0.41, 0.96);
  const hoverBot = clamp(botAlpha + 0.04, 0.49, 0.98);
  const pillTop = clamp(Math.max(op + 0.03, minReadableTop + 0.04), 0.39, 0.95);
  const pillBot = clamp(Math.max(op + 0.1, minReadableBot + 0.05), 0.50, 0.97);
  const modalAlpha = clamp(Math.max(0.88, op + 0.28), 0.88, 0.97);

  const maxTintS = isAdaptive
    ? clamp(34 + satFactor * 24, 30, 58)
    : clamp(18 + satFactor * 14, 16, 32);
  const tintS = hasChromatic ? Math.max(8, tint * maxTintS) : 14;
  const botS = Math.max(8, tintS * 0.72);

  const topL =
    surfaceStyle === "crystal" ? 17.5 : surfaceStyle === "matte" ? 16 : 14.5;
  const botL =
    surfaceStyle === "crystal" ? 9.5 : surfaceStyle === "matte" ? 10.5 : 8.5;

  const sheenAlpha = !borderGlow
    ? 0
    : surfaceStyle === "crystal"
      ? 0.22
      : surfaceStyle === "matte"
        ? 0.07
        : 0.14;

  const borderAlpha = !borderGlow
    ? 0.14
    : surfaceStyle === "crystal"
      ? 0.26
      : surfaceStyle === "matte"
        ? 0.17
        : 0.22;

  style.setProperty(
    "--km-glass-tint",
    `linear-gradient(155deg, ${hslaStr(h, tintS, topL, topAlpha)} 0%, ${hslaStr(h, botS, botL, botAlpha)} 100%)`,
  );
  style.setProperty(
    "--km-glass-tint-hover",
    `linear-gradient(155deg, ${hslaStr(h, tintS + 3, topL + 3.5, hoverTop)} 0%, ${hslaStr(h, botS + 2, botL + 2, hoverBot)} 100%)`,
  );
  style.setProperty(
    "--km-glass-pill-tint",
    `linear-gradient(180deg, ${hslaStr(h, tintS, topL, pillTop)} 0%, ${hslaStr(h, botS, botL, pillBot)} 100%)`,
  );
  style.setProperty(
    "--km-glass-pill-tint-hover",
    `linear-gradient(180deg, ${hslaStr(h, tintS + 3, topL + 4.5, clamp(pillTop + 0.06, 0.45, 0.97))} 0%, ${hslaStr(h, botS + 2, botL + 2.5, clamp(pillBot + 0.05, 0.55, 0.99))} 100%)`,
  );
  style.setProperty(
    "--km-glass-sheen",
    sheenAlpha > 0
      ? `linear-gradient(145deg, rgba(255, 255, 255, ${sheenAlpha}) 0%, rgba(255, 255, 255, ${(sheenAlpha * 0.28).toFixed(3)}) 36%, rgba(255, 255, 255, 0) 64%)`
      : "none",
  );
  style.setProperty(
    "--km-glass-border-tint",
    hasChromatic && tint > 0.08
      ? hslaStr(h, Math.min(52, tintS + 14), 84, borderAlpha)
      : `rgba(255, 255, 255, ${borderAlpha})`,
  );
  // Ventana de Ajustes: profundidad tintada sutil y elegante (nunca bloque negro plano)
  const modalTintS = hasChromatic ? Math.min(28, Math.max(10, tintS * 0.72)) : 16;
  style.setProperty(
    "--km-glass-modal-bg",
    `radial-gradient(120% 80% at 0% 0%, ${hslaStr(h, modalTintS + 8, 24, 0.26)} 0%, transparent 56%), linear-gradient(160deg, ${hslaStr(h, modalTintS, 16.5, modalAlpha)} 0%, ${hslaStr(h, Math.max(10, modalTintS * 0.75), 11, clamp(modalAlpha + 0.04, 0.92, 0.985))} 100%)`,
  );
  style.setProperty(
    "--km-glass-sidebar-bg",
    `linear-gradient(180deg, ${hslaStr(h, Math.min(26, modalTintS + 4), 19.5, 0.56)} 0%, ${hslaStr(h, Math.max(10, modalTintS * 0.75), 10, 0.62)} 100%)`,
  );
  style.setProperty(
    "--km-pill-surface",
    `linear-gradient(180deg, ${hslaStr(h, Math.min(34, tintS + 4), 18, 0.88)} 0%, ${hslaStr(h, Math.max(10, botS), 11, 0.93)} 100%)`,
  );
  style.setProperty(
    "--km-pill-drawer-surface",
    `linear-gradient(180deg, ${hslaStr(h, Math.min(30, tintS + 2), 16, 0.95)} 0%, ${hslaStr(h, Math.max(10, botS), 10, 0.97)} 100%)`,
  );
  style.setProperty(
    "--km-floating-menu-bg",
    `linear-gradient(165deg, ${hslaStr(h, Math.min(30, tintS + 2), 17, 0.95)} 0%, ${hslaStr(h, Math.max(10, botS), 10.5, 0.97)} 100%)`,
  );
}

export function useAdaptiveTheme(
  appearanceMode: AppearanceMode,
  surfaceStyle: SurfaceStyle,
  glassOpacity: number,
  ambientTint: number,
  borderGlow: boolean,
  slide: WallpaperSlide | null,
) {
  const [extracted, setExtracted] = useState<ExtractedColors>({ primary: null });
  const [wallpaperBrightness, setWallpaperBrightness] = useState<number>(
    currentWallpaperBrightness,
  );

  // 1. Extrae el color dominante del wallpaper UNA sola vez por fondo y lo cachea
  useEffect(() => {
    if (!slide) {
      setExtracted({ primary: null });
      return;
    }

    const imageKey = slide.localPath ?? slide.src;
    const cachedColors = extractedCache.get(imageKey);
    if (cachedColors) {
      setExtracted(cachedColors);
      return;
    }

    let cancelled = false;
    void sampleSlideColor(slide).then((colors) => {
      if (cancelled) return;
      setBoundedCache(extractedCache, imageKey, colors);
      setExtracted(colors);
    });

    return () => {
      cancelled = true;
    };
  }, [slide]);

  // 2. Aplica variables CSS suaves en tiempo real al cambiar tema, preset, opacidad, tinte o brillo
  useEffect(() => {
    applyThemeSurfaces({
      appearanceMode,
      surfaceStyle,
      glassOpacity,
      ambientTint,
      borderGlow,
      colors: extracted,
      wallpaperBrightness,
    });
  }, [
    appearanceMode,
    surfaceStyle,
    glassOpacity,
    ambientTint,
    borderGlow,
    extracted,
    wallpaperBrightness,
  ]);

  useEffect(() => {
    return () => {
      const style = document.documentElement.style;
      for (const key of ACCENT_VAR_KEYS) style.removeProperty(key);
      for (const key of SURFACE_VAR_KEYS) style.removeProperty(key);
    };
  }, []);

  // 3. Mantiene SIEMPRE el wallpaper pre-desenfocado estático activo (también para Mate y modal Ajustes)
  useEffect(() => {
    const rootStyle = document.documentElement.style;
    if (!slide) {
      rootStyle.setProperty("--km-wallpaper-blurred", "none");
      setWallpaperBrightness(0.42);
      return;
    }

    const key = slide.localPath ?? slide.src;
    if (currentBlurredKey === key && currentBlurredUrl) {
      rootStyle.setProperty(
        "--km-wallpaper-blurred",
        `url("${currentBlurredUrl}")`,
      );
      setWallpaperAspectRatio(currentBlurredAspect);
      setWallpaperBrightness(currentWallpaperBrightness);
      window.requestAnimationFrame(() => syncAllGlassSurfaces());
      return;
    }

    let cancelled = false;
    void renderPreblurredWallpaperDataUrl(slide).then((result) => {
      if (cancelled) return;
      if (result) {
        currentBlurredKey = key;
        currentBlurredUrl = result.dataUrl;
        currentBlurredAspect = result.aspect;
        currentWallpaperBrightness = result.brightness;
        rootStyle.setProperty(
          "--km-wallpaper-blurred",
          `url("${result.dataUrl}")`,
        );
        setWallpaperAspectRatio(result.aspect);
        setWallpaperBrightness(result.brightness);
        window.requestAnimationFrame(() => syncAllGlassSurfaces());
      } else {
        rootStyle.setProperty("--km-wallpaper-blurred", "none");
      }
    });

    return () => {
      cancelled = true;
    };
  }, [slide]);

  // 4. Inicializa las variables de viewport al montar (el redimensionado usa debounce centralizado en App/Portada)
  useEffect(() => {
    syncViewportGlassVars();
  }, []);
}
