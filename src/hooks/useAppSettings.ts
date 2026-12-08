import { useCallback, useEffect, useState } from "react";
import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  AppSettings,
  MotionPreference,
  TelemetryIntervalMs,
  WindowTransparency,
} from "../types/system";

const SETTINGS_STORAGE_KEY = "klementine.settings.v1";

const DEFAULT_SETTINGS: AppSettings = {
  telemetryIntervalMs: 2000,
  motionPreference: "auto",
  appearanceMode: "adaptive",
  adaptiveColorIntensity: "vivid",
  windowTransparency: "ambient",
  showWelcomeOnStart: true,
  minimizeToTrayOnClose: false,
  pauseWhenHidden: true,
  thermalAlertsEnabled: true,
};

function isValidInterval(val: unknown): val is TelemetryIntervalMs {
  return val === 1000 || val === 2000 || val === 3000;
}

function isValidMotion(val: unknown): val is MotionPreference {
  return val === "auto" || val === "reduced";
}

function isValidAppearance(val: unknown): val is AppearanceMode {
  return val === "dark" || val === "light" || val === "adaptive";
}

function isValidAdaptiveIntensity(val: unknown): val is AdaptiveColorIntensity {
  return val === "subtle" || val === "vivid";
}

function migrateBackdropStyle(val: unknown): WindowTransparency {
  if (val === "solid" || val === "ambient") {
    return val;
  }
  // Migración automática desde versiones anteriores que guardaron "translucent"
  if (val === "translucent") {
    return "solid";
  }
  return DEFAULT_SETTINGS.windowTransparency;
}

function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<
      Omit<AppSettings, "windowTransparency"> & { windowTransparency?: unknown }
    >;
    return {
      telemetryIntervalMs: isValidInterval(parsed.telemetryIntervalMs)
        ? parsed.telemetryIntervalMs
        : DEFAULT_SETTINGS.telemetryIntervalMs,
      motionPreference: isValidMotion(parsed.motionPreference)
        ? parsed.motionPreference
        : DEFAULT_SETTINGS.motionPreference,
      appearanceMode: isValidAppearance(parsed.appearanceMode)
        ? parsed.appearanceMode
        : DEFAULT_SETTINGS.appearanceMode,
      adaptiveColorIntensity: isValidAdaptiveIntensity(
        parsed.adaptiveColorIntensity,
      )
        ? parsed.adaptiveColorIntensity
        : DEFAULT_SETTINGS.adaptiveColorIntensity,
      windowTransparency: migrateBackdropStyle(parsed.windowTransparency),
      showWelcomeOnStart:
        typeof parsed.showWelcomeOnStart === "boolean"
          ? parsed.showWelcomeOnStart
          : DEFAULT_SETTINGS.showWelcomeOnStart,
      minimizeToTrayOnClose:
        typeof parsed.minimizeToTrayOnClose === "boolean"
          ? parsed.minimizeToTrayOnClose
          : DEFAULT_SETTINGS.minimizeToTrayOnClose,
      pauseWhenHidden:
        typeof parsed.pauseWhenHidden === "boolean"
          ? parsed.pauseWhenHidden
          : DEFAULT_SETTINGS.pauseWhenHidden,
      thermalAlertsEnabled:
        typeof parsed.thermalAlertsEnabled === "boolean"
          ? parsed.thermalAlertsEnabled
          : DEFAULT_SETTINGS.thermalAlertsEnabled,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function useAppSettings() {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify(settings),
      );
    } catch (err) {
      console.error("No se pudieron guardar las preferencias:", err);
    }
  }, [settings]);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.motionPreference === "reduced") {
      root.classList.add("reduce-motion");
    } else {
      root.classList.remove("reduce-motion");
    }
    return () => {
      root.classList.remove("reduce-motion");
    };
  }, [settings.motionPreference]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.appearanceMode;
  }, [settings.appearanceMode]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.adaptiveIntensity = settings.adaptiveColorIntensity;
  }, [settings.adaptiveColorIntensity]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.transparency = settings.windowTransparency;
  }, [settings.windowTransparency]);

  const setTelemetryIntervalMs = useCallback((ms: TelemetryIntervalMs) => {
    setSettings((prev) => ({ ...prev, telemetryIntervalMs: ms }));
  }, []);

  const setMotionPreference = useCallback((motion: MotionPreference) => {
    setSettings((prev) => ({ ...prev, motionPreference: motion }));
  }, []);

  const setAppearanceMode = useCallback((appearanceMode: AppearanceMode) => {
    setSettings((prev) => ({ ...prev, appearanceMode }));
  }, []);

  const setAdaptiveColorIntensity = useCallback(
    (adaptiveColorIntensity: AdaptiveColorIntensity) => {
      setSettings((prev) => ({ ...prev, adaptiveColorIntensity }));
    },
    [],
  );

  const setWindowTransparency = useCallback(
    (windowTransparency: WindowTransparency) => {
      setSettings((prev) => ({ ...prev, windowTransparency }));
    },
    [],
  );

  const setShowWelcomeOnStart = useCallback((showWelcomeOnStart: boolean) => {
    setSettings((prev) => ({ ...prev, showWelcomeOnStart }));
  }, []);

  const setMinimizeToTrayOnClose = useCallback((minimizeToTrayOnClose: boolean) => {
    setSettings((prev) => ({ ...prev, minimizeToTrayOnClose }));
  }, []);

  const setPauseWhenHidden = useCallback((pauseWhenHidden: boolean) => {
    setSettings((prev) => ({ ...prev, pauseWhenHidden }));
  }, []);

  const setThermalAlertsEnabled = useCallback((thermalAlertsEnabled: boolean) => {
    setSettings((prev) => ({ ...prev, thermalAlertsEnabled }));
  }, []);

  return {
    settings,
    setTelemetryIntervalMs,
    setMotionPreference,
    setAppearanceMode,
    setAdaptiveColorIntensity,
    setWindowTransparency,
    setShowWelcomeOnStart,
    setMinimizeToTrayOnClose,
    setPauseWhenHidden,
    setThermalAlertsEnabled,
  };
}
