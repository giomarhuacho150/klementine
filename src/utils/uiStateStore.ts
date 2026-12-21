import { invoke } from "@tauri-apps/api/core";
import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  AppProfileRule,
  LanguagePreference,
  ReplayDurationSecs,
  SurfaceStyle,
  UserPreset,
  WindowTransparency,
} from "../types/system";
import {
  DEFAULT_PORTADA_LAYOUT,
  loadLayoutFromLocalStorage,
  sanitizePortadaLayout,
  type PortadaLayoutState,
} from "../hooks/usePortadaWidgets";

export interface PersistedWallpaperState {
  selected: string;
  selectedName: string | null;
  folderPath: string | null;
}

export interface PersistedAppearanceState {
  appearanceMode: AppearanceMode;
  adaptiveColorIntensity: AdaptiveColorIntensity;
  windowTransparency: WindowTransparency;
  minimizeToTrayOnClose: boolean;
  surfaceStyle: SurfaceStyle;
  glassOpacity: number;
  ambientTint: number;
  borderGlow: boolean;
  wallpaperPositionY: number;
  /** Conservado opcionalmente por compatibilidad con ui-state.json previo */
  pillPinned?: boolean;
}

export interface PersistedUiState {
  version: number;
  wallpaper: PersistedWallpaperState;
  appearance: PersistedAppearanceState;
  portadaLayout: PortadaLayoutState;
  autoBatterySaver: boolean;
  appProfileRules: AppProfileRule[];
  userPresets: UserPreset[];
  replayEnabled: boolean;
  replayDurationSecs: ReplayDurationSecs;
  language: LanguagePreference;
}

export function sanitizeReplayDurationSecs(raw: unknown): ReplayDurationSecs {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 30;
  if (raw === 30 || raw === 180 || raw === 300) return raw;
  if (raw <= 105) return 30;
  if (raw <= 240) return 180;
  return 300;
}

export function sanitizeLanguagePreference(raw: unknown): LanguagePreference {
  if (raw === "es" || raw === "en" || raw === "auto") return raw;
  return "auto";
}

const SETTINGS_STORAGE_KEY = "klementine.settings.v1";
const WALLPAPER_FOLDER_STORAGE_KEY = "klementine.wallpaperFolder";

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function clampRange(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.round(Math.max(min, Math.min(max, value)));
}

function defaultOpacityForSurface(style: SurfaceStyle): number {
  if (style === "crystal") return 36;
  if (style === "matte") return 84;
  return 54;
}

function sanitizeAppearance(
  raw: Partial<Record<string, unknown>> | null | undefined,
): PersistedAppearanceState {
  const mode =
    raw?.appearanceMode === "dark" ||
    raw?.appearanceMode === "light" ||
    raw?.appearanceMode === "adaptive"
      ? raw.appearanceMode
      : "adaptive";

  const legacyIntensity: AdaptiveColorIntensity =
    raw?.adaptiveColorIntensity === "subtle" ||
    raw?.adaptiveColorIntensity === "vivid"
      ? raw.adaptiveColorIntensity
      : "vivid";

  const legacyTransparency: WindowTransparency =
    raw?.windowTransparency === "solid" ? "solid" : "ambient";

  const surfaceStyle: SurfaceStyle =
    raw?.surfaceStyle === "crystal" ||
    raw?.surfaceStyle === "smoked" ||
    raw?.surfaceStyle === "matte"
      ? raw.surfaceStyle
      : raw?.windowTransparency === "solid"
        ? "matte"
        : "smoked";

  const glassOpacity = clampRange(
    raw?.glassOpacity,
    25,
    90,
    defaultOpacityForSurface(surfaceStyle),
  );

  const ambientTint = clampRange(
    raw?.ambientTint,
    0,
    100,
    raw?.adaptiveColorIntensity === "subtle" ? 35 : 65,
  );

  const borderGlow =
    typeof raw?.borderGlow === "boolean" ? raw.borderGlow : true;

  const wallpaperPositionY = clampRange(raw?.wallpaperPositionY, 0, 100, 28);

  const minimizeToTrayOnClose =
    typeof raw?.minimizeToTrayOnClose === "boolean"
      ? raw.minimizeToTrayOnClose
      : false;

  return {
    appearanceMode: mode,
    adaptiveColorIntensity: ambientTint < 45 ? "subtle" : legacyIntensity,
    windowTransparency: surfaceStyle === "matte" ? "solid" : legacyTransparency,
    minimizeToTrayOnClose,
    surfaceStyle,
    glassOpacity,
    ambientTint,
    borderGlow,
    wallpaperPositionY,
  };
}

