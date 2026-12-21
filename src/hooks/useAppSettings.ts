import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  AppSettings,
  LanguagePreference,
  MotionPreference,
  ReplayDurationSecs,
  SurfaceStyle,
  TelemetryIntervalMs,
  WindowTransparency,
} from "../types/system";
import { setWallpaperPositionY } from "../utils/glassSync";
import {
  hydrateUiState,
  patchUiState,
  sanitizeLanguagePreference,
  sanitizeReplayDurationSecs,
} from "../utils/uiStateStore";

const SETTINGS_STORAGE_KEY = "klementine.settings.v1";

export const SURFACE_PRESET_OPACITY: Record<SurfaceStyle, number> = {
  crystal: 36,
  smoked: 54,
  matte: 84,
};

const DEFAULT_SETTINGS: AppSettings = {
  telemetryIntervalMs: 2000,
  motionPreference: "auto",
  appearanceMode: "adaptive",
  adaptiveColorIntensity: "vivid",
  windowTransparency: "ambient",
  surfaceStyle: "smoked",
  glassOpacity: SURFACE_PRESET_OPACITY.smoked,
  ambientTint: 65,
  borderGlow: true,
  wallpaperPositionY: 28,
  showWelcomeOnStart: false,
  minimizeToTrayOnClose: false,
  autoBatterySaver: false,
  pauseWhenHidden: true,
  thermalAlertsEnabled: true,
  replayEnabled: false,
  replayDurationSecs: 30,
  language: "auto",
};

function isValidAppearance(val: unknown): val is AppearanceMode {
  return val === "dark" || val === "light" || val === "adaptive";
}

function isValidSurfaceStyle(val: unknown): val is SurfaceStyle {
  return val === "crystal" || val === "smoked" || val === "matte";
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.round(Math.max(min, Math.min(max, val)));
}

