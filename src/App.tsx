import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { MiniPillView } from "./components/MiniPillView";
import { PortadaView } from "./components/PortadaView";
import { SettingsModal } from "./components/settings/SettingsModal";
import { SplashScreen } from "./components/SplashScreen";
import { TopOverlay } from "./components/TopOverlay";
import { useAdaptiveTheme } from "./hooks/useAdaptiveTheme";
import { useAppSettings } from "./hooks/useAppSettings";
import { useFanArbiter } from "./hooks/useFanArbiter";
import { resetPortadaLayoutNow } from "./hooks/usePortadaWidgets";
import { useScreenRecorder } from "./hooks/useScreenRecorder";
import { useSystemMetrics } from "./hooks/useSystemMetrics";
import { useSystemProfile } from "./hooks/useSystemProfile";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import {
    applyUserPresetToHardware,
    doesHardwareMatchPreset,
    revertPresetToBalancedAuto,
    useUserPresets,
} from "./hooks/useUserPresets";
import { useWallpapers } from "./hooks/useWallpapers";
import { I18nProvider, useI18n } from "./i18n";
import type {
    AppearanceMode,
    AppSettings,
    AutostartStatus,
    CpuLimitMode,
    FanCurveConfig,
    FanModeId,
    HardwareState,
    LanguagePreference,
    PowerModeId,
    ReplayDurationSecs,
    SettingsSection,
    StartupState,
    SurfaceStyle,
    UserPreset,
} from "./types/system";
import { formatInvokeError } from "./utils/errors";
import { setGlassSyncPaused, syncAllGlassSurfacesNow } from "./utils/glassSync";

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

interface AppShellProps {
    settings: AppSettings;
    setAppearanceMode: (mode: AppearanceMode) => void;
    setSurfaceStyle: (style: SurfaceStyle) => void;
    setGlassOpacity: (opacity: number) => void;
    setAmbientTint: (tint: number) => void;
    setBorderGlow: (enabled: boolean) => void;
    setWallpaperPositionY: (posY: number) => void;
    setMinimizeToTrayOnClose: (enabled: boolean) => void;
    setAutoBatterySaver: (enabled: boolean) => void;
    setReplayEnabled: (enabled: boolean) => void;
    setReplayDurationSecs: (secs: ReplayDurationSecs) => void;
    setLanguage: (language: LanguagePreference) => void;
}

