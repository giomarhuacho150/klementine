import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { MiniPillView } from "./components/MiniPillView";
import { PortadaView } from "./components/PortadaView";
import { SettingsModal } from "./components/settings/SettingsModal";
import { SplashScreen } from "./components/SplashScreen";
import { TopOverlay } from "./components/TopOverlay";
import { useAdaptiveTheme } from "./hooks/useAdaptiveTheme";
import { useAppSettings } from "./hooks/useAppSettings";
import { useScreenRecorder } from "./hooks/useScreenRecorder";
import { useSystemMetrics } from "./hooks/useSystemMetrics";
import { useSystemProfile } from "./hooks/useSystemProfile";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import {
  applyUserPresetToHardware,
  doesHardwareMatchPreset,
  formatPresetSummary,
  revertPresetToBalancedAuto,
  useUserPresets,
} from "./hooks/useUserPresets";
import { useWallpapers } from "./hooks/useWallpapers";
import type {
  AutostartStatus,
  CpuLimitMode,
  HardwareState,
  PowerModeId,
  SettingsSection,
  StartupState,
  UserPreset,
} from "./types/system";
import { formatInvokeError } from "./utils/errors";

const THERMAL_ALERT_THRESHOLD_C = 90;
const THERMAL_ALERT_CONSECUTIVE_READINGS = 3;
const THERMAL_ALERT_COOLDOWN_MS = 10 * 60 * 1000;

const DEFAULT_AUTOSTART: AutostartStatus = {
  enabled: false,
  startMinimized: false,
  desktopFilePath: "~/.config/autostart/klementine.desktop",
};

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

function formatPowerModeEs(mode: PowerModeId): string {
  if (mode === "quiet") return "Silencio";
  if (mode === "turbo") return "Turbo";
  return "Equilibrado";
}

function formatCpuModeLabel(mode: CpuLimitMode, maxPerfPct: number): string {
  if (mode === "eco") return "Silencio 50%";
  if (mode === "gaming") return "Equilibrado 90%";
  if (mode === "turbo") return "Turbo 100%";
  return `Manual ${maxPerfPct}%`;
}

