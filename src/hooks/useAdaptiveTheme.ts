import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  WallpaperSlide,
} from "../types/system";

type Rgb = [number, number, number];

interface ExtractedColors {
  primary: Rgb | null;
}

interface DominantColorResult {
  rgb: Rgb | null;
}

interface AdaptiveGlassVars {
  "--km-accent": string;
  "--km-accent-hover": string;
  "--km-accent-soft": string;
  "--km-accent-border": string;
  "--km-accent-fg": string;
  "--km-accent-text": string;
  "--km-control-border": string;
}

const ADAPTIVE_VAR_KEYS: (keyof AdaptiveGlassVars)[] = [
  "--km-accent",
  "--km-accent-hover",
  "--km-accent-soft",
  "--km-accent-border",
  "--km-accent-fg",
  "--km-accent-text",
  "--km-control-border",
];

const DEFAULT_ADAPTIVE_GLASS: AdaptiveGlassVars = {
  "--km-accent": "#8ad6ff",
  "--km-accent-hover": "#a6e1ff",
  "--km-accent-soft": "rgba(138, 214, 255, 0.18)",
  "--km-accent-border": "rgba(164, 224, 255, 0.44)",
  "--km-accent-fg": "#0b1620",
  "--km-accent-text": "#eff9ff",
  "--km-control-border": "rgba(164, 224, 255, 0.44)",
};

const extractedCache = new Map<string, ExtractedColors>();
const paletteCache = new Map<string, AdaptiveGlassVars>();

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rgbToHslChroma(r: number, g: number, b: number): [number, number, number, number] {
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
  return `hsla(${Math.round(((h % 360) + 360) % 360)}, ${Math.round(sPct)}%, ${Math.round(lPct)}%, ${alpha})`;
}

function buildAdaptiveGlass(
  colors: ExtractedColors,
  intensity: AdaptiveColorIntensity,
): AdaptiveGlassVars {
  const dominant = colors.primary;
  if (!dominant) return DEFAULT_ADAPTIVE_GLASS;

  const [h, rawS] = rgbToHslChroma(dominant[0], dominant[1], dominant[2]);
  if (rawS < 0.14) return DEFAULT_ADAPTIVE_GLASS;

  const satFactor = clamp((rawS - 0.14) / 0.56, 0, 1);
  const accentS =
    intensity === "vivid"
      ? clamp(58 + satFactor * 24, 58, 84)
      : clamp(34 + satFactor * 18, 34, 54);
  const accentL = intensity === "vivid" ? 73 : 74;
  const softAlpha = intensity === "vivid" ? 0.2 : 0.15;
  const borderAlpha = intensity === "vivid" ? 0.48 : 0.36;

  return {
    "--km-accent": hslStr(h, accentS, accentL),
    "--km-accent-hover": hslStr(h, accentS, clamp(accentL + 6, 70, 86)),
    "--km-accent-soft": hslaStr(h, accentS, accentL, softAlpha),
    "--km-accent-border": hslaStr(h, accentS, clamp(accentL + 5, 70, 88), borderAlpha),
    "--km-accent-fg": hslStr(h, 36, 10),
    "--km-accent-text": hslStr(h, Math.min(60, accentS), 95),
    "--km-control-border": hslaStr(h, accentS, clamp(accentL + 5, 70, 88), borderAlpha),
  };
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
      Math.round(clamp((br[prev] * 0.22 + br[best] + br[next] * 0.22) / sumW, 0, 255)),
      Math.round(clamp((bg[prev] * 0.22 + bg[best] + bg[next] * 0.22) / sumW, 0, 255)),
      Math.round(clamp((bb[prev] * 0.22 + bb[best] + bb[next] * 0.22) / sumW, 0, 255)),
    ],
  };
}

async function sampleSlideColor(slide: WallpaperSlide): Promise<ExtractedColors> {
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

  try {
    const res = await fetch(slide.src);
    if (res.ok) {
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 48;
        canvas.height = 48;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, 48, 48);
          return extractDominantFromPixels(ctx.getImageData(0, 0, 48, 48).data);
        }
      } finally {
        bitmap.close();
      }
    }
  } catch {
    // Fallback por defecto
  }

  return { primary: null };
}

function applyVars(vars: AdaptiveGlassVars) {
  const style = document.documentElement.style;
  for (const key of ADAPTIVE_VAR_KEYS) {
    style.setProperty(key, vars[key]);
  }
}

function clearVars() {
  const style = document.documentElement.style;
  for (const key of ADAPTIVE_VAR_KEYS) {
    style.removeProperty(key);
  }
}

export function useAdaptiveTheme(
  appearanceMode: AppearanceMode,
  intensity: AdaptiveColorIntensity,
  slide: WallpaperSlide | null,
) {
  useEffect(() => {
    if (appearanceMode !== "adaptive" || !slide) {
      clearVars();
      return;
    }

    const imageKey = slide.localPath ?? slide.src;
    const paletteKey = `${imageKey}::${intensity}`;

    const cached = paletteCache.get(paletteKey);
    if (cached) {
      applyVars(cached);
      return;
    }

    const cachedColors = extractedCache.get(imageKey);
    if (cachedColors) {
      const built = buildAdaptiveGlass(cachedColors, intensity);
      paletteCache.set(paletteKey, built);
      applyVars(built);
      return;
    }

    let cancelled = false;
    void sampleSlideColor(slide).then((colors) => {
      if (cancelled) return;
      extractedCache.set(imageKey, colors);
      const built = buildAdaptiveGlass(colors, intensity);
      paletteCache.set(paletteKey, built);
      applyVars(built);
    });

    return () => {
      cancelled = true;
    };
  }, [appearanceMode, intensity, slide]);
}