export default function App() {
    const {
        settings,
        setAppearanceMode,
        setSurfaceStyle,
        setGlassOpacity,
        setAmbientTint,
        setBorderGlow,
        setWallpaperPositionY,
        setMinimizeToTrayOnClose,
        setAutoBatterySaver,
        setReplayEnabled,
        setReplayDurationSecs,
        setLanguage,
    } = useAppSettings();

    const [systemLocale, setSystemLocale] = useState<string | null>(null);

    useEffect(() => {
        if (!isInTauri()) return;
        let cancelled = false;
        void invoke<string>("get_system_locale")
            .then(loc => {
                if (!cancelled && loc) setSystemLocale(loc);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        if (!isInTauri()) return;
        void invoke("set_app_language", { lang: settings.language }).catch(() => {});
    }, [settings.language]);

    return (
        <I18nProvider preference={settings.language} systemLocale={systemLocale} onChangePreference={setLanguage}>
            <AppShell
                settings={settings}
                setAppearanceMode={setAppearanceMode}
                setSurfaceStyle={setSurfaceStyle}
                setGlassOpacity={setGlassOpacity}
                setAmbientTint={setAmbientTint}
                setBorderGlow={setBorderGlow}
                setWallpaperPositionY={setWallpaperPositionY}
                setMinimizeToTrayOnClose={setMinimizeToTrayOnClose}
                setAutoBatterySaver={setAutoBatterySaver}
                setReplayEnabled={setReplayEnabled}
                setReplayDurationSecs={setReplayDurationSecs}
                setLanguage={setLanguage}
            />
        </I18nProvider>
    );
}

function AppShell({
    settings,
    setAppearanceMode,
    setSurfaceStyle,
    setGlassOpacity,
    setAmbientTint,
    setBorderGlow,
    setWallpaperPositionY,
    setMinimizeToTrayOnClose,
    setAutoBatterySaver,
    setReplayEnabled,
    setReplayDurationSecs,
    setLanguage,
}: AppShellProps) {
    const { lang, t } = useI18n();

    const formatPowerMode = useCallback(
        (mode: PowerModeId): string => {
            if (mode === "quiet") return t("power.quiet");
            if (mode === "turbo") return t("power.turbo");
            return t("power.balanced");
        },
        [t],
    );

    const formatCpuModeLabel = useCallback(
        (mode: CpuLimitMode, maxPerfPct: number): string => {
            if (mode === "eco") return t("power.cpuModeEco");
            if (mode === "gaming") return t("power.cpuModeGaming");
            if (mode === "turbo") return t("power.cpuModeTurbo");
            return t("power.cpuModeManual", { pct: maxPerfPct });
        },
        [t],
    );

    const [settingsOpen, setSettingsOpen] = useState(false);
    const [settingsSection, setSettingsSection] = useState<SettingsSection>("Apariencia");
    const [editLayoutMode, setEditLayoutMode] = useState(false);
    const [cleanCanvasMode, setCleanCanvasMode] = useState(false);
    const [resizeSettleSeq, setResizeSettleSeq] = useState(0);
    const [closeMenusSeq, setCloseMenusSeq] = useState(0);
    const [hardwareNotice, setHardwareNotice] = useState<string | null>(null);
    const [busyPresetId, setBusyPresetId] = useState<string | null>(null);

    // Pantalla de bienvenida (omitida con --minimized, si está desactivada, o al restaurar instancia)
    const [splashDismissed, setSplashDismissed] = useState(() => !settings.showWelcomeOnStart);
    const [splashMounted, setSplashMounted] = useState(() => settings.showWelcomeOnStart);

    // Estado de ventana, visibilidad del documento, bandeja y Modo Píldora
    const [startupResolved, setStartupResolved] = useState(!isInTauri());
    const [windowHidden, setWindowHidden] = useState(false);
    const [docHidden, setDocHidden] = useState(() => typeof document !== "undefined" && document.hidden);
    const [autoPausedOnStart, setAutoPausedOnStart] = useState(false);
    const [manualPaused, setManualPaused] = useState(false);
    const [forceRunWhileHidden, setForceRunWhileHidden] = useState(false);
    const [miniPillMode, setMiniPillMode] = useState(false);
    const [autostart, setAutostart] = useState<AutostartStatus>(DEFAULT_AUTOSTART);
    const [autostartBusy, setAutostartBusy] = useState(false);

    const isEffectivelyHidden = windowHidden || docHidden;
    const isEffectivelyHiddenRef = useRef(isEffectivelyHidden);
    isEffectivelyHiddenRef.current = isEffectivelyHidden;
    const pillTransitionBusyRef = useRef(false);
    const noticeTimerRef = useRef<number | null>(null);
    const consecutiveHotRef = useRef(0);
    const lastThermalAlertAtRef = useRef(0);

    const isMonitoringPaused =
        manualPaused ||
        (!forceRunWhileHidden && (autoPausedOnStart || (isEffectivelyHidden && settings.pauseWhenHidden)));

    const { profile, setProfile } = useSystemProfile();
    const {
        metrics,
        loaded: metricsLoaded,
        refresh: refreshMetrics,
        refreshHardwareState,
        syncHardwareState,
        resetTempPeaks,
    } = useSystemMetrics(5000, !startupResolved || isMonitoringPaused || isEffectivelyHidden);

    const {
        arbiter,
        arbiterBusy,
        refreshArbiter,
        setFanArbiterMode,
        saveFanCurveConfig,
        previewFanSpeed,
        cancelFanPreview,
    } = useFanArbiter(syncHardwareState);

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
    } = useUpdateChecker(startupResolved && !isEffectivelyHidden);

    const {
        slides,
        currentSlide,
        currentIndex,
        folderName,
        isDefaultWallpaper,
        selectSlide,
        selectUserFolder,
        resetToDefault,
    } = useWallpapers();

    const {
        presets,
        appRules,
        setRuleForPreset,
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
        settings.surfaceStyle,
        settings.glassOpacity,
        settings.ambientTint,
        settings.borderGlow,
        currentSlide,
    );

    // Pausa total de renderizado y CSS cuando la ventana está oculta/minimizada en bandeja
    useEffect(() => {
        const handleVisibilityChange = () => {
            const hidden = document.hidden;
            setDocHidden(hidden);
            if (!hidden) {
                setAutoPausedOnStart(false);
                setForceRunWhileHidden(false);
                void refreshMetrics();
            }
        };

        document.addEventListener("visibilitychange", handleVisibilityChange);
        return () => {
            document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
    }, [refreshMetrics]);

    useEffect(() => {
        document.documentElement.classList.toggle("km-window-hidden", isEffectivelyHidden);
    }, [isEffectivelyHidden]);

    // Congela transiciones y glassSync durante el redimensionado para 0 tirones con KWin
    useEffect(() => {
        let settleTimer = 0;
        const handleResizeStart = () => {
            const root = document.documentElement;
            if (!root.classList.contains("km-is-resizing")) {
                root.classList.add("km-is-resizing");
                setGlassSyncPaused(true);
            }
            if (settleTimer) window.clearTimeout(settleTimer);
            settleTimer = window.setTimeout(() => {
                settleTimer = 0;
                root.classList.remove("km-is-resizing");
                setGlassSyncPaused(false);
                setResizeSettleSeq(seq => seq + 1);
                syncAllGlassSurfacesNow();
            }, 140);
        };

        window.addEventListener("resize", handleResizeStart);
        let unlistenNative: (() => void) | undefined;
        if (isInTauri()) {
            try {
                void getCurrentWindow()
                    .onResized(() => {
                        handleResizeStart();
                    })
                    .then(fn => {
                        unlistenNative = fn;
                    })
                    .catch(() => {});
            } catch {
                // Ignorar fuera de Tauri
            }
        }

        return () => {
            if (settleTimer) window.clearTimeout(settleTimer);
            document.documentElement.classList.remove("km-is-resizing");
            setGlassSyncPaused(false);
            window.removeEventListener("resize", handleResizeStart);
            unlistenNative?.();
        };
    }, []);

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
        configurePassiveReplay,
        saveReplayClip,
        launchSpectacle,
        openRecordingsFolder,
        openRecordingFile,
        dismissFinished: dismissRecorderFinished,
        dismissMissing: dismissRecorderMissing,
    } = useScreenRecorder(handleHardwareNotice, isEffectivelyHidden);

    const handleToggleReplayEnabled = useCallback(
        async (enabled: boolean) => {
            const ok = await configurePassiveReplay(enabled, settings.replayDurationSecs);
            if (ok || !enabled) {
                setReplayEnabled(enabled);
            }
        },
        [configurePassiveReplay, setReplayEnabled, settings.replayDurationSecs],
    );

    const handleChangeReplayDuration = useCallback(
        async (durationSecs: ReplayDurationSecs) => {
            setReplayDurationSecs(durationSecs);
            if (settings.replayEnabled) {
                await configurePassiveReplay(true, durationSecs);
            }
        },
        [configurePassiveReplay, setReplayDurationSecs, settings.replayEnabled],
    );

    // Si el hardware real cambió externamente y ya no coincide con el perfil rápido activo, limpiar resaltado
    useEffect(() => {
        if (!activePresetId || busyPresetId) return;
        const activePreset = presets.find(p => p.id === activePresetId);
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
            .then(startup => {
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
            .then(status => {
                if (!cancelled) setAutostart(status);
            })
            .catch(() => {});

        const registerListeners = async () => {
            try {
                unlisteners.push(
                    await listen<{ visible: boolean }>("klementine://window-visibility", event => {
                        const visible = event.payload.visible;
                        setWindowHidden(!visible);
                        setForceRunWhileHidden(false);
                        if (visible) {
                            setAutoPausedOnStart(false);
                            void refreshMetrics();
                        }
                    }),
                );

                unlisteners.push(
                    await listen<{ dismissSplash: boolean }>("klementine://window-restored", event => {
                        setWindowHidden(false);
                        setDocHidden(false);
                        setAutoPausedOnStart(false);
                        setForceRunWhileHidden(false);
                        document.documentElement.classList.remove("km-is-resizing");
                        setGlassSyncPaused(false);
                        if (event.payload.dismissSplash) {
                            setSplashDismissed(true);
                            setSplashMounted(false);
                        }
                        void refreshHardwareState();
                        void refreshArbiter();
                        void refreshMetrics();
                    }),
                );

                unlisteners.push(
                    await listen<{ enabled: boolean }>("klementine://mini-pill-changed", event => {
                        setMiniPillMode(event.payload.enabled);
                        setCloseMenusSeq(seq => seq + 1);
                        if (event.payload.enabled) {
                            setSettingsOpen(false);
                            setEditLayoutMode(false);
                        }
                    }),
                );

                unlisteners.push(
                    await listen<{ paused: boolean }>("klementine://monitoring-paused", event => {
                        const nextPaused = event.payload.paused;
                        if (nextPaused) {
                            setManualPaused(true);
                            setForceRunWhileHidden(false);
                        } else {
                            setManualPaused(false);
                            setAutoPausedOnStart(false);
                            if (isEffectivelyHiddenRef.current) {
                                setForceRunWhileHidden(true);
                            }
                        }
                    }),
                );

                unlisteners.push(
                    await listen<HardwareState>("klementine://hardware-changed", event => {
                        syncHardwareState(event.payload);
                    }),
                );

                unlisteners.push(
                    await listen("klementine://preset-cleared", () => {
                        clearActivePreset();
                    }),
                );

                unlisteners.push(
                    await listen<{ activePresetId: string | null }>("klementine://app-rule-changed", event => {
                        setActivePresetId(event.payload.activePresetId ?? null);
                    }),
                );

                unlisteners.push(
                    await listen("klementine://ac-power-switched", () => {
                        void refreshHardwareState();
                    }),
                );

                unlisteners.push(
                    await listen<{ message: string }>("klementine://tray-notice", event => {
                        if (event.payload.message) {
                            handleHardwareNotice(event.payload.message);
                        }
                    }),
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
        refreshArbiter,
        refreshHardwareState,
        refreshMetrics,
        setActivePresetId,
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

    // Sincroniza "Ahorro automático al desconectar" con Rust
    useEffect(() => {
        if (!isInTauri()) return;
        void invoke("set_auto_battery_saver", {
            enabled: settings.autoBatterySaver,
        }).catch(() => {});
    }, [settings.autoBatterySaver]);

    // Sincroniza tooltip dinámico de la bandeja con perfil activo y temperaturas reales
    useEffect(() => {
        if (!isInTauri() || !startupResolved) return;
        void invoke("update_tray_status", {
            cpuTempC: metricsLoaded ? metrics.cpuTempC : null,
            gpuTempC: metricsLoaded ? metrics.gpuTempC : null,
            dgpuSuspended: metrics.dgpuSuspended,
            paused: isMonitoringPaused,
            profileLabel: formatPowerMode(metrics.hardware.powerMode),
        }).catch(() => {});
    }, [
        formatPowerMode,
        isMonitoringPaused,
        lang,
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
                    handleHardwareNotice(t("power.thermalAlert", { temp: Math.round(metrics.cpuTempC) }));
                }
            }
        } else {
            consecutiveHotRef.current = 0;
        }
    }, [
        formatCpuModeLabel,
        handleHardwareNotice,
        isMonitoringPaused,
        metrics.cpuTempC,
        metrics.hardware.cpuLimitMode,
        metrics.hardware.cpuMaxPerfPct,
        metricsLoaded,
        settings.thermalAlertsEnabled,
        t,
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
        metrics.hardware.fanControlWritable ?? profile?.capabilities.fanControl ?? metrics.hardware.nitroSenseAvailable;

    const handleSelectPowerMode = useCallback(
        async (mode: PowerModeId) => {
            clearActivePreset();
            const cpuLimitMode: Exclude<CpuLimitMode, "custom"> =
                mode === "quiet" ? "eco" : mode === "turbo" ? "turbo" : "gaming";
            const currentFanMode: FanModeId =
                metrics.hardware.maxFan || arbiter?.mode === "max" || metrics.hardware.fanMode === "max"
                    ? "max"
                    : (arbiter?.mode ?? metrics.hardware.fanMode);
            const isCurve = canControlFans && currentFanMode === "curve";
            const isManualOrMax =
                canControlFans &&
                (currentFanMode === "manual" ||
                    currentFanMode === "breeze" ||
                    currentFanMode === "turbo" ||
                    currentFanMode === "max");
            const modeLabel = formatPowerMode(mode);

            try {
                if (isCurve) {
                    // Cambia el modo de energía de CPU respetando la curva personalizada del usuario
                    const updated = await invoke<HardwareState>("set_cpu_limit", {
                        mode: cpuLimitMode,
                        customPct: null,
                    });
                    syncHardwareState(updated);
                    if (!isMonitoringPaused) await refreshMetrics();
                    handleHardwareNotice(t("power.modeKeepingCurve", { mode: modeLabel }));
                    return;
                }

                if (isManualOrMax && (mode === "quiet" || mode === "balanced")) {
                    // Devuelve los ventiladores a Auto vía fan_arbiter para silenciar el equipo de inmediato
                    const updated = await invoke<HardwareState>("set_cpu_limit", {
                        mode: cpuLimitMode,
                        customPct: null,
                    });
                    syncHardwareState(updated);
                    await setFanArbiterMode("auto");
                    if (!isMonitoringPaused) await refreshMetrics();
                    handleHardwareNotice(t("power.modeFansAuto", { mode: modeLabel }));
                    return;
                }

                if (isManualOrMax && mode === "turbo") {
                    // Cambia CPU a Turbo manteniendo el ajuste Manual o Máx de ventiladores intacto
                    const updated = await invoke<HardwareState>("set_cpu_limit", {
                        mode: "turbo",
                        customPct: null,
                    });
                    syncHardwareState(updated);
                    if (!isMonitoringPaused) await refreshMetrics();
                    handleHardwareNotice(t("power.profileActive", { name: modeLabel }));
                    return;
                }

                const updated = await invoke<HardwareState>("set_power_mode", { mode });
                syncHardwareState(updated);
                void refreshArbiter();
                if (!isMonitoringPaused) await refreshMetrics();
                handleHardwareNotice(t("power.profileActive", { name: modeLabel }));
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err, lang));
            }
        },
        [
            arbiter?.mode,
            canControlFans,
            clearActivePreset,
            formatPowerMode,
            handleHardwareNotice,
            isMonitoringPaused,
            lang,
            metrics.hardware.fanMode,
            metrics.hardware.maxFan,
            refreshArbiter,
            refreshMetrics,
            setFanArbiterMode,
            syncHardwareState,
            t,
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
                    mode === "eco" ? t("power.quiet") : mode === "gaming" ? t("power.balanced") : t("power.turbo");
                handleHardwareNotice(t("power.cpuIn", { name: label }));
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err, lang));
            }
        },
        [clearActivePreset, handleHardwareNotice, isMonitoringPaused, lang, refreshMetrics, syncHardwareState, t],
    );

    const handleSetFanArbiterMode = useCallback(
        async (mode: FanModeId, percent?: number, noticeLabel?: string) => {
            clearActivePreset();
            try {
                await setFanArbiterMode(mode, percent);
                if (!isMonitoringPaused) await refreshMetrics();
                if (noticeLabel) {
                    handleHardwareNotice(noticeLabel);
                }
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err, lang));
            }
        },
        [clearActivePreset, handleHardwareNotice, isMonitoringPaused, lang, refreshMetrics, setFanArbiterMode],
    );

    const handleSaveFanCurveConfig = useCallback(
        async (config: FanCurveConfig, activateCurve = false) => {
            if (activateCurve) {
                clearActivePreset();
            }
            try {
                await saveFanCurveConfig(config, activateCurve);
                if (!isMonitoringPaused) await refreshMetrics();
                handleHardwareNotice(activateCurve ? t("power.curveApplied") : t("power.curveSaved"));
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err, lang));
            }
        },
        [clearActivePreset, handleHardwareNotice, isMonitoringPaused, lang, refreshMetrics, saveFanCurveConfig, t],
    );

    const handleToggleCpuTurbo = useCallback(async () => {
        const turboOn = metrics.hardware.cpuTurboEnabled ?? metrics.hardware.cpuLimitMode !== "eco";
        await handleSetCpuLimit(turboOn ? "eco" : "gaming");
    }, [handleSetCpuLimit, metrics.hardware.cpuLimitMode, metrics.hardware.cpuTurboEnabled]);

    const handleToggleBatteryLimiter = useCallback(async () => {
        const nextEnabled = !metrics.hardware.batteryLimiter;
        try {
            const updated = await invoke<HardwareState>("set_battery_limiter", {
                enabled: nextEnabled,
            });
            syncHardwareState(updated);
            if (!isMonitoringPaused) await refreshMetrics();
            handleHardwareNotice(nextEnabled ? t("power.batteryLimitOn") : t("power.batteryLimitOff"));
        } catch (err) {
            handleHardwareNotice(formatInvokeError(err, lang));
        }
    }, [
        handleHardwareNotice,
        isMonitoringPaused,
        lang,
        metrics.hardware.batteryLimiter,
        refreshMetrics,
        syncHardwareState,
        t,
    ]);

    const handleToggleMaxFan = useCallback(async () => {
        const nextEnabled = !metrics.hardware.maxFan;
        clearActivePreset();
        try {
            await setFanArbiterMode(nextEnabled ? "max" : "auto");
            if (!isMonitoringPaused) await refreshMetrics();
            handleHardwareNotice(nextEnabled ? t("power.maxFanOn") : t("power.fansAuto"));
        } catch (err) {
            handleHardwareNotice(formatInvokeError(err, lang));
        }
    }, [
        clearActivePreset,
        handleHardwareNotice,
        isMonitoringPaused,
        lang,
        metrics.hardware.maxFan,
        refreshMetrics,
        setFanArbiterMode,
        t,
    ]);

    const handleTogglePreset = useCallback(
        async (preset: UserPreset) => {
            if (busyPresetId) return;
            const isAlreadyActive = activePresetId === preset.id;
            setBusyPresetId(preset.id);

            try {
                if (isAlreadyActive) {
                    const updated = await revertPresetToBalancedAuto();
                    syncHardwareState(updated);
                    void refreshArbiter();
                    clearActivePreset();
                    if (!isMonitoringPaused) await refreshMetrics();
                    handleHardwareNotice(t("power.presetDeactivated", { name: preset.name }));
                } else {
                    const updated = await applyUserPresetToHardware(preset, canControlFans);
                    syncHardwareState(updated);
                    void refreshArbiter();
                    setActivePresetId(preset.id);
                    if (!isMonitoringPaused) await refreshMetrics();
                    handleHardwareNotice(t("power.presetActive", { name: preset.name }));
                }
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err, lang));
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
            lang,
            refreshArbiter,
            refreshMetrics,
            setActivePresetId,
            syncHardwareState,
            t,
        ],
    );

    const openSettingsAt = useCallback((section: SettingsSection) => {
        setCleanCanvasMode(false);
        setEditLayoutMode(false);
        setSettingsSection(section);
        setSettingsOpen(true);
    }, []);

    // Cierra automáticamente cualquier desplegable, menú o modal ANTES de redimensionar la ventana en Modo Píldora
    const handleToggleMiniPill = useCallback(
        (forceValue?: boolean) => {
            if (pillTransitionBusyRef.current) return;
            const target = forceValue ?? !miniPillMode;
            pillTransitionBusyRef.current = true;

            setCloseMenusSeq(seq => seq + 1);
            setEditLayoutMode(false);
            setCleanCanvasMode(false);
            if (target) setSettingsOpen(false);

            window.requestAnimationFrame(() => {
                if (isInTauri()) {
                    void invoke<boolean>("set_mini_pill_mode", { enabled: target })
                        .then(res => setMiniPillMode(res))
                        .catch(err => handleHardwareNotice(formatInvokeError(err, lang)))
                        .finally(() => {
                            pillTransitionBusyRef.current = false;
                        });
                } else {
                    setMiniPillMode(target);
                    pillTransitionBusyRef.current = false;
                }
            });
        },
        [handleHardwareNotice, lang, miniPillMode],
    );

    const handleToggleAutostart = useCallback(
        (enabled: boolean) => {
            const nextMinimized = enabled ? autostart.startMinimized : false;
            if (!isInTauri()) {
                setAutostart(prev => ({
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
                .then(status => setAutostart(status))
                .catch(err => handleHardwareNotice(formatInvokeError(err, lang)))
                .finally(() => setAutostartBusy(false));
        },
        [autostart.startMinimized, handleHardwareNotice, lang],
    );

    const handleToggleStartMinimized = useCallback(
        (startMinimized: boolean) => {
            if (!autostart.enabled) return;
            if (!isInTauri()) {
                setAutostart(prev => ({ ...prev, startMinimized }));
                return;
            }
            setAutostartBusy(true);
            void invoke<AutostartStatus>("set_autostart", {
                enabled: true,
                startMinimized,
            })
                .then(status => setAutostart(status))
                .catch(err => handleHardwareNotice(formatInvokeError(err, lang)))
                .finally(() => setAutostartBusy(false));
        },
        [autostart.enabled, handleHardwareNotice, lang],
    );

    const handleToggleEditLayout = useCallback(() => {
        setSettingsOpen(false);
        setCleanCanvasMode(false);
        setEditLayoutMode(prev => !prev);
    }, []);

    const handleToggleCleanCanvas = useCallback(() => {
        setSettingsOpen(false);
        setEditLayoutMode(false);
        setCloseMenusSeq(seq => seq + 1);
        setCleanCanvasMode(prev => !prev);
    }, []);

    const handleExitCleanCanvas = useCallback(() => {
        setCleanCanvasMode(false);
    }, []);

    const handleToggleSettings = useCallback(() => {
        setEditLayoutMode(false);
        setCleanCanvasMode(false);
        setSettingsOpen(prev => {
            const next = !prev;
            if (next) {
                void refreshArbiter();
            }
            return next;
        });
    }, [refreshArbiter]);

    const handleCloseSettings = useCallback(() => {
        setSettingsOpen(false);
    }, []);

    const handleExitEditLayout = useCallback(() => {
        setEditLayoutMode(false);
    }, []);

    const handleOpenComponents = useCallback(() => {
        openSettingsAt("Mi equipo");
    }, [openSettingsAt]);

    const handleEnterMiniPill = useCallback(() => {
        handleToggleMiniPill(true);
    }, [handleToggleMiniPill]);

    const handleResetWidgetLayout = useCallback(() => {
        resetPortadaLayoutNow();
        handleHardwareNotice(t("power.layoutReset"));
    }, [handleHardwareNotice, t]);

    const splashBlocking = splashMounted && !splashDismissed;

    // Atajos de teclado globales (Ctrl+, Ajustes, Z Fondo limpio, Esc restaurar)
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

            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ",") {
                e.preventDefault();
                setEditLayoutMode(false);
                setCleanCanvasMode(false);
                setSettingsOpen(prev => !prev);
                return;
            }

            if (editLayoutMode && e.key === "Escape") {
                e.preventDefault();
                setEditLayoutMode(false);
                return;
            }

            if (cleanCanvasMode && e.key === "Escape") {
                e.preventDefault();
                setCleanCanvasMode(false);
                return;
            }

            if (
                !settingsOpen &&
                !editLayoutMode &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                (e.key === "z" || e.key === "Z")
            ) {
                const target = e.target as HTMLElement | null;
                const isTyping =
                    target instanceof HTMLInputElement ||
                    target instanceof HTMLTextAreaElement ||
                    target instanceof HTMLSelectElement ||
                    Boolean(target?.isContentEditable);
                if (!isTyping) {
                    e.preventDefault();
                    setCloseMenusSeq(seq => seq + 1);
                    setCleanCanvasMode(prev => !prev);
                }
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [cleanCanvasMode, editLayoutMode, handleToggleMiniPill, miniPillMode, settingsOpen, splashBlocking]);

    if (miniPillMode) {
        return (
            <MiniPillView
                metrics={metrics}
                paused={isMonitoringPaused}
                recorderStatus={recorderStatus}
                replayEnabled={settings.replayEnabled}
                replayDurationSecs={settings.replayDurationSecs}
                liveElapsedSecs={liveElapsedSecs}
                lastFinished={recorderFinished}
                missingComponentMsg={recorderMissingMsg}
                onStartRecording={startRecording}
                onTogglePauseRecording={togglePauseRecording}
                onStopRecording={stopRecording}
                onSaveReplayClip={saveReplayClip}
                onLaunchSpectacle={launchSpectacle}
                onOpenRecordingsFolder={openRecordingsFolder}
                onOpenRecordingFile={openRecordingFile}
                onDismissFinished={dismissRecorderFinished}
                onDismissMissing={dismissRecorderMissing}
                onOpenComponentsSettings={() => {
                    handleToggleMiniPill(false);
                    openSettingsAt("Mi equipo");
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
                cleanCanvasMode={cleanCanvasMode}
                onToggleCleanCanvas={handleToggleCleanCanvas}
                onToggleEditLayout={handleToggleEditLayout}
                onOpenSettings={handleToggleSettings}
            />

            <PortadaView
                metrics={metrics}
                profile={profile}
                currentSlide={currentSlide}
                windowHidden={isEffectivelyHidden}
                cleanCanvasMode={cleanCanvasMode}
                onExitCleanCanvas={handleExitCleanCanvas}
                resizeSettleSeq={resizeSettleSeq}
                closeMenusSeq={closeMenusSeq}
                presets={presets}
                appRules={appRules}
                activePresetId={activePresetId}
                busyPresetId={busyPresetId}
                canAddPreset={canAddPreset}
                editLayoutMode={editLayoutMode}
                onExitEditLayout={handleExitEditLayout}
                recorderStatus={recorderStatus}
                replayEnabled={settings.replayEnabled}
                replayDurationSecs={settings.replayDurationSecs}
                liveElapsedSecs={liveElapsedSecs}
                recorderFinished={recorderFinished}
                recorderMissingMsg={recorderMissingMsg}
                hardwareNotice={hardwareNotice}
                onHardwareNotice={handleHardwareNotice}
                onResetTempPeaks={resetTempPeaks}
                onSelectPowerMode={handleSelectPowerMode}
                onToggleCpuTurbo={handleToggleCpuTurbo}
                onSetFanArbiterMode={handleSetFanArbiterMode}
                onToggleBatteryLimiter={handleToggleBatteryLimiter}
                onToggleMaxFan={handleToggleMaxFan}
                onTogglePreset={handleTogglePreset}
                onCreatePreset={createPreset}
                onUpdatePreset={updatePreset}
                onDeletePreset={deletePreset}
                onResetPresets={resetPresets}
                onSetRuleForPreset={setRuleForPreset}
                onStartRecording={startRecording}
                onTogglePauseRecording={togglePauseRecording}
                onStopRecording={stopRecording}
                onSaveReplayClip={saveReplayClip}
                onLaunchSpectacle={launchSpectacle}
                onOpenRecordingsFolder={openRecordingsFolder}
                onOpenRecordingFile={openRecordingFile}
                onDismissRecorderFinished={dismissRecorderFinished}
                onDismissRecorderMissing={dismissRecorderMissing}
                onOpenComponents={handleOpenComponents}
                onEnterMiniPill={handleEnterMiniPill}
            />

            <SettingsModal
                open={settingsOpen}
                activeSection={settingsSection}
                onChangeSection={setSettingsSection}
                onClose={handleCloseSettings}
                metrics={metrics}
                profile={profile}
                arbiter={arbiter}
                arbiterBusy={arbiterBusy}
                settings={settings}
                autostart={autostart}
                autostartBusy={autostartBusy}
                recorderStatus={recorderStatus}
                slides={slides}
                currentSlideIndex={currentIndex}
                folderName={folderName}
                isDefaultWallpaper={isDefaultWallpaper}
                updateInfo={updateInfo}
                checkingUpdates={checkingUpdates}
                installingUpdate={installingUpdate}
                updateProgress={updateProgress}
                installResult={installResult}
                installError={installError}
                onSyncHardwareState={syncHardwareState}
                onSyncProfile={setProfile}
                onSetFanArbiterMode={handleSetFanArbiterMode}
                onSaveFanCurveConfig={handleSaveFanCurveConfig}
                onPreviewFanSpeed={previewFanSpeed}
                onCancelFanPreview={cancelFanPreview}
                onClearActivePreset={clearActivePreset}
                onRefreshMetrics={refreshMetrics}
                onSelectWallpaperFolder={selectUserFolder}
                onSelectWallpaperSlide={selectSlide}
                onResetWallpaperToDefault={resetToDefault}
                onChangeAppearanceMode={setAppearanceMode}
                onChangeSurfaceStyle={setSurfaceStyle}
                onChangeGlassOpacity={setGlassOpacity}
                onChangeAmbientTint={setAmbientTint}
                onToggleBorderGlow={setBorderGlow}
                onChangeWallpaperPositionY={setWallpaperPositionY}
                onToggleAutostart={handleToggleAutostart}
                onToggleStartMinimized={handleToggleStartMinimized}
                onToggleMinimizeToTray={setMinimizeToTrayOnClose}
                onToggleAutoBatterySaver={setAutoBatterySaver}
                onToggleReplayEnabled={handleToggleReplayEnabled}
                onChangeReplayDuration={handleChangeReplayDuration}
                onChangeLanguage={setLanguage}
                onCheckForUpdates={checkForUpdates}
                onInstallUpdate={installUpdate}
                onRestartApp={restartApp}
                onOpenRecordingsFolder={openRecordingsFolder}
                onResetWidgetLayout={handleResetWidgetLayout}
                onHardwareNotice={handleHardwareNotice}
            />
        </div>
    );
}
