import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import type { AdaptiveColorIntensity, AppearanceMode, WallpaperSlide } from "../types/system";

type Rgb = [number, number, number];

interface ExtractedColors {
    primary: Rgb | null;
    secondary: Rgb | null;
}

interface DominantColorResult {
    rgb: Rgb | null;
    secondaryRgb?: Rgb | null;
}

interface AdaptivePaletteVars {
    "--km-bg": string;
    "--km-bg-glow-solid": string;
    "--km-bg-radial": string;
    "--km-surface-solid": string;
    "--km-surface-ambient": string;
    "--km-surface-elevated-solid": string;
    "--km-surface-elevated-ambient": string;
    "--km-surface-subtle-solid": string;
    "--km-surface-subtle-ambient": string;
    "--km-surface-hover-solid": string;
    "--km-surface-hover-ambient": string;
    "--km-spot-surface": string;
    "--km-spot-border": string;
    "--km-nav-bg": string;
    "--km-nav-border": string;
    "--km-nav-halo": string;
    "--km-nav-pill-shadow": string;
    "--km-border": string;
    "--km-border-hover": string;
    "--km-divider": string;
    "--km-text-heading": string;
    "--km-text-primary": string;
    "--km-text-strong": string;
    "--km-text-secondary": string;
    "--km-text-muted": string;
    "--km-text-faint": string;
    "--km-accent": string;
    "--km-accent-hover": string;
    "--km-on-accent": string;
    "--km-accent-fg": string;
    "--km-track": string;
    "--km-switch-knob-off": string;
    "--km-switch-knob-on": string;
    "--km-dot-inactive": string;
    "--km-overlay-scrim": string;
    "--km-overlay-card": string;
    "--km-guide-stroke": string;
    "--km-guide-spot-border": string;
    "--km-guide-spot-bg": string;
    "--km-guide-frame-border": string;
    "--km-photo-halo": string;
    "--km-scroll-thumb": string;
    "--km-scroll-thumb-hover": string;
    "--km-input-bg": string;
    "--km-input-placeholder": string;
}

const ADAPTIVE_VAR_KEYS: (keyof AdaptivePaletteVars)[] = [
    "--km-bg",
    "--km-bg-glow-solid",
    "--km-bg-radial",
    "--km-surface-solid",
    "--km-surface-ambient",
    "--km-surface-elevated-solid",
    "--km-surface-elevated-ambient",
    "--km-surface-subtle-solid",
    "--km-surface-subtle-ambient",
    "--km-surface-hover-solid",
    "--km-surface-hover-ambient",
    "--km-spot-surface",
    "--km-spot-border",
    "--km-nav-bg",
    "--km-nav-border",
    "--km-nav-halo",
    "--km-nav-pill-shadow",
    "--km-border",
    "--km-border-hover",
    "--km-divider",
    "--km-text-heading",
    "--km-text-primary",
    "--km-text-strong",
    "--km-text-secondary",
    "--km-text-muted",
    "--km-text-faint",
    "--km-accent",
    "--km-accent-hover",
    "--km-on-accent",
    "--km-accent-fg",
    "--km-track",
    "--km-switch-knob-off",
    "--km-switch-knob-on",
    "--km-dot-inactive",
    "--km-overlay-scrim",
    "--km-overlay-card",
    "--km-guide-stroke",
    "--km-guide-spot-border",
    "--km-guide-spot-bg",
    "--km-guide-frame-border",
    "--km-photo-halo",
    "--km-scroll-thumb",
    "--km-scroll-thumb-hover",
    "--km-input-bg",
    "--km-input-placeholder",
];

/**
 * Paleta neutra carbón mate para fotos en blanco y negro o casi acromáticas.
 */