function sanitizeAppProfileRules(raw: unknown): AppProfileRule[] {
  if (!Array.isArray(raw)) return [];
  const clean: AppProfileRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<AppProfileRule>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const appName = typeof obj.appName === "string" ? obj.appName.trim() : "";
    const matchKey = typeof obj.matchKey === "string" ? obj.matchKey.trim() : "";
    const presetId = typeof obj.presetId === "string" ? obj.presetId.trim() : "";
    if (!id || !appName || !matchKey || !presetId) continue;
    clean.push({
      id,
      appName: appName.slice(0, 48),
      matchKey: matchKey.slice(0, 64),
      presetId,
      enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
    });
  }
  return clean;
}

function buildStateFromLocalStorage(): PersistedUiState {
  let appearanceRaw: Partial<Record<string, unknown>> | null = null;
  let savedFolder: string | null = null;

  try {
    const rawSettings = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawSettings) {
      appearanceRaw = JSON.parse(rawSettings) as Partial<
        Record<string, unknown>
      >;
    }
    const rawFolder = window.localStorage.getItem(WALLPAPER_FOLDER_STORAGE_KEY);
    if (rawFolder && rawFolder.trim().length > 0) {
      savedFolder = rawFolder.trim();
    }
  } catch {
    // Fallback a valores por defecto
  }

  return {
    version: 1,
    wallpaper: {
      selected: savedFolder ? "" : "default",
      selectedName: null,
      folderPath: savedFolder,
    },
    appearance: sanitizeAppearance(appearanceRaw),
    portadaLayout: loadLayoutFromLocalStorage(),
    autoBatterySaver:
      typeof appearanceRaw?.autoBatterySaver === "boolean"
        ? appearanceRaw.autoBatterySaver
        : false,
    appProfileRules: [],
    userPresets: [],
    replayEnabled:
      typeof appearanceRaw?.replayEnabled === "boolean"
        ? appearanceRaw.replayEnabled
        : false,
    replayDurationSecs: sanitizeReplayDurationSecs(
      appearanceRaw?.replayDurationSecs,
    ),
    language: sanitizeLanguagePreference(appearanceRaw?.language),
  };
}

function sanitizeDiskState(raw: PersistedUiState): PersistedUiState {
  const rawFolder =
    typeof raw.wallpaper?.folderPath === "string" &&
    raw.wallpaper.folderPath.trim().length > 0
      ? raw.wallpaper.folderPath.trim()
      : null;

  const rawSelected =
    typeof raw.wallpaper?.selected === "string" &&
    raw.wallpaper.selected.trim().length > 0
      ? raw.wallpaper.selected.trim()
      : rawFolder
        ? ""
        : "default";

  const rawSelectedName =
    typeof raw.wallpaper?.selectedName === "string" &&
    raw.wallpaper.selectedName.trim().length > 0
      ? raw.wallpaper.selectedName.trim()
      : null;

  return {
    version: 1,
    wallpaper: {
      selected: rawSelected,
      selectedName: rawSelectedName,
      folderPath: rawFolder,
    },
    appearance: sanitizeAppearance(
      raw.appearance as unknown as Partial<Record<string, unknown>>,
    ),
    portadaLayout: sanitizePortadaLayout(raw.portadaLayout),
    autoBatterySaver:
      typeof raw.autoBatterySaver === "boolean" ? raw.autoBatterySaver : false,
    appProfileRules: sanitizeAppProfileRules(raw.appProfileRules),
    userPresets: Array.isArray(raw.userPresets) ? raw.userPresets : [],
    replayEnabled:
      typeof raw.replayEnabled === "boolean" ? raw.replayEnabled : false,
    replayDurationSecs: sanitizeReplayDurationSecs(raw.replayDurationSecs),
    language: sanitizeLanguagePreference(raw.language),
  };
}