function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<
      Record<keyof AppSettings, unknown>
    >;

    const surfaceStyle: SurfaceStyle = isValidSurfaceStyle(parsed.surfaceStyle)
      ? parsed.surfaceStyle
      : parsed.windowTransparency === "solid"
        ? "matte"
        : DEFAULT_SETTINGS.surfaceStyle;

    const glassOpacity = clampInt(
      parsed.glassOpacity,
      25,
      90,
      SURFACE_PRESET_OPACITY[surfaceStyle],
    );

    const ambientTint = clampInt(
      parsed.ambientTint,
      0,
      100,
      parsed.adaptiveColorIntensity === "subtle"
        ? 35
        : DEFAULT_SETTINGS.ambientTint,
    );

    const borderGlow =
      typeof parsed.borderGlow === "boolean"
        ? parsed.borderGlow
        : DEFAULT_SETTINGS.borderGlow;

    const wallpaperPositionY = clampInt(
      parsed.wallpaperPositionY,
      0,
      100,
      DEFAULT_SETTINGS.wallpaperPositionY,
    );

    const adaptiveColorIntensity: AdaptiveColorIntensity =
      ambientTint < 45 ? "subtle" : "vivid";
    const windowTransparency: WindowTransparency =
      surfaceStyle === "matte" ? "solid" : "ambient";

    return {
      telemetryIntervalMs: 2000,
      motionPreference: "auto",
      appearanceMode: isValidAppearance(parsed.appearanceMode)
        ? parsed.appearanceMode
        : DEFAULT_SETTINGS.appearanceMode,
      adaptiveColorIntensity,
      windowTransparency,
      surfaceStyle,
      glassOpacity,
      ambientTint,
      borderGlow,
      wallpaperPositionY,
      showWelcomeOnStart: false,
      minimizeToTrayOnClose:
        typeof parsed.minimizeToTrayOnClose === "boolean"
          ? parsed.minimizeToTrayOnClose
          : DEFAULT_SETTINGS.minimizeToTrayOnClose,
      autoBatterySaver:
        typeof parsed.autoBatterySaver === "boolean"
          ? parsed.autoBatterySaver
          : DEFAULT_SETTINGS.autoBatterySaver,
      pauseWhenHidden: true,
      thermalAlertsEnabled: true,
      replayEnabled:
        typeof parsed.replayEnabled === "boolean"
          ? parsed.replayEnabled
          : DEFAULT_SETTINGS.replayEnabled,
      replayDurationSecs: sanitizeReplayDurationSecs(parsed.replayDurationSecs),
      language: sanitizeLanguagePreference(parsed.language),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function useAppSettings() {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const hydratedRef = useRef(false);

  // Hidrata preferencias de apariencia desde ~/.config/klementine/ui-state.json
  useEffect(() => {
    let cancelled = false;
    void hydrateUiState().then((disk) => {
      if (cancelled) return;
      hydratedRef.current = true;
      setSettings((prev) => ({
        ...prev,
        appearanceMode: disk.appearance.appearanceMode,
        adaptiveColorIntensity: disk.appearance.adaptiveColorIntensity,
        windowTransparency: disk.appearance.windowTransparency,
        surfaceStyle: disk.appearance.surfaceStyle,
        glassOpacity: disk.appearance.glassOpacity,
        ambientTint: disk.appearance.ambientTint,
        borderGlow: disk.appearance.borderGlow,
        wallpaperPositionY: disk.appearance.wallpaperPositionY,
        minimizeToTrayOnClose: disk.appearance.minimizeToTrayOnClose,
        autoBatterySaver: disk.autoBatterySaver,
        replayEnabled: disk.replayEnabled,
        replayDurationSecs: disk.replayDurationSecs,
        language: disk.language,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify(settings),
      );
    } catch (err) {
      console.error("No se pudieron guardar las preferencias:", err);
    }
    if (hydratedRef.current) {
      patchUiState(
        {
          appearance: {
            appearanceMode: settings.appearanceMode,
            adaptiveColorIntensity: settings.ambientTint < 45 ? "subtle" : "vivid",
            windowTransparency:
              settings.surfaceStyle === "matte" ? "solid" : "ambient",
            minimizeToTrayOnClose: settings.minimizeToTrayOnClose,
            surfaceStyle: settings.surfaceStyle,
            glassOpacity: settings.glassOpacity,
            ambientTint: settings.ambientTint,
            borderGlow: settings.borderGlow,
            wallpaperPositionY: settings.wallpaperPositionY,
          },
          autoBatterySaver: settings.autoBatterySaver,
          replayEnabled: settings.replayEnabled,
          replayDurationSecs: settings.replayDurationSecs,
          language: settings.language,
        },
        false,
      );
    }
  }, [settings]);

  useEffect(() => {
    const root = document.documentElement;
    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const applyMotion = () => {
      if (settings.motionPreference === "reduced" || mq?.matches) {
        root.classList.add("reduce-motion");
      } else {
        root.classList.remove("reduce-motion");
      }
    };
    applyMotion();
    mq?.addEventListener?.("change", applyMotion);
    return () => {
      mq?.removeEventListener?.("change", applyMotion);
      root.classList.remove("reduce-motion");
    };
  }, [settings.motionPreference]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.appearanceMode;
  }, [settings.appearanceMode]);

  useEffect(() => {
    document.documentElement.dataset.surface = settings.surfaceStyle;
    document.documentElement.dataset.transparency =
      settings.surfaceStyle === "matte" ? "solid" : "ambient";
  }, [settings.surfaceStyle]);

  useEffect(() => {
    document.documentElement.dataset.borderGlow = settings.borderGlow
      ? "on"
      : "off";
  }, [settings.borderGlow]);

  useEffect(() => {
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty(
      "--km-glass-opacity",
      (settings.glassOpacity / 100).toFixed(3),
    );
    rootStyle.setProperty(
      "--km-ambient-tint",
      (settings.ambientTint / 100).toFixed(3),
    );
  }, [settings.glassOpacity, settings.ambientTint]);

  useEffect(() => {
    setWallpaperPositionY(settings.wallpaperPositionY);
  }, [settings.wallpaperPositionY]);

  const setTelemetryIntervalMs = useCallback((ms: TelemetryIntervalMs) => {
    setSettings((prev) => ({ ...prev, telemetryIntervalMs: ms }));
  }, []);

  const setMotionPreference = useCallback((motion: MotionPreference) => {
    setSettings((prev) => ({ ...prev, motionPreference: motion }));
  }, []);

  const setAppearanceMode = useCallback((appearanceMode: AppearanceMode) => {
    setSettings((prev) => ({ ...prev, appearanceMode }));
  }, []);

  const setSurfaceStyle = useCallback((surfaceStyle: SurfaceStyle) => {
    setSettings((prev) => ({
      ...prev,
      surfaceStyle,
      glassOpacity: SURFACE_PRESET_OPACITY[surfaceStyle],
      windowTransparency: surfaceStyle === "matte" ? "solid" : "ambient",
    }));
  }, []);

  const setGlassOpacity = useCallback((opacity: number) => {
    const clamped = clampInt(opacity, 25, 90, SURFACE_PRESET_OPACITY.smoked);
    setSettings((prev) => ({ ...prev, glassOpacity: clamped }));
  }, []);

  const setAmbientTint = useCallback((tint: number) => {
    const clamped = clampInt(tint, 0, 100, DEFAULT_SETTINGS.ambientTint);
    setSettings((prev) => ({
      ...prev,
      ambientTint: clamped,
      adaptiveColorIntensity: clamped < 45 ? "subtle" : "vivid",
    }));
  }, []);

  const setBorderGlow = useCallback((borderGlow: boolean) => {
    setSettings((prev) => ({ ...prev, borderGlow }));
  }, []);

  const setWallpaperPositionYSetting = useCallback((posY: number) => {
    const clamped = clampInt(posY, 0, 100, DEFAULT_SETTINGS.wallpaperPositionY);
    setSettings((prev) => ({ ...prev, wallpaperPositionY: clamped }));
  }, []);

  const setShowWelcomeOnStart = useCallback((showWelcomeOnStart: boolean) => {
    setSettings((prev) => ({ ...prev, showWelcomeOnStart }));
  }, []);

  const setMinimizeToTrayOnClose = useCallback(
    (minimizeToTrayOnClose: boolean) => {
      setSettings((prev) => ({ ...prev, minimizeToTrayOnClose }));
    },
    [],
  );

  const setAutoBatterySaver = useCallback((autoBatterySaver: boolean) => {
    setSettings((prev) => ({ ...prev, autoBatterySaver }));
  }, []);

  const setPauseWhenHidden = useCallback((pauseWhenHidden: boolean) => {
    setSettings((prev) => ({ ...prev, pauseWhenHidden }));
  }, []);

  const setThermalAlertsEnabled = useCallback((thermalAlertsEnabled: boolean) => {
    setSettings((prev) => ({ ...prev, thermalAlertsEnabled }));
  }, []);

  const setReplayEnabled = useCallback((replayEnabled: boolean) => {
    setSettings((prev) => ({ ...prev, replayEnabled }));
  }, []);

  const setReplayDurationSecs = useCallback((secs: ReplayDurationSecs) => {
    const valid = sanitizeReplayDurationSecs(secs);
    setSettings((prev) => ({ ...prev, replayDurationSecs: valid }));
  }, []);

  const setLanguage = useCallback((language: LanguagePreference) => {
    const valid = sanitizeLanguagePreference(language);
    setSettings((prev) => ({ ...prev, language: valid }));
  }, []);

  return {
    settings,
    setTelemetryIntervalMs,
    setMotionPreference,
    setAppearanceMode,
    setSurfaceStyle,
    setGlassOpacity,
    setAmbientTint,
    setBorderGlow,
    setWallpaperPositionY: setWallpaperPositionYSetting,
    setShowWelcomeOnStart,
    setMinimizeToTrayOnClose,
    setAutoBatterySaver,
    setPauseWhenHidden,
    setThermalAlertsEnabled,
    setReplayEnabled,
    setReplayDurationSecs,
    setLanguage,
  };
}