const NEUTRAL_CHARCOAL_PALETTE: AdaptivePaletteVars = {
    "--km-bg": "#0f1216",
    "--km-bg-glow-solid": "#171c23",
    "--km-bg-radial": "radial-gradient(ellipse 82% 68% at 44% 2%, var(--km-bg-glow) 0%, transparent 68%)",
    "--km-surface-solid": "#171c22",
    "--km-surface-ambient": "rgba(23, 28, 34, 0.78)",
    "--km-surface-elevated-solid": "#1b2128",
    "--km-surface-elevated-ambient": "rgba(27, 33, 40, 0.84)",
    "--km-surface-subtle-solid": "#1c2229",
    "--km-surface-subtle-ambient": "rgba(28, 34, 41, 0.66)",
    "--km-surface-hover-solid": "#232a32",
    "--km-surface-hover-ambient": "rgba(35, 42, 50, 0.86)",
    "--km-spot-surface": "rgba(183, 197, 194, 0.045)",
    "--km-spot-border": "rgba(183, 197, 194, 0.12)",
    "--km-nav-bg": "rgba(27, 32, 39, 0.88)",
    "--km-nav-border": "rgba(255, 255, 255, 0.065)",
    "--km-nav-halo":
        "radial-gradient(ellipse at center, rgba(255, 255, 255, 0.18) 0%, rgba(255, 255, 255, 0.07) 42%, rgba(255, 255, 255, 0.02) 70%, rgba(255, 255, 255, 0) 100%)",
    "--km-nav-pill-shadow": "0 0 28px 7px rgba(205, 217, 215, 0.12)",
    "--km-border": "rgba(255, 255, 255, 0.06)",
    "--km-border-hover": "rgba(255, 255, 255, 0.11)",
    "--km-divider": "rgba(255, 255, 255, 0.055)",
    "--km-text-heading": "#e6e9ee",
    "--km-text-primary": "#dce1e8",
    "--km-text-strong": "#c9d0d9",
    "--km-text-secondary": "#aeb8c5",
    "--km-text-muted": "#95a0ae",
    "--km-text-faint": "#7e8997",
    "--km-accent": "#b7c5c2",
    "--km-accent-hover": "#c6d1ce",
    "--km-on-accent": "#202725",
    "--km-accent-fg": "#202725",
    "--km-track": "#2a3038",
    "--km-switch-knob-off": "#d5dbe2",
    "--km-switch-knob-on": "#e6e9ee",
    "--km-dot-inactive": "#626c78",
    "--km-overlay-scrim": "rgba(15, 18, 22, 0.82)",
    "--km-overlay-card": "rgba(27, 32, 39, 0.96)",
    "--km-guide-stroke": "rgba(206, 214, 224, 0.3)",
    "--km-guide-spot-border": "rgba(206, 214, 224, 0.24)",
    "--km-guide-spot-bg": "rgba(255, 255, 255, 0.02)",
    "--km-guide-frame-border": "rgba(206, 214, 224, 0.12)",
    "--km-photo-halo": "rgba(205, 217, 215, 0.06)",
    "--km-scroll-thumb": "rgba(210, 218, 228, 0.14)",
    "--km-scroll-thumb-hover": "rgba(210, 218, 228, 0.25)",
    "--km-input-bg": "rgba(19, 23, 29, 0.88)",
    "--km-input-placeholder": "#76818e",
};

const extractedColorsCache = new Map<string, ExtractedColors>();
const paletteCache = new Map<string, AdaptivePaletteVars>();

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

    if (chroma <= 1e-6) {
        return [0, 0, l, 0];
    }

    const s = l > 0.5 ? chroma / (2 - max - min) : chroma / (max + min);
    let h = 0;

    if (max === rn) {
        h = (gn - bn) / chroma + (gn < bn ? 6 : 0);
    } else if (max === gn) {
        h = (bn - rn) / chroma + 2;
    } else {
        h = (rn - gn) / chroma + 4;
    }

    return [(h * 60 + 360) % 360, s, l, chroma];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
    const hn = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
    const m = l - c / 2;

    let r = 0;
    let g = 0;
    let b = 0;

    if (hn < 60) {
        [r, g, b] = [c, x, 0];
    } else if (hn < 120) {
        [r, g, b] = [x, c, 0];
    } else if (hn < 180) {
        [r, g, b] = [0, c, x];
    } else if (hn < 240) {
        [r, g, b] = [0, x, c];
    } else if (hn < 300) {
        [r, g, b] = [x, 0, c];
    } else {
        [r, g, b] = [c, 0, x];
    }

    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function hslStr(h: number, sPct: number, lPct: number): string {
    return `hsl(${Math.round(((h % 360) + 360) % 360)}, ${Math.round(sPct)}%, ${Math.round(lPct)}%)`;
}