let cachedState: PersistedUiState | null = null;
let hydratePromise: Promise<PersistedUiState> | null = null;
let saveTimer: number | null = null;
let saveChain: Promise<void> = Promise.resolve();

function flushSaveToDisk(snapshot: PersistedUiState) {
  if (!isInTauri()) return;
  saveChain = saveChain
    .then(() => invoke<void>("save_ui_state", { state: snapshot }))
    .catch((err) => {
      console.error("No se pudo guardar ui-state.json en disco:", err);
    });
}

/**
 * Carga el estado persistido en `~/.config/klementine/ui-state.json`.
 * Si aún no existe (actualización desde v1.2.5), migra automáticamente desde localStorage
 * y escribe el archivo de forma atómica sin perder preferencias ni layout.
 */
export function hydrateUiState(): Promise<PersistedUiState> {
  if (cachedState) {
    return Promise.resolve(cachedState);
  }
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    if (!isInTauri()) {
      const local = buildStateFromLocalStorage();
      cachedState = cachedState ?? local;
      return cachedState;
    }

    try {
      const disk = await invoke<PersistedUiState | null>("load_ui_state");
      if (disk) {
        if (cachedState) {
          return cachedState;
        }
        const sanitized = sanitizeDiskState(disk);
        cachedState = sanitized;
        return sanitized;
      }
    } catch (err) {
      console.warn("No se pudo leer ui-state.json; intentando migración:", err);
    }

    if (cachedState) {
      return cachedState;
    }
    const migrated = buildStateFromLocalStorage();
    cachedState = migrated;
    flushSaveToDisk(migrated);
    return migrated;
  })();

  return hydratePromise;
}

export function patchUiState(
  patch: Partial<
    Pick<
      PersistedUiState,
      | "wallpaper"
      | "appearance"
      | "portadaLayout"
      | "autoBatterySaver"
      | "appProfileRules"
      | "userPresets"
      | "replayEnabled"
      | "replayDurationSecs"
      | "language"
    >
  >,
  immediate = false,
) {
  const base = cachedState ?? buildStateFromLocalStorage();
  const next: PersistedUiState = {
    version: 1,
    wallpaper: patch.wallpaper ?? base.wallpaper,
    appearance: patch.appearance ?? base.appearance,
    portadaLayout: patch.portadaLayout ?? base.portadaLayout ?? DEFAULT_PORTADA_LAYOUT,
    autoBatterySaver:
      typeof patch.autoBatterySaver === "boolean"
        ? patch.autoBatterySaver
        : base.autoBatterySaver,
    appProfileRules: patch.appProfileRules ?? base.appProfileRules,
    userPresets: patch.userPresets ?? base.userPresets,
    replayEnabled:
      typeof patch.replayEnabled === "boolean"
        ? patch.replayEnabled
        : base.replayEnabled,
    replayDurationSecs:
      patch.replayDurationSecs !== undefined
        ? sanitizeReplayDurationSecs(patch.replayDurationSecs)
        : base.replayDurationSecs,
    language:
      patch.language !== undefined
        ? sanitizeLanguagePreference(patch.language)
        : base.language,
  };
  cachedState = next;
  hydratePromise = Promise.resolve(next);

  if (!isInTauri()) return;

  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }

  if (immediate) {
    flushSaveToDisk(next);
  } else {
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      if (cachedState) {
        flushSaveToDisk(cachedState);
      }
    }, 180);
  }
}