export default function App() {
  const {
    settings,
    setAppearanceMode,
    setAdaptiveColorIntensity,
    setWindowTransparency,
    setMinimizeToTrayOnClose,
  } = useAppSettings();

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSection>("Salud del PC");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [editLayoutMode, setEditLayoutMode] = useState(false);
  const [hardwareNotice, setHardwareNotice] = useState<string | null>(null);
  const [autoRunDiagnosticSeq, setAutoRunDiagnosticSeq] = useState(0);
  const [busyPresetId, setBusyPresetId] = useState<string | null>(null);

  // Pantalla de bienvenida (omitida con --minimized, si está desactivada, o al restaurar instancia)
  const [splashDismissed, setSplashDismissed] = useState(
    () => !settings.showWelcomeOnStart,
  );
  const [splashMounted, setSplashMounted] = useState(
    () => settings.showWelcomeOnStart,
  );

  // Estado de ventana, bandeja y Modo Píldora
  const [startupResolved, setStartupResolved] = useState(!isInTauri());
  const [windowHidden, setWindowHidden] = useState(false);
  const [autoPausedOnStart, setAutoPausedOnStart] = useState(false);
  const [manualPaused, setManualPaused] = useState(false);
  const [forceRunWhileHidden, setForceRunWhileHidden] = useState(false);
  const [miniPillMode, setMiniPillMode] = useState(false);
  const [autostart, setAutostart] =
    useState<AutostartStatus>(DEFAULT_AUTOSTART);
  const [autostartBusy, setAutostartBusy] = useState(false);

  const windowHiddenRef = useRef(windowHidden);
  windowHiddenRef.current = windowHidden;
  const noticeTimerRef = useRef<number | null>(null);
  const consecutiveHotRef = useRef(0);
  const lastThermalAlertAtRef = useRef(0);

  const isMonitoringPaused =
    manualPaused ||
    (!forceRunWhileHidden &&
      (autoPausedOnStart || (windowHidden && settings.pauseWhenHidden)));

  const { profile, setProfile } = useSystemProfile();
  const {
    metrics,
    loaded: metricsLoaded,
    refresh: refreshMetrics,
    refreshHardwareState,
    syncHardwareState,
  } = useSystemMetrics(
    settings.telemetryIntervalMs,
    !startupResolved || isMonitoringPaused,
  );

  const {
    updateInfo,
    checkingUpdates,
    installingUpdate,
    updateProgress,
    installResult,
    installError,
    checkForUpdates,
    installUpdate,
    restartApp,
  } = useUpdateChecker(startupResolved && !windowHidden);

  const {
    slides,
    currentSlide,
    currentIndex,
    totalSlides,
    folderName,
    isDefaultWallpaper,
    goPrevious,
    goNext,
    selectSlide,
    selectUserFolder,
    resetToDefault,
  } = useWallpapers();

  const {
    presets,
    activePresetId,
    setActivePresetId,
    clearActivePreset,
    canAddMore: canAddPreset,
    createPreset,
    updatePreset,
    deletePreset,
    resetPresets,
  } = useUserPresets();

  useAdaptiveTheme(
    settings.appearanceMode,
    settings.adaptiveColorIntensity,
    currentSlide,
  );

  const handleHardwareNotice = useCallback((message: string | null) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setHardwareNotice(message);
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        setHardwareNotice(null);
        noticeTimerRef.current = null;
      }, 5500);
    }
  }, []);

  const {
    status: recorderStatus,
    liveElapsedSecs,
    lastFinished: recorderFinished,
    missingComponentMsg: recorderMissingMsg,
    startRecording,
    togglePause: togglePauseRecording,
    stopRecording,
    launchSpectacle,
    openRecordingsFolder,
    openRecordingFile,
    dismissFinished: dismissRecorderFinished,
    dismissMissing: dismissRecorderMissing,
  } = useScreenRecorder(handleHardwareNotice);

  // Si el hardware real cambió externamente y ya no coincide con el perfil rápido activo, limpiar resaltado
  useEffect(() => {
    if (!activePresetId || busyPresetId) return;
    const activePreset = presets.find((p) => p.id === activePresetId);
    if (!activePreset || !doesHardwareMatchPreset(activePreset, metrics.hardware)) {
      clearActivePreset();
    }
  }, [activePresetId, busyPresetId, clearActivePreset, metrics.hardware, presets]);

  // Carga estado inicial desde Rust y listeners de bandeja / single-instance / hardware
  useEffect(() => {
    if (!isInTauri()) return;
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];

    void invoke<StartupState>("get_startup_state")
      .then((startup) => {
        if (cancelled) return;
        if (startup.startedMinimized) {
          setSplashDismissed(true);
          setSplashMounted(false);
          setWindowHidden(true);
          setAutoPausedOnStart(true);
        } else {
          setWindowHidden(!startup.windowVisible);
        }
        setMiniPillMode(startup.miniPillMode);
        setStartupResolved(true);
      })
      .catch(() => {
        if (!cancelled) setStartupResolved(true);
      });

    void invoke<AutostartStatus>("get_autostart_status")
      .then((status) => {
        if (!cancelled) setAutostart(status);
      })
      .catch(() => {});

    const registerListeners = async () => {
      try {
        unlisteners.push(
          await listen<{ visible: boolean }>(
            "klementine://window-visibility",
            (event) => {
              const visible = event.payload.visible;
              setWindowHidden(!visible);
              setForceRunWhileHidden(false);
              if (visible) {
                setAutoPausedOnStart(false);
              }
            },
          ),
        );

        unlisteners.push(
          await listen<{ dismissSplash: boolean }>(
            "klementine://window-restored",
            (event) => {
              setWindowHidden(false);
              setAutoPausedOnStart(false);
              setForceRunWhileHidden(false);
              if (event.payload.dismissSplash) {
                setSplashDismissed(true);
                setSplashMounted(false);
              }
              void refreshHardwareState();
            },
          ),
        );

        unlisteners.push(
          await listen<{ enabled: boolean }>(
            "klementine://mini-pill-changed",
            (event) => {
              setMiniPillMode(event.payload.enabled);
              if (event.payload.enabled) {
                setPaletteOpen(false);
                setSettingsOpen(false);
                setEditLayoutMode(false);
              }
            },
          ),
        );

        unlisteners.push(
          await listen<{ paused: boolean }>(
            "klementine://monitoring-paused",
            (event) => {
              const nextPaused = event.payload.paused;
              if (nextPaused) {
                setManualPaused(true);
                setForceRunWhileHidden(false);
              } else {
                setManualPaused(false);
                setAutoPausedOnStart(false);
                if (windowHiddenRef.current) {
                  setForceRunWhileHidden(true);
                }
              }
            },
          ),
        );

        unlisteners.push(
          await listen<HardwareState>("klementine://hardware-changed", (event) => {
            syncHardwareState(event.payload);
          }),
        );

        unlisteners.push(
          await listen("klementine://preset-cleared", () => {
            clearActivePreset();
          }),
        );

        unlisteners.push(
          await listen<{ message: string }>(
            "klementine://tray-notice",
            (event) => {
              if (event.payload.message) {
                handleHardwareNotice(event.payload.message);
              }
            },
          ),
        );
      } catch (err) {
        console.error("No se pudieron registrar eventos nativos:", err);
      }
    };

    void registerListeners();

    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [
    clearActivePreset,
    handleHardwareNotice,
    refreshHardwareState,
    syncHardwareState,
  ]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Sincroniza "Minimizar a la bandeja al cerrar" con Rust
  useEffect(() => {
    if (!isInTauri()) return;
    void invoke("set_background_behavior", {
      minimizeToTrayOnClose: settings.minimizeToTrayOnClose,
    }).catch(() => {});
  }, [settings.minimizeToTrayOnClose]);

  // Sincroniza tooltip dinámico de la bandeja con perfil activo y temperaturas reales
  useEffect(() => {
    if (!isInTauri() || !startupResolved) return;
    void invoke("update_tray_status", {
      cpuTempC: metricsLoaded ? metrics.cpuTempC : null,
      gpuTempC: metricsLoaded ? metrics.gpuTempC : null,
      dgpuSuspended: metrics.dgpuSuspended,
      paused: isMonitoringPaused,
      profileLabel: formatPowerModeEs(metrics.hardware.powerMode),
    }).catch(() => {});
  }, [
    isMonitoringPaused,
    metrics.cpuTempC,
    metrics.dgpuSuspended,
    metrics.gpuTempC,
    metrics.hardware.powerMode,
    metricsLoaded,
    startupResolved,
  ]);

  // Alertas térmicas discretas (> 90 °C sostenidos)
  useEffect(() => {
    if (!metricsLoaded || isMonitoringPaused || !settings.thermalAlertsEnabled) {
      consecutiveHotRef.current = 0;
      return;
    }

    if (metrics.cpuTempC > THERMAL_ALERT_THRESHOLD_C) {
      consecutiveHotRef.current += 1;
      if (consecutiveHotRef.current >= THERMAL_ALERT_CONSECUTIVE_READINGS) {
        const now = Date.now();
        if (now - lastThermalAlertAtRef.current >= THERMAL_ALERT_COOLDOWN_MS) {
          lastThermalAlertAtRef.current = now;
          consecutiveHotRef.current = 0;
          const profileLabel = formatCpuModeLabel(
            metrics.hardware.cpuLimitMode,
            metrics.hardware.cpuMaxPerfPct,
          );
          if (isInTauri()) {
            void invoke("send_thermal_notification", {
              tempC: Math.round(metrics.cpuTempC),
              profileLabel,
            }).catch(() => {});
          }
          handleHardwareNotice(
            `Alerta térmica: CPU a ${Math.round(metrics.cpuTempC)} °C sostenidos.`,
          );
        }
      }
    } else {
      consecutiveHotRef.current = 0;
    }
  }, [
    handleHardwareNotice,
    isMonitoringPaused,
    metrics.cpuTempC,
    metrics.hardware.cpuLimitMode,
    metrics.hardware.cpuMaxPerfPct,
    metricsLoaded,
    settings.thermalAlertsEnabled,
  ]);

  const handleDismissSplash = useCallback(() => {
    setSplashDismissed(true);
  }, []);

  useEffect(() => {
    if (!splashDismissed || !splashMounted) return;
    const delayMs = settings.motionPreference === "reduced" ? 40 : 520;
    const t = window.setTimeout(() => setSplashMounted(false), delayMs);
    return () => window.clearTimeout(t);
  }, [settings.motionPreference, splashDismissed, splashMounted]);

  const canControlFans =
    profile?.capabilities.fanControl ?? metrics.hardware.nitroSenseAvailable;

  // Acciones de hardware centralizadas (limpian el perfil rápido activo si el usuario cambia controles manuales)
  const handleSelectPowerMode = useCallback(
    async (mode: PowerModeId) => {
      clearActivePreset();
      try {
        const updated = await invoke<HardwareState>("set_power_mode", { mode });
        syncHardwareState(updated);
        if (!isMonitoringPaused) await refreshMetrics();
        handleHardwareNotice(`Perfil ${formatPowerModeEs(mode)} aplicado.`);
      } catch (err) {
        handleHardwareNotice(formatInvokeError(err));
      }
    },
    [
      clearActivePreset,
      handleHardwareNotice,
      isMonitoringPaused,
      refreshMetrics,
      syncHardwareState,
    ],
  );

  const handleSetCpuLimit = useCallback(
    async (mode: Exclude<CpuLimitMode, "custom">) => {
      clearActivePreset();
      try {
        const updated = await invoke<HardwareState>("set_cpu_limit", {
          mode,
          customPct: null,
        });
        syncHardwareState(updated);
        if (!isMonitoringPaused) await refreshMetrics();
        const label =
          mode === "eco"
            ? "Silencio (50%)"
            : mode === "gaming"
              ? "Equilibrado (90%)"
              : "Turbo (100%)";
        handleHardwareNotice(`Modo ${label} aplicado.`);
      } catch (err) {
        handleHardwareNotice(formatInvokeError(err));
      }
    },
    [
      clearActivePreset,
      handleHardwareNotice,
      isMonitoringPaused,
      refreshMetrics,
      syncHardwareState,
    ],
  );

  const handleSetFanSpeeds = useCallback(
    async (cpuPct: number, gpuPct: number, label: string) => {
      clearActivePreset();
      try {
        const updated = await invoke<HardwareState>("set_fan_speeds", {
          cpuPct,
          gpuPct,
        });
        syncHardwareState(updated);
        if (!isMonitoringPaused) await refreshMetrics();
        handleHardwareNotice(label);
      } catch (err) {
        handleHardwareNotice(formatInvokeError(err));
      }
    },
    [
      clearActivePreset,
      handleHardwareNotice,
      isMonitoringPaused,
      refreshMetrics,
      syncHardwareState,
    ],
  );

  const handleToggleCpuTurbo = useCallback(async () => {
    const turboOn = metrics.hardware.cpuLimitMode !== "eco";
    await handleSetCpuLimit(turboOn ? "eco" : "gaming");
  }, [handleSetCpuLimit, metrics.hardware.cpuLimitMode]);

  const handleSetFanPreset = useCallback(
    async (mode: "auto" | "breeze" | "turbo") => {
      const pct = mode === "auto" ? 0 : mode === "breeze" ? 50 : 100;
      const label =
        mode === "auto"
          ? "Ventiladores ajustados a Auto."
          : mode === "breeze"
            ? "Ventiladores ajustados a Brisa (50%)."
            : "Ventiladores ajustados a Max Fan (100%).";
      await handleSetFanSpeeds(pct, pct, label);
    },
    [handleSetFanSpeeds],
  );

  const handleToggleBatteryLimiter = useCallback(async () => {
    const nextEnabled = !metrics.hardware.batteryLimiter;
    try {
      const updated = await invoke<HardwareState>("set_battery_limiter", {
        enabled: nextEnabled,
      });
      syncHardwareState(updated);
      if (!isMonitoringPaused) await refreshMetrics();
      handleHardwareNotice(
        nextEnabled
          ? "Batería limitada al 80%."
          : "Límite de batería al 80% desactivado.",
      );
    } catch (err) {
      handleHardwareNotice(formatInvokeError(err));
    }
  }, [
    handleHardwareNotice,
    isMonitoringPaused,
    metrics.hardware.batteryLimiter,
    refreshMetrics,
    syncHardwareState,
  ]);

  const handleToggleMaxFan = useCallback(async () => {
    const nextEnabled = !metrics.hardware.maxFan;
    clearActivePreset();
    try {
      const updated = await invoke<HardwareState>("set_max_fan", {
        enabled: nextEnabled,
      });
      syncHardwareState(updated);
      if (!isMonitoringPaused) await refreshMetrics();
      handleHardwareNotice(
        nextEnabled
          ? "Max Fan activado (100%)."
          : "Max Fan desactivado · Ventiladores en Auto.",
      );
    } catch (err) {
      handleHardwareNotice(formatInvokeError(err));
    }
  }, [
    clearActivePreset,
    handleHardwareNotice,
    isMonitoringPaused,
    metrics.hardware.maxFan,
    refreshMetrics,
    syncHardwareState,
  ]);

  // Bug 5: Clicar un perfil rápido ya activo lo desactiva volviendo a Equilibrado + Auto
  const handleTogglePreset = useCallback(
    async (preset: UserPreset) => {
      if (busyPresetId) return;
      const isAlreadyActive = activePresetId === preset.id;
      setBusyPresetId(preset.id);

      try {
        if (isAlreadyActive) {
          const updated = await revertPresetToBalancedAuto();
          syncHardwareState(updated);
          clearActivePreset();
          if (!isMonitoringPaused) await refreshMetrics();
          handleHardwareNotice(
            `«${preset.name}» desactivado · Vuelto a Equilibrado y Auto.`,
          );
        } else {
          const updated = await applyUserPresetToHardware(preset, canControlFans);
          syncHardwareState(updated);
          setActivePresetId(preset.id);
          if (!isMonitoringPaused) await refreshMetrics();
          handleHardwareNotice(
            `«${preset.name}» activado (${formatPresetSummary(preset)}).`,
          );
        }
      } catch (err) {
        handleHardwareNotice(formatInvokeError(err));
      } finally {
        setBusyPresetId(null);
      }
    },
    [
      activePresetId,
      busyPresetId,
      canControlFans,
      clearActivePreset,
      handleHardwareNotice,
      isMonitoringPaused,
      refreshMetrics,
      setActivePresetId,
      syncHardwareState,
    ],
  );

  const openSettingsAt = useCallback((section: SettingsSection) => {
    setSettingsSection(section);
    setSettingsOpen(true);
    setPaletteOpen(false);
  }, []);

  const handleToggleMiniPill = useCallback(
    (forceValue?: boolean) => {
      const target = forceValue ?? !miniPillMode;
      setPaletteOpen(false);
      if (target) setSettingsOpen(false);
      if (isInTauri()) {
        void invoke<boolean>("set_mini_pill_mode", { enabled: target })
          .then((res) => setMiniPillMode(res))
          .catch((err) => handleHardwareNotice(formatInvokeError(err)));
      } else {
        setMiniPillMode(target);
      }
    },
    [handleHardwareNotice, miniPillMode],
  );

  const handleToggleMonitoringPause = useCallback(() => {
    if (isMonitoringPaused) {
      setManualPaused(false);
      setAutoPausedOnStart(false);
      if (windowHiddenRef.current) setForceRunWhileHidden(true);
      handleHardwareNotice("Lectura de sensores reanudada.");
    } else {
      setManualPaused(true);
      setForceRunWhileHidden(false);
      handleHardwareNotice("Lectura de sensores en pausa.");
    }
  }, [handleHardwareNotice, isMonitoringPaused]);

  const handleToggleAutostart = useCallback(
    (enabled: boolean) => {
      const nextMinimized = enabled ? autostart.startMinimized : false;
      if (!isInTauri()) {
        setAutostart((prev) => ({
          ...prev,
          enabled,
          startMinimized: nextMinimized,
        }));
        return;
      }
      setAutostartBusy(true);
      void invoke<AutostartStatus>("set_autostart", {
        enabled,
        startMinimized: nextMinimized,
      })
        .then((status) => setAutostart(status))
        .catch((err) => handleHardwareNotice(formatInvokeError(err)))
        .finally(() => setAutostartBusy(false));
    },
    [autostart.startMinimized, handleHardwareNotice],
  );

  const handleToggleStartMinimized = useCallback(
    (startMinimized: boolean) => {
      if (!autostart.enabled) return;
      if (!isInTauri()) {
        setAutostart((prev) => ({ ...prev, startMinimized }));
        return;
      }
      setAutostartBusy(true);
      void invoke<AutostartStatus>("set_autostart", {
        enabled: true,
        startMinimized,
      })
        .then((status) => setAutostart(status))
        .catch((err) => handleHardwareNotice(formatInvokeError(err)))
        .finally(() => setAutostartBusy(false));
    },
    [autostart.enabled, handleHardwareNotice],
  );

  const splashBlocking = splashMounted && !splashDismissed;

  // Atajos de teclado globales (Ctrl+, Ajustes, Ctrl+K Paleta, ←/→ fondos en Portada, Esc salir de Píldora)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (splashBlocking) return;

      if (miniPillMode) {
        if (e.key === "Escape") {
          e.preventDefault();
          handleToggleMiniPill(false);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSettingsOpen(false);
        setEditLayoutMode(false);
        setPaletteOpen((prev) => !prev);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ",") {
        e.preventDefault();
        setPaletteOpen(false);
        setEditLayoutMode(false);
        setSettingsOpen((prev) => !prev);
        return;
      }

      if (editLayoutMode && e.key === "Escape") {
        e.preventDefault();
        setEditLayoutMode(false);
        return;
      }

      if (paletteOpen || settingsOpen || editLayoutMode) return;
      if (isEditableTarget(e.target)) return;

      if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          goPrevious();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goNext();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    editLayoutMode,
    goNext,
    goPrevious,
    handleToggleMiniPill,
    miniPillMode,
    paletteOpen,
    settingsOpen,
    splashBlocking,
  ]);

  if (miniPillMode) {
    return (
      <MiniPillView
        metrics={metrics}
        paused={isMonitoringPaused}
        recorderStatus={recorderStatus}
        liveElapsedSecs={liveElapsedSecs}
        lastFinished={recorderFinished}
        missingComponentMsg={recorderMissingMsg}
        onStartRecording={startRecording}
        onTogglePauseRecording={togglePauseRecording}
        onStopRecording={stopRecording}
        onLaunchSpectacle={launchSpectacle}
        onOpenRecordingsFolder={openRecordingsFolder}
        onOpenRecordingFile={openRecordingFile}
        onDismissFinished={dismissRecorderFinished}
        onDismissMissing={dismissRecorderMissing}
        onOpenComponentsSettings={() => {
          handleToggleMiniPill(false);
          openSettingsAt("Componentes");
        }}
        onSelectCpuMode={handleSetCpuLimit}
        onRestoreWindow={() => handleToggleMiniPill(false)}
      />
    );
  }

  const deviceSubtitle = profile?.modelName || metrics.productName || "Linux";

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden">
      {splashMounted && startupResolved ? (
        <SplashScreen visible={!splashDismissed} onStart={handleDismissSplash} />
      ) : null}

      <TopOverlay
        deviceSubtitle={deviceSubtitle}
        updateAvailable={Boolean(updateInfo?.updateAvailable)}
        settingsOpen={settingsOpen}
        editLayoutMode={editLayoutMode}
        onToggleEditLayout={() => {
          setSettingsOpen(false);
          setPaletteOpen(false);
          setEditLayoutMode((prev) => !prev);
        }}
        onOpenSettings={() => {
          setEditLayoutMode(false);
          setSettingsOpen((prev) => !prev);
        }}
        onOpenCommandPalette={() => {
          setSettingsOpen(false);
          setEditLayoutMode(false);
          setPaletteOpen(true);
        }}
      />

      <PortadaView
        metrics={metrics}
        profile={profile}
        currentSlide={currentSlide}
        totalSlides={totalSlides}
        folderName={folderName}
        presets={presets}
        activePresetId={activePresetId}
        busyPresetId={busyPresetId}
        canAddPreset={canAddPreset}
        editLayoutMode={editLayoutMode}
        onExitEditLayout={() => setEditLayoutMode(false)}
        recorderStatus={recorderStatus}
        liveElapsedSecs={liveElapsedSecs}
        recorderFinished={recorderFinished}
        recorderMissingMsg={recorderMissingMsg}
        hardwareNotice={hardwareNotice}
        onPreviousWallpaper={goPrevious}
        onNextWallpaper={goNext}
        onSelectWallpaperFolder={selectUserFolder}
        onSelectPowerMode={handleSelectPowerMode}
        onSetCpuLimit={handleSetCpuLimit}
        onToggleCpuTurbo={handleToggleCpuTurbo}
        onSetFanSpeeds={handleSetFanSpeeds}
        onToggleBatteryLimiter={handleToggleBatteryLimiter}
        onToggleMaxFan={handleToggleMaxFan}
        onTogglePreset={handleTogglePreset}
        onCreatePreset={createPreset}
        onUpdatePreset={updatePreset}
        onDeletePreset={deletePreset}
        onResetPresets={resetPresets}
        onStartRecording={startRecording}
        onTogglePauseRecording={togglePauseRecording}
        onStopRecording={stopRecording}
        onLaunchSpectacle={launchSpectacle}
        onOpenRecordingsFolder={openRecordingsFolder}
        onOpenRecordingFile={openRecordingFile}
        onDismissRecorderFinished={dismissRecorderFinished}
        onDismissRecorderMissing={dismissRecorderMissing}
        onOpenComponents={() => openSettingsAt("Componentes")}
        onEnterMiniPill={() => handleToggleMiniPill(true)}
      />

      <SettingsModal
        open={settingsOpen}
        activeSection={settingsSection}
        onChangeSection={setSettingsSection}
        onClose={() => setSettingsOpen(false)}
        metrics={metrics}
        profile={profile}
        settings={settings}
        autostart={autostart}
        autostartBusy={autostartBusy}
        slides={slides}
        currentSlideIndex={currentIndex}
        folderName={folderName}
        isDefaultWallpaper={isDefaultWallpaper}
        autoRunDiagnosticSeq={autoRunDiagnosticSeq}
        updateInfo={updateInfo}
        checkingUpdates={checkingUpdates}
        installingUpdate={installingUpdate}
        updateProgress={updateProgress}
        installResult={installResult}
        installError={installError}
        onSyncHardwareState={syncHardwareState}
        onSyncProfile={setProfile}
        onClearActivePreset={clearActivePreset}
        onRefreshMetrics={refreshMetrics}
        onSelectWallpaperFolder={selectUserFolder}
        onSelectWallpaperSlide={selectSlide}
        onResetWallpaperToDefault={resetToDefault}
        onChangeAppearanceMode={setAppearanceMode}
        onChangeAdaptiveColorIntensity={setAdaptiveColorIntensity}
        onChangeWindowTransparency={setWindowTransparency}
        onToggleAutostart={handleToggleAutostart}
        onToggleStartMinimized={handleToggleStartMinimized}
        onToggleMinimizeToTray={setMinimizeToTrayOnClose}
        onCheckForUpdates={checkForUpdates}
        onInstallUpdate={installUpdate}
        onRestartApp={restartApp}
        onHardwareNotice={handleHardwareNotice}
      />

      <CommandPalette
        open={paletteOpen}
        settings={settings}
        metrics={metrics}
        profile={profile}
        presets={presets}
        activePresetId={activePresetId}
        miniPillMode={miniPillMode}
        monitoringPaused={isMonitoringPaused}
        onClose={() => setPaletteOpen(false)}
        onOpenSettingsSection={openSettingsAt}
        onRunDeepDiagnostic={() => {
          openSettingsAt("Salud del PC");
          setAutoRunDiagnosticSeq((seq) => seq + 1);
        }}
        onCheckForUpdates={() => {
          openSettingsAt("Actualizaciones");
          void checkForUpdates(true);
        }}
        onToggleMiniPill={() => handleToggleMiniPill()}
        onToggleMonitoringPause={handleToggleMonitoringPause}
        onSelectPowerMode={handleSelectPowerMode}
        onSetFanPreset={handleSetFanPreset}
        onToggleBatteryLimiter={handleToggleBatteryLimiter}
        onToggleUserPreset={handleTogglePreset}
        onChangeAppearanceMode={setAppearanceMode}
        onChangeWindowTransparency={setWindowTransparency}
      />
    </div>
  );
}