function hslaStr(h: number, sPct: number, lPct: number, alpha: number): string {
    return `hsla(${Math.round(((h % 360) + 360) % 360)}, ${Math.round(sPct)}%, ${Math.round(lPct)}%, ${alpha})`;
}

function rgbaStr([r, g, b]: Rgb, alpha: number): string {
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Luminancia relativa WCAG 2.1 (0.0 negro puro – 1.0 blanco puro).
 */
function relativeLuminance([r, g, b]: Rgb): number {
    const toLinear = (c: number) => {
        const n = c / 255;
        return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lumA: number, lumB: number): number {
    const lighter = Math.max(lumA, lumB);
    const darker = Math.min(lumA, lumB);
    return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Calcula automáticamente si `--km-on-accent` debe ser texto oscuro o claro
 * según la luminancia real del acento elegido, asegurando contraste alto (>= 4.8:1).
 */
function resolveOnAccent(
    h: number,
    accentS: number,
    initialL: number,
): { accentL: number; accentRgb: Rgb; onAccent: string; isDarkText: boolean } {
    const darkCandidateRgb = hslToRgb(h, 0.34, 0.09);
    const lightCandidateRgb = hslToRgb(h, 0.14, 0.97);
    const darkLum = relativeLuminance(darkCandidateRgb);
    const lightLum = relativeLuminance(lightCandidateRgb);

    let accentL = initialL;
    let accentRgb = hslToRgb(h, accentS / 100, accentL / 100);
    let accentLum = relativeLuminance(accentRgb);
    let darkRatio = contrastRatio(accentLum, darkLum);
    let lightRatio = contrastRatio(accentLum, lightLum);

    // Si cae en una zona intermedia de contraste (< 4.8:1 con ambos), elevar suavemente L para asegurar legibilidad
    if (Math.max(darkRatio, lightRatio) < 4.8) {
        accentL = clamp(accentL + 6, 56, 78);
        accentRgb = hslToRgb(h, accentS / 100, accentL / 100);
        accentLum = relativeLuminance(accentRgb);
        darkRatio = contrastRatio(accentLum, darkLum);
        lightRatio = contrastRatio(accentLum, lightLum);
    }

    const isDarkText = darkRatio >= lightRatio;
    const onAccent = isDarkText ? hslStr(h, 34, 9) : hslStr(h, 14, 97);

    return { accentL, accentRgb, onAccent, isDarkText };
}

/**
 * Construye la paleta adaptativa en dos intensidades:
 * - "vivid": acentos vivos y luminosos fieles a la foto, tinte cromático rico en fondo/tarjetas
 *   y gradiente ambiental dual si la foto tiene un segundo color fuerte.
 * - "subtle": acabado pastel/desaturado más discreto.
 */
function buildAdaptivePalette(colors: ExtractedColors, intensity: AdaptiveColorIntensity): AdaptivePaletteVars {
    const dominant = colors.primary;
    if (!dominant) {
        return NEUTRAL_CHARCOAL_PALETTE;
    }

    const [h, rawS] = rgbToHslChroma(dominant[0], dominant[1], dominant[2]);
    if (rawS < 0.15) {
        return NEUTRAL_CHARCOAL_PALETTE;
    }

    const satFactor = clamp((rawS - 0.15) / 0.55, 0, 1);

    if (intensity === "vivid") {
        // Fondo profundo con tinte cromático más rico + resplandor ambiental claro
        const bgS = 18 + satFactor * 7;
        const bgL = 8.5;
        const bgGlowS = 24 + satFactor * 8;
        const bgGlowL = 18;

        // Superficies opacas teñidas con riqueza cromática equilibrada
        const surfaceS = 16 + satFactor * 5;
        const surfaceL = 13;
        const elevatedL = 15.5;
        const subtleL = 16.5;
        const hoverL = 18.5;
        const navL = 14;

        // Acento vivo y luminoso fiel a la foto (alta saturación controlada, contraste legible)
        const accentS = clamp(34 + satFactor * 12, 34, 46);
        const isYellowLime = h >= 42 && h <= 115;
        const isCyanEmerald = h > 115 && h <= 205;
        const isDeepBlueViolet = h >= 210 && h <= 286;
        const targetAccentL = isYellowLime ? 68 : isCyanEmerald ? 67 : isDeepBlueViolet ? 70 : 68;

        const { accentL, accentRgb, onAccent } = resolveOnAccent(h, accentS, targetAccentL);
        const accentHoverL = clamp(accentL + 5.5, 58, 82);
        const haloRgb = hslToRgb(h, clamp((28 + satFactor * 10) / 100, 0.28, 0.38), 0.54);

        // Gradiente ambiental armonizado (usa color secundario sutil si la foto tiene 2 colores fuertes)
        let bgRadial = `radial-gradient(ellipse 84% 66% at 40% 0%, var(--km-bg-glow) 0%, transparent 68%), radial-gradient(ellipse 62% 54% at 86% 96%, ${hslaStr(h, bgGlowS, bgGlowL, 0.3)} 0%, transparent 64%)`;

        if (colors.secondary) {
            const [h2, rawS2] = rgbToHslChroma(colors.secondary[0], colors.secondary[1], colors.secondary[2]);
            if (rawS2 >= 0.18) {
                const secondaryS = clamp(24 + rawS2 * 12, 24, 36);
                const secondaryGlow = hslaStr(h2, secondaryS, 21, 0.18);
                bgRadial = `radial-gradient(ellipse 78% 64% at 24% 0%, var(--km-bg-glow) 0%, transparent 66%), radial-gradient(ellipse 68% 58% at 86% 96%, ${secondaryGlow} 0%, transparent 64%)`;
            }
        }

        return {
            "--km-bg": hslStr(h, bgS, bgL),
            "--km-bg-glow-solid": hslStr(h, bgGlowS, bgGlowL),
            "--km-bg-radial": bgRadial,
            "--km-surface-solid": hslStr(h, surfaceS, surfaceL),
            "--km-surface-ambient": hslaStr(h, surfaceS, surfaceL, 0.78),
            "--km-surface-elevated-solid": hslStr(h, surfaceS + 2, elevatedL),
            "--km-surface-elevated-ambient": hslaStr(h, surfaceS + 2, elevatedL, 0.85),
            "--km-surface-subtle-solid": hslStr(h, surfaceS - 1, subtleL),
            "--km-surface-subtle-ambient": hslaStr(h, surfaceS - 1, subtleL, 0.72),
            "--km-surface-hover-solid": hslStr(h, surfaceS + 3, hoverL),
            "--km-surface-hover-ambient": hslaStr(h, surfaceS + 3, hoverL, 0.88),
            "--km-spot-surface": `color-mix(in srgb, var(--km-accent) 11%, transparent)`,
            "--km-spot-border": `color-mix(in srgb, var(--km-accent) 18%, transparent)`,
            "--km-nav-bg": hslaStr(h, surfaceS + 2, navL, 0.9),
            "--km-nav-border": hslaStr(h, 28, 70, 0.1),
            "--km-nav-halo": `radial-gradient(ellipse at center, ${rgbaStr(accentRgb, 0.18)} 0%, ${rgbaStr(accentRgb, 0.08)} 44%, ${rgbaStr(accentRgb, 0.025)} 72%, ${rgbaStr(accentRgb, 0)} 100%)`,
            "--km-nav-pill-shadow": `0 0 28px 7px ${rgbaStr(accentRgb, 0.13)}`,
            "--km-border": hslaStr(h, 26, 70, 0.07),
            "--km-border-hover": hslaStr(h, 30, 72, 0.13),
            "--km-divider": hslaStr(h, 24, 68, 0.06),
            "--km-text-heading": hslStr(h, 20, 96),
            "--km-text-primary": hslStr(h, 18, 93),
            "--km-text-strong": hslStr(h, 16, 87),
            "--km-text-secondary": hslStr(h, 15, 79),
            "--km-text-muted": hslStr(h, 14, 70),
            "--km-text-faint": hslStr(h, 13, 60),
            "--km-accent": hslStr(h, accentS, accentL),
            "--km-accent-hover": hslStr(h, accentS, accentHoverL),
            "--km-on-accent": onAccent,
            "--km-accent-fg": onAccent,
            "--km-track": hslStr(h, surfaceS + 2, 23),
            "--km-switch-knob-off": hslStr(h, 30, 82),
            "--km-switch-knob-on": onAccent,
            "--km-dot-inactive": hslStr(h, 24, 44),
            "--km-overlay-scrim": hslaStr(h, bgS + 4, 6, 0.85),
            "--km-overlay-card": hslStr(h, surfaceS + 2, 14),
            "--km-guide-stroke": hslaStr(h, 62, 76, 0.5),
            "--km-guide-spot-border": hslaStr(h, 62, 76, 0.42),
            "--km-guide-spot-bg": hslaStr(h, 66, 70, 0.065),
            "--km-guide-frame-border": hslaStr(h, 58, 74, 0.28),
            "--km-photo-halo": rgbaStr(haloRgb, 0.42),
            "--km-scroll-thumb": hslaStr(h, 52, 74, 0.25),
            "--km-scroll-thumb-hover": hslaStr(h, 62, 76, 0.42),
            "--km-input-bg": hslaStr(h, bgS - 2, 10.5, 0.95),
            "--km-input-placeholder": hslStr(h, 16, 50),
        };
    }

    // Modo "subtle": conserva el acabado pastel/desaturado más discreto
    const bgS = 14 + satFactor * 4;
    const bgL = 8;
    const bgGlowS = 18 + satFactor * 5;
    const bgGlowL = 14;

    const surfaceS = 14 + satFactor * 4;
    const surfaceL = 12.5;
    const elevatedL = 15;
    const subtleL = 16;
    const hoverL = 18;
    const navL = 14;

    const accentS = 24 + satFactor * 8;
    const isDeepCoolHue = h >= 210 && h <= 288;
    const isBrightWarmHue = h >= 48 && h <= 105;
    const targetAccentL = isDeepCoolHue ? 70 : isBrightWarmHue ? 67 : 69;

    const { accentL, accentRgb, onAccent } = resolveOnAccent(h, accentS, targetAccentL);
    const accentHoverL = Math.min(83, accentL + 4.5);
    const haloRgb = hslToRgb(h, (20 + satFactor * 8) / 100, 0.5);

    return {
        "--km-bg": hslStr(h, bgS, bgL),
        "--km-bg-glow-solid": hslStr(h, bgGlowS, bgGlowL),
        "--km-bg-radial": "radial-gradient(ellipse 84% 66% at 44% 0%, var(--km-bg-glow) 0%, transparent 68%)",
        "--km-surface-solid": hslStr(h, surfaceS, surfaceL),
        "--km-surface-ambient": hslaStr(h, surfaceS, surfaceL, 0.78),
        "--km-surface-elevated-solid": hslStr(h, surfaceS + 1, elevatedL),
        "--km-surface-elevated-ambient": hslaStr(h, surfaceS + 1, elevatedL, 0.84),
        "--km-surface-subtle-solid": hslStr(h, surfaceS - 1, subtleL),
        "--km-surface-subtle-ambient": hslaStr(h, surfaceS - 1, subtleL, 0.72),
        "--km-surface-hover-solid": hslStr(h, surfaceS + 2, hoverL),
        "--km-surface-hover-ambient": hslaStr(h, surfaceS + 2, hoverL, 0.87),
        "--km-spot-surface": `color-mix(in srgb, var(--km-accent) 5%, transparent)`,
        "--km-spot-border": `color-mix(in srgb, var(--km-accent) 16%, transparent)`,
        "--km-nav-bg": hslaStr(h, surfaceS + 1, navL, 0.88),
        "--km-nav-border": hslaStr(h, 26, 70, 0.09),
        "--km-nav-halo": `radial-gradient(ellipse at center, ${rgbaStr(accentRgb, 0.16)} 0%, ${rgbaStr(accentRgb, 0.06)} 42%, ${rgbaStr(accentRgb, 0.02)} 70%, ${rgbaStr(accentRgb, 0)} 100%)`,
        "--km-nav-pill-shadow": `0 0 28px 6px ${rgbaStr(accentRgb, 0.13)}`,
        "--km-border": hslaStr(h, 26, 70, 0.07),
        "--km-border-hover": hslaStr(h, 30, 72, 0.13),
        "--km-divider": hslaStr(h, 24, 68, 0.06),
        "--km-text-heading": hslStr(h, 16, 95),
        "--km-text-primary": hslStr(h, 14, 92),
        "--km-text-strong": hslStr(h, 13, 86),
        "--km-text-secondary": hslStr(h, 12, 78),
        "--km-text-muted": hslStr(h, 11, 69),
        "--km-text-faint": hslStr(h, 10, 59),
        "--km-accent": hslStr(h, accentS, accentL),
        "--km-accent-hover": hslStr(h, accentS, accentHoverL),
        "--km-on-accent": onAccent,
        "--km-accent-fg": onAccent,
        "--km-track": hslStr(h, surfaceS - 1, 22),
        "--km-switch-knob-off": hslStr(h, 24, 76),
        "--km-switch-knob-on": onAccent,
        "--km-dot-inactive": hslStr(h, 16, 40),
        "--km-overlay-scrim": hslaStr(h, bgS + 2, 6, 0.85),
        "--km-overlay-card": hslStr(h, surfaceS + 1, 13),
        "--km-guide-stroke": hslaStr(h, 36, 78, 0.42),
        "--km-guide-spot-border": hslaStr(h, 36, 78, 0.34),
        "--km-guide-spot-bg": hslaStr(h, 40, 72, 0.045),
        "--km-guide-frame-border": hslaStr(h, 34, 76, 0.2),
        "--km-photo-halo": rgbaStr(haloRgb, 0.26),
        "--km-scroll-thumb": hslaStr(h, 32, 74, 0.2),
        "--km-scroll-thumb-hover": hslaStr(h, 38, 78, 0.34),
        "--km-input-bg": hslaStr(h, bgS - 2, 10, 0.94),
        "--km-input-placeholder": hslStr(h, 12, 48),
    };
}

function buildPaletteForSlide(
    slide: WallpaperSlide,
    colors: ExtractedColors,
    intensity: AdaptiveColorIntensity,
): AdaptivePaletteVars {
    const paletteColors =
        !colors.primary && slide.name === "Portada · Predeterminada"
            ? { primary: [126, 112, 151] as Rgb, secondary: [153, 133, 163] as Rgb }
            : colors;
    return buildAdaptivePalette(paletteColors, intensity);
}

function circularBinDistance(a: number, b: number, buckets: number): number {
    const diff = Math.abs(a - b);
    return Math.min(diff, buckets - diff);
}

/**
 * Extracción ponderada por croma y saturación en 36 cubetas de matiz (10° c/u).
 * Prioriza píxeles bien saturados para evitar promedios apagados y detecta además
 * un color secundario fuerte (separado al menos 50°) si la foto tiene dos tonos marcados.
 */
function extractColorsFromPixels(data: Uint8ClampedArray): ExtractedColors {
    const BUCKETS = 36;
    const bucketWeight = new Float64Array(BUCKETS);
    const bucketR = new Float64Array(BUCKETS);
    const bucketG = new Float64Array(BUCKETS);
    const bucketB = new Float64Array(BUCKETS);

    let opaquePixels = 0;
    let chromaticPixels = 0;

    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        opaquePixels += 1;

        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const [h, s, l, chroma] = rgbToHslChroma(r, g, b);

        if (l < 0.08 || l > 0.92 || s < 0.16 || chroma < 0.07) continue;

        chromaticPixels += 1;

        const midtoneBias = clamp(1 - Math.abs(l - 0.52) * 1.15, 0.18, 1);
        const satBoost = 0.22 + Math.pow(s, 1.55);
        const weight = Math.pow(chroma, 2.1) * satBoost * midtoneBias;
        const bin = Math.floor(h / (360 / BUCKETS)) % BUCKETS;

        bucketWeight[bin] += weight;
        bucketR[bin] += r * weight;
        bucketG[bin] += g * weight;
        bucketB[bin] += b * weight;
    }

    if (opaquePixels === 0 || chromaticPixels === 0) {
        return { primary: null, secondary: null };
    }

    if (chromaticPixels / opaquePixels < 0.015) {
        return { primary: null, secondary: null };
    }

    const scores = new Float64Array(BUCKETS);
    let bestBin = 0;
    let bestScore = 0;
    for (let i = 0; i < BUCKETS; i++) {
        const prev = (i + BUCKETS - 1) % BUCKETS;
        const next = (i + 1) % BUCKETS;
        const score = bucketWeight[prev] * 0.22 + bucketWeight[i] + bucketWeight[next] * 0.22;
        scores[i] = score;
        if (score > bestScore) {
            bestScore = score;
            bestBin = i;
        }
    }

    if (bestScore <= 0) {
        return { primary: null, secondary: null };
    }

    const resolveBin = (center: number): Rgb | null => {
        const prev = (center + BUCKETS - 1) % BUCKETS;
        const next = (center + 1) % BUCKETS;
        const totalW = bucketWeight[prev] * 0.22 + bucketWeight[center] + bucketWeight[next] * 0.22;
        if (totalW <= 0) return null;
        const r = (bucketR[prev] * 0.22 + bucketR[center] + bucketR[next] * 0.22) / totalW;
        const g = (bucketG[prev] * 0.22 + bucketG[center] + bucketG[next] * 0.22) / totalW;
        const b = (bucketB[prev] * 0.22 + bucketB[center] + bucketB[next] * 0.22) / totalW;
        return [Math.round(clamp(r, 0, 255)), Math.round(clamp(g, 0, 255)), Math.round(clamp(b, 0, 255))];
    };

    const primary = resolveBin(bestBin);

    let secondBin = -1;
    let secondScore = 0;
    for (let i = 0; i < BUCKETS; i++) {
        if (circularBinDistance(i, bestBin, BUCKETS) < 5) continue;
        if (scores[i] > secondScore) {
            secondScore = scores[i];
            secondBin = i;
        }
    }

    const secondary = secondBin >= 0 && secondScore >= bestScore * 0.18 ? resolveBin(secondBin) : null;

    return { primary, secondary };
}

function drawAndExtract(source: CanvasImageSource): { ok: true; colors: ExtractedColors } | { ok: false } {
    const sampleSize = 64;
    const canvas = document.createElement("canvas");
    canvas.width = sampleSize;
    canvas.height = sampleSize;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ok: false };

    try {
        ctx.drawImage(source, 0, 0, sampleSize, sampleSize);
        const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
        return { ok: true, colors: extractColorsFromPixels(data) };
    } catch {
        return { ok: false };
    }
}

function loadImageElement(src: string, useCrossOrigin: boolean): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        if (useCrossOrigin) {
            img.crossOrigin = "anonymous";
        }
        img.decoding = "async";
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Image load failed"));
        img.src = src;
    });
}

async function sampleImageColors(slide: WallpaperSlide): Promise<ExtractedColors> {
    // 1. Para archivos locales en Tauri, extraer directamente desde Rust (sin bloqueos asset:// en WebKitGTK)
    if (slide.localPath && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
        try {
            const result = await invoke<DominantColorResult>("extract_image_dominant_color", { path: slide.localPath });
            return {
                primary: result.rgb ?? null,
                secondary: result.secondaryRgb ?? null,
            };
        } catch {
            // Fallback a decodificación en navegador si el formato no está soportado por GdkPixbuf
        }
    }

    // 2. Carga vía fetch(url) -> Blob -> createImageBitmap (evita canvas tainted en WebKitGTK)
    let objectUrl: string | null = null;
    try {
        const res = await fetch(slide.src);
        if (res.ok) {
            const blob = await res.blob();
            if (typeof createImageBitmap === "function") {
                try {
                    const bitmap = await createImageBitmap(blob);
                    try {
                        const extracted = drawAndExtract(bitmap);
                        if (extracted.ok) return extracted.colors;
                    } finally {
                        bitmap.close();
                    }
                } catch {
                    // Algunos formatos como SVG requieren HTMLImageElement
                }
            }

            objectUrl = URL.createObjectURL(blob);
            const img = await loadImageElement(objectUrl, false);
            const extracted = drawAndExtract(img);
            if (extracted.ok) return extracted.colors;
        }
    } catch {
        // Fallback al elemento Image directo
    } finally {
        if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
        }
    }

    // 3. Fallback directo con crossOrigin="anonymous"
    try {
        const img = await loadImageElement(slide.src, true);
        const extracted = drawAndExtract(img);
        if (extracted.ok) return extracted.colors;
    } catch {
        // Sin acceso a píxeles: caer a paleta carbón neutra
    }

    return { primary: null, secondary: null };
}

function applyVars(vars: AdaptivePaletteVars) {
    const style = document.documentElement.style;
    for (const key of ADAPTIVE_VAR_KEYS) {
        style.setProperty(key, vars[key]);
    }
}

function clearAdaptiveVars() {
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
            clearAdaptiveVars();
            return;
        }

        const imageKey = slide.localPath ?? slide.src;
        const paletteKey = `${imageKey}::${intensity}`;

        const cachedPalette = paletteCache.get(paletteKey);
        if (cachedPalette) {
            applyVars(cachedPalette);
            return;
        }

        const cachedColors = extractedColorsCache.get(imageKey);
        if (cachedColors) {
            const palette = buildPaletteForSlide(slide, cachedColors, intensity);
            paletteCache.set(paletteKey, palette);
            applyVars(palette);
            return;
        }

        let cancelled = false;
        void sampleImageColors(slide).then(colors => {
            if (cancelled) return;
            if (extractedColorsCache.size > 48) {
                const firstImg = extractedColorsCache.keys().next().value;
                if (firstImg) extractedColorsCache.delete(firstImg);
            }
            extractedColorsCache.set(imageKey, colors);

            const palette = buildPaletteForSlide(slide, colors, intensity);
            if (paletteCache.size > 96) {
                const firstKey = paletteCache.keys().next().value;
                if (firstKey) paletteCache.delete(firstKey);
            }
            paletteCache.set(paletteKey, palette);
            applyVars(palette);
        });

        return () => {
            cancelled = true;
        };
    }, [appearanceMode, intensity, slide]);
}
