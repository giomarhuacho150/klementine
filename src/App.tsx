import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { HardwarePanel, formatInvokeError } from "./components/HardwarePanel";
import { MiniPillView } from "./components/MiniPillView";
import { SplashScreen } from "./components/SplashScreen";
import { TopBar } from "./components/TopBar";
import { CpuView } from "./components/views/CpuView";
import { FansView } from "./components/views/FansView";
import { GpuView } from "./components/views/GpuView";
import { SettingsView } from "./components/views/SettingsView";
import { TipsView } from "./components/views/TipsView";
import { WallpaperPanel } from "./components/WallpaperPanel";
import { APP_VERSION } from "./config/appLinks";
import { useAdaptiveTheme } from "./hooks/useAdaptiveTheme";
import { useAppSettings } from "./hooks/useAppSettings";
import { useScreenRecorder } from "./hooks/useScreenRecorder";
import { useSystemMetrics } from "./hooks/useSystemMetrics";
import { useSystemProfile } from "./hooks/useSystemProfile";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import { applyUserPresetToHardware, formatPresetSummary, useUserPresets } from "./hooks/useUserPresets";
import { useWallpapers } from "./hooks/useWallpapers";
import type {
    AutostartStatus,
    CpuLimitMode,
    HardwareState,
    NavTab,
    SettingsSubTab,
    StartupState,
    UserPreset,
} from "./types/system";

const THERMAL_ALERT_THRESHOLD_C = 90;
const THERMAL_ALERT_CONSECUTIVE_READINGS = 3;
const THERMAL_ALERT_COOLDOWN_MS = 10 * 60 * 1000;

const TAB_ORDER: NavTab[] = ["Portada", "Ventiladores", "CPU", "GPU", "Consejos", "Ajustes"];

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

function formatCpuModeLabel(mode: CpuLimitMode, maxPerfPct: number): string {
    if (mode === "eco") return "Eco 50%";
    if (mode === "gaming") return "Gaming 90%";
    if (mode === "turbo") return "Turbo 100%";
    return `Manual ${maxPerfPct}%`;
}

type NavDirection = "initial" | "right" | "left";

export default function App() {
    const {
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
    } = useAppSettings();

    const [activeTab, setActiveTab] = useState<NavTab>("Portada");
    const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>("Personalizar");
    const [navDirection, setNavDirection] = useState<NavDirection>("initial");
    const prevTabIndexRef = useRef<number>(0);
    const [hardwareNotice, setHardwareNotice] = useState<string | null>(null);
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [autoRunDiagnosticSeq, setAutoRunDiagnosticSeq] = useState(0);

    // SplashScreen con espera activa y botón Empezar (omitida con --minimized o si el usuario la desactiva)
    const [splashDismissed, setSplashDismissed] = useState(() => !settings.showWelcomeOnStart);
    const [splashMounted, setSplashMounted] = useState(() => settings.showWelcomeOnStart);

    // Estado de segundo plano, pausa inteligente y Mini-Píldora
    const [startupResolved, setStartupResolved] = useState(!isInTauri());
    const [windowHidden, setWindowHidden] = useState(false);
    const [autoPausedOnStart, setAutoPausedOnStart] = useState(false);
    const [manualPaused, setManualPaused] = useState(false);
    const [forceRunWhileHidden, setForceRunWhileHidden] = useState(false);
    const [miniPillMode, setMiniPillMode] = useState(false);
    const [autostart, setAutostart] = useState<AutostartStatus>(DEFAULT_AUTOSTART);
    const [autostartBusy, setAutostartBusy] = useState(false);

    const windowHiddenRef = useRef(windowHidden);
    windowHiddenRef.current = windowHidden;

    const noticeTimerRef = useRef<number | null>(null);
    const consecutiveHotRef = useRef(0);
    const lastThermalAlertAtRef = useRef(0);

    const isMonitoringPaused =
        manualPaused || (!forceRunWhileHidden && (autoPausedOnStart || (windowHidden && settings.pauseWhenHidden)));

    const { profile } = useSystemProfile();
    const {
        metrics,
        history,
        sessionStats,
        loaded: metricsLoaded,
        refresh: refreshMetrics,
        syncHardwareState,
    } = useSystemMetrics(settings.telemetryIntervalMs, !startupResolved || isMonitoringPaused);

    const {
        updateInfo,
        checkingUpdates,
        lastCheckedAt,
        checkSeq,
        installingUpdate,
        updateProgress,
        installResult,
        installError,
        checkForUpdates,
        installUpdate,
        restartApp,
    } = useUpdateChecker(startupResolved && !windowHidden);

    const {
        currentSlide,
        totalSlides,
        slideDirection,
        slideChangeSeq,
        folderName,
        emptyFolderNotice,
        isDefaultWallpaper,
        goPrevious,
        goNext,
        selectUserFolder,
    } = useWallpapers();

    const { presets, canAddMore: canAddPreset, createPreset, deletePreset, resetPresets } = useUserPresets();

    useAdaptiveTheme(settings.appearanceMode, settings.adaptiveColorIntensity, currentSlide);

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
            }, 6500);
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

    // Carga estado inicial desde Rust (--minimized, autostart y listeners de Tray/Ventana)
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
                        }
                    }),
                );

                unlisteners.push(
                    await listen<{ enabled: boolean }>("klementine://mini-pill-changed", event => {
                        setMiniPillMode(event.payload.enabled);
                        if (event.payload.enabled) {
                            setPaletteOpen(false);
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
                            if (windowHiddenRef.current) {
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
                    await listen<{ message: string }>("klementine://tray-notice", event => {
                        if (event.payload.message) {
                            handleHardwareNotice(event.payload.message);
                        }
                    }),
                );
            } catch (err) {
                console.error("No se pudieron registrar eventos del System Tray:", err);
            }
        };

        void registerListeners();

        return () => {
            cancelled = true;
            for (const unlisten of unlisteners) {
                unlisten();
            }
        };
    }, [handleHardwareNotice, syncHardwareState]);

    // Sincroniza preferencia de "Minimizar a la bandeja al cerrar" con Rust
    useEffect(() => {
        if (!isInTauri()) return;
        void invoke("set_background_behavior", {
            minimizeToTrayOnClose: settings.minimizeToTrayOnClose,
        }).catch(() => {});
    }, [settings.minimizeToTrayOnClose]);

    // Sincroniza tooltip dinámico y estado de pausa del System Tray
    useEffect(() => {
        if (!isInTauri() || !startupResolved) return;
        void invoke("update_tray_status", {
            cpuTempC: metricsLoaded ? metrics.cpuTempC : null,
            gpuTempC: metricsLoaded ? metrics.gpuTempC : null,
            dgpuSuspended: metrics.dgpuSuspended,
            paused: isMonitoringPaused,
        }).catch(() => {});
    }, [isMonitoringPaused, metrics.cpuTempC, metrics.dgpuSuspended, metrics.gpuTempC, metricsLoaded, startupResolved]);

    // Alertas térmicas discretas: CPU > 90 °C sostenida (3 lecturas seguidas, cooldown 10 min)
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
                    handleHardwareNotice(`Alerta térmica: CPU a ${Math.round(metrics.cpuTempC)} °C sostenidos.`);
                }
            }
        } else {
            consecutiveHotRef.current = 0;
        }
    }, [handleHardwareNotice, isMonitoringPaused, metrics, metricsLoaded, settings.thermalAlertsEnabled]);

    const handleDismissSplash = useCallback(() => {
        setSplashDismissed(true);
    }, []);

    useEffect(() => {
        if (!splashDismissed || !splashMounted) return;
        const delayMs = settings.motionPreference === "reduced" ? 40 : 520;
        const t = window.setTimeout(() => {
            setSplashMounted(false);
        }, delayMs);
        return () => window.clearTimeout(t);
    }, [settings.motionPreference, splashDismissed, splashMounted]);

    const handleSelectTab = useCallback((tab: NavTab) => {
        const nextIdx = TAB_ORDER.indexOf(tab);
        const prevIdx = prevTabIndexRef.current;
        if (nextIdx === prevIdx) return;

        setNavDirection(nextIdx > prevIdx ? "right" : "left");
        prevTabIndexRef.current = nextIdx;
        setActiveTab(tab);
    }, []);

    useEffect(() => {
        return () => {
            if (noticeTimerRef.current !== null) {
                window.clearTimeout(noticeTimerRef.current);
            }
        };
    }, []);

    const canControlFans = profile?.capabilities.fanControl ?? metrics.hardware.nitroSenseAvailable;

    const handleSetCpuLimit = useCallback(
        async (mode: Exclude<CpuLimitMode, "custom">) => {
            try {
                const updated = await invoke<HardwareState>("set_cpu_limit", { mode });
                syncHardwareState(updated);
                if (!isMonitoringPaused) {
                    await refreshMetrics();
                }
                const label = mode === "eco" ? "Eco (50%)" : mode === "gaming" ? "Gaming 90%" : "Turbo 100%";
                handleHardwareNotice(`Modo ${label} aplicado.`);
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err));
            }
        },
        [handleHardwareNotice, isMonitoringPaused, refreshMetrics, syncHardwareState],
    );

    const handleSetFanPreset = useCallback(
        async (mode: "auto" | "breeze" | "turbo") => {
            const pct = mode === "auto" ? 0 : mode === "breeze" ? 50 : 100;
            try {
                const updated = await invoke<HardwareState>("set_fan_speeds", {
                    cpuPct: pct,
                    gpuPct: pct,
                });
                syncHardwareState(updated);
                if (!isMonitoringPaused) {
                    await refreshMetrics();
                }
                const label = mode === "auto" ? "Auto" : mode === "breeze" ? "Brisa 50%" : "Max Fan 100%";
                handleHardwareNotice(`Ventiladores ajustados a ${label}.`);
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err));
            }
        },
        [handleHardwareNotice, isMonitoringPaused, refreshMetrics, syncHardwareState],
    );

    const handleToggleBatteryLimiter = useCallback(async () => {
        const nextEnabled = !metrics.hardware.batteryLimiter;
        try {
            const updated = await invoke<HardwareState>("set_battery_limiter", {
                enabled: nextEnabled,
            });
            syncHardwareState(updated);
            if (!isMonitoringPaused) {
                await refreshMetrics();
            }
            handleHardwareNotice(
                nextEnabled ? "Límite de batería al 80% activado." : "Límite de batería al 80% desactivado.",
            );
        } catch (err) {
            handleHardwareNotice(formatInvokeError(err));
        }
    }, [handleHardwareNotice, isMonitoringPaused, metrics.hardware.batteryLimiter, refreshMetrics, syncHardwareState]);

    const handleApplyUserPreset = useCallback(
        async (preset: UserPreset): Promise<HardwareState | null> => {
            try {
                const updated = await applyUserPresetToHardware(preset, canControlFans);
                if (updated) syncHardwareState(updated);
                if (!isMonitoringPaused) {
                    await refreshMetrics();
                }
                handleHardwareNotice(`Combinación «${preset.name}» aplicada (${formatPresetSummary(preset)}).`);
                return updated;
            } catch (err) {
                handleHardwareNotice(formatInvokeError(err));
                return null;
            }
        },
        [canControlFans, handleHardwareNotice, isMonitoringPaused, refreshMetrics, syncHardwareState],
    );

    const handleRunDeepDiagnosticFromPalette = useCallback(() => {
        handleSelectTab("Consejos");
        setAutoRunDiagnosticSeq(seq => seq + 1);
    }, [handleSelectTab]);

    const handleCheckUpdatesFromPalette = useCallback(() => {
        handleSelectTab("Ajustes");
        setSettingsSubTab("Actualizaciones");
        void checkForUpdates(true);
    }, [checkForUpdates, handleSelectTab]);

    const handleOpenComponentsFromPalette = useCallback(() => {
        handleSelectTab("Ajustes");
        setSettingsSubTab("Componentes");
    }, [handleSelectTab]);

    const handleToggleMiniPill = useCallback(
        (forceValue?: boolean) => {
            const target = forceValue ?? !miniPillMode;
            setPaletteOpen(false);
            if (isInTauri()) {
                void invoke<boolean>("set_mini_pill_mode", { enabled: target })
                    .then(res => setMiniPillMode(res))
                    .catch(err => handleHardwareNotice(formatInvokeError(err)));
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
            if (windowHiddenRef.current) {
                setForceRunWhileHidden(true);
            }
            handleHardwareNotice("Monitoreo en vivo reanudado.");
        } else {
            setManualPaused(true);
            setForceRunWhileHidden(false);
            handleHardwareNotice("Monitoreo en pausa.");
        }
    }, [handleHardwareNotice, isMonitoringPaused]);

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
                .then(status => {
                    setAutostart(status);
                })
                .catch(err => handleHardwareNotice(formatInvokeError(err)))
                .finally(() => setAutostartBusy(false));
        },
        [autostart.startMinimized, handleHardwareNotice],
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
                .then(status => {
                    setAutostart(status);
                })
                .catch(err => handleHardwareNotice(formatInvokeError(err)))
                .finally(() => setAutostartBusy(false));
        },
        [autostart.enabled, handleHardwareNotice],
    );

    const splashBlocking = splashMounted && !splashDismissed;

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

            // Ctrl+K / Cmd+K abre o cierra la Paleta rápida desde cualquier vista
            if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
                e.preventDefault();
                setPaletteOpen(prev => !prev);
                return;
            }

            if (paletteOpen) return;
            if (isEditableTarget(e.target)) return;

            // Alt+1..6 o Ctrl+1..6 para cambiar de pestaña
            if ((e.altKey || (e.ctrlKey && !e.shiftKey)) && !e.metaKey && e.key >= "1" && e.key <= "6") {
                const idx = Number(e.key) - 1;
                const targetTab = TAB_ORDER[idx];
                if (targetTab) {
                    e.preventDefault();
                    handleSelectTab(targetTab);
                }
                return;
            }

            // Flechas izquierda/derecha en Portada para cambiar de foto
            if (activeTab === "Portada" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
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
        activeTab,
        goNext,
        goPrevious,
        handleSelectTab,
        handleToggleMiniPill,
        miniPillMode,
        paletteOpen,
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
                    handleOpenComponentsFromPalette();
                }}
                onSelectCpuMode={handleSetCpuLimit}
                onRestoreWindow={() => handleToggleMiniPill(false)}
            />
        );
    }

    const footerVersion = profile?.appVersion ? `v${profile.appVersion}` : `v${APP_VERSION}`;
    const footerDistro = profile?.distroName || "Linux";
    const isAmbientBackdrop = settings.windowTransparency === "ambient";
    const isReducedMotion = settings.motionPreference === "reduced";
    const viewTransitionClass = isReducedMotion
        ? ""
        : navDirection === "right"
          ? "animate-view-from-right"
          : navDirection === "left"
            ? "animate-view-from-left"
            : "animate-view-in";

    return (
        <div className="km-shell relative flex h-screen w-screen flex-col overflow-hidden">
            {isAmbientBackdrop && currentSlide ? (
                <div className="km-ambient-backdrop" aria-hidden="true">
                    <img
                        key={currentSlide.id}
                        src={currentSlide.src}
                        alt=""
                        draggable={false}
                        className="km-ambient-backdrop-img km-ambient-fade-in"
                    />
                    <div className="km-ambient-backdrop-scrim" />
                </div>
            ) : null}

            {splashMounted && startupResolved ? (
                <SplashScreen visible={!splashDismissed} onStart={handleDismissSplash} />
            ) : null}

            <TopBar
                activeTab={activeTab}
                updateAvailable={Boolean(updateInfo?.updateAvailable)}
                onSelectTab={handleSelectTab}
                onOpenCommandPalette={() => setPaletteOpen(true)}
            />

            {/* Contenedor fluido aprovechando hasta min(1680px, 96vw) en 1920x1080+ */}
            <main className="relative z-10 flex min-h-0 flex-1 items-stretch justify-center overflow-hidden px-[clamp(1.25rem,2.4vw,2.75rem)] py-[clamp(0.6rem,1.5vh,1.45rem)]">
                <div
                    key={activeTab}
                    style={{ maxWidth: "min(1680px, 96vw)" }}
                    className={`${viewTransitionClass} flex h-full min-h-0 w-full flex-1 items-stretch justify-between gap-[clamp(1.5rem,2.7vw,3.2rem)]`}
                >
                    {activeTab === "Portada" ? (
                        <>
                            <WallpaperPanel
                                currentSlide={currentSlide}
                                totalSlides={totalSlides}
                                slideDirection={slideDirection}
                                slideChangeSeq={slideChangeSeq}
                                reducedMotion={isReducedMotion}
                                folderName={folderName}
                                emptyFolderNotice={emptyFolderNotice}
                                isDefaultWallpaper={isDefaultWallpaper}
                                adaptiveHalo={settings.appearanceMode === "adaptive"}
                                onPrevious={goPrevious}
                                onNext={goNext}
                                onSelectFolder={selectUserFolder}
                            />

                            <HardwarePanel
                                metrics={metrics}
                                presets={presets}
                                canAddPreset={canAddPreset}
                                recorderStatus={recorderStatus}
                                liveElapsedSecs={liveElapsedSecs}
                                onApplyUserPreset={handleApplyUserPreset}
                                onCreatePreset={createPreset}
                                onDeletePreset={deletePreset}
                                onResetPresets={resetPresets}
                                onStartRecording={startRecording}
                                onTogglePauseRecording={togglePauseRecording}
                                onStopRecording={stopRecording}
                                onLaunchSpectacle={launchSpectacle}
                                onOpenRecordingsFolder={openRecordingsFolder}
                                onEnterMiniPill={() => handleToggleMiniPill(true)}
                                onOpenTips={() => handleSelectTab("Consejos")}
                                onHardwareNotice={handleHardwareNotice}
                            />
                        </>
                    ) : activeTab === "Ventiladores" ? (
                        <FansView
                            metrics={metrics}
                            history={history}
                            sessionStats={sessionStats}
                            profile={profile}
                            telemetryIntervalMs={settings.telemetryIntervalMs}
                            onHardwareNotice={handleHardwareNotice}
                        />
                    ) : activeTab === "CPU" ? (
                        <CpuView
                            metrics={metrics}
                            history={history}
                            sessionStats={sessionStats}
                            profile={profile}
                            telemetryIntervalMs={settings.telemetryIntervalMs}
                            onHardwareNotice={handleHardwareNotice}
                        />
                    ) : activeTab === "GPU" ? (
                        <GpuView
                            metrics={metrics}
                            history={history}
                            telemetryIntervalMs={settings.telemetryIntervalMs}
                        />
                    ) : activeTab === "Consejos" ? (
                        <TipsView
                            metrics={metrics}
                            profile={profile}
                            autoRunDiagnosticSeq={autoRunDiagnosticSeq}
                            onNavigateTab={handleSelectTab}
                            onHardwareNotice={handleHardwareNotice}
                            onRefreshMetrics={refreshMetrics}
                        />
                    ) : (
                        <SettingsView
                            settings={settings}
                            profile={profile}
                            metrics={metrics}
                            autostart={autostart}
                            autostartBusy={autostartBusy}
                            activeSubTab={settingsSubTab}
                            onChangeSubTab={setSettingsSubTab}
                            updateInfo={updateInfo}
                            checkingUpdates={checkingUpdates}
                            lastCheckedAt={lastCheckedAt}
                            checkSeq={checkSeq}
                            installingUpdate={installingUpdate}
                            updateProgress={updateProgress}
                            installResult={installResult}
                            installError={installError}
                            onCheckForUpdates={checkForUpdates}
                            onInstallUpdate={installUpdate}
                            onRestartApp={restartApp}
                            onSyncHardwareState={syncHardwareState}
                            onChangeTelemetryInterval={setTelemetryIntervalMs}
                            onChangeMotionPreference={setMotionPreference}
                            onChangeAppearanceMode={setAppearanceMode}
                            onChangeAdaptiveColorIntensity={setAdaptiveColorIntensity}
                            onChangeWindowTransparency={setWindowTransparency}
                            onToggleShowWelcome={setShowWelcomeOnStart}
                            onToggleAutostart={handleToggleAutostart}
                            onToggleStartMinimized={handleToggleStartMinimized}
                            onToggleMinimizeToTray={setMinimizeToTrayOnClose}
                            onTogglePauseWhenHidden={setPauseWhenHidden}
                            onToggleThermalAlerts={setThermalAlertsEnabled}
                            onHardwareNotice={handleHardwareNotice}
                        />
                    )}
                </div>
            </main>

            <CommandPalette
                open={paletteOpen}
                activeTab={activeTab}
                settings={settings}
                metrics={metrics}
                profile={profile}
                presets={presets}
                miniPillMode={miniPillMode}
                monitoringPaused={isMonitoringPaused}
                onClose={() => setPaletteOpen(false)}
                onSelectTab={handleSelectTab}
                onRunDeepDiagnostic={handleRunDeepDiagnosticFromPalette}
                onCheckForUpdates={handleCheckUpdatesFromPalette}
                onOpenComponents={handleOpenComponentsFromPalette}
                onToggleMiniPill={() => handleToggleMiniPill()}
                onToggleMonitoringPause={handleToggleMonitoringPause}
                onSetCpuLimit={handleSetCpuLimit}
                onSetFanPreset={handleSetFanPreset}
                onToggleBatteryLimiter={handleToggleBatteryLimiter}
                onApplyUserPreset={async preset => {
                    await handleApplyUserPreset(preset);
                }}
                onChangeAppearanceMode={setAppearanceMode}
                onChangeWindowTransparency={setWindowTransparency}
            />

            {/* Pie dinámico con versión y distro autodetectada */}
            <footer className="relative z-10 flex h-[clamp(2.1rem,3.6vh,2.6rem)] shrink-0 items-center justify-between gap-4 px-[clamp(1.35rem,2.5vw,2.5rem)] pb-2">
                <div className="flex shrink-0 items-center gap-2.5 text-[13px] font-normal tracking-wide text-[var(--km-text-muted)]">
                    <span>
                        <span className="font-mono-num">{footerVersion}</span> · {footerDistro}
                    </span>
                    {isMonitoringPaused ? (
                        <button
                            type="button"
                            onClick={handleToggleMonitoringPause}
                            title="Haz clic para reanudar la lectura de sensores en tiempo real"
                            className="matte-press cursor-pointer rounded-full bg-[var(--km-surface-subtle)] px-3 py-0.5 text-[12.5px] text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                        >
                            En pausa · Reanudar
                        </button>
                    ) : null}
                </div>

                {recorderFinished ? (
                    <div className="matte-surface flex max-w-[72%] items-center gap-2 rounded-full bg-[var(--km-surface-elevated)] py-1 pr-2 pl-4 text-[13px] text-[var(--km-text-primary)]">
                        <span className="truncate">{recorderFinished.message}</span>
                        <button
                            type="button"
                            onClick={() => {
                                void openRecordingFile(recorderFinished.path);
                                dismissRecorderFinished();
                            }}
                            className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-[var(--km-accent)] px-3 py-0.5 text-[12px] font-medium text-[var(--km-accent-fg)]"
                        >
                            Abrir vídeo
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                void openRecordingsFolder();
                                dismissRecorderFinished();
                            }}
                            className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-[var(--km-surface-subtle)] px-3 py-0.5 text-[12px] text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                        >
                            Abrir carpeta
                        </button>
                        <button
                            type="button"
                            onClick={dismissRecorderFinished}
                            aria-label="Ocultar aviso"
                            className="shrink-0 cursor-pointer px-1 text-[14px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                        >
                            ×
                        </button>
                    </div>
                ) : recorderMissingMsg ? (
                    <div className="matte-surface flex max-w-[74%] items-center gap-2 rounded-full bg-[var(--km-surface-elevated)] py-1 pr-2 pl-4 text-[13px] text-[var(--km-text-primary)]">
                        <span className="truncate">{recorderMissingMsg}</span>
                        <button
                            type="button"
                            onClick={() => {
                                dismissRecorderMissing();
                                handleOpenComponentsFromPalette();
                            }}
                            className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-[var(--km-accent)] px-3 py-0.5 text-[12px] font-medium text-[var(--km-accent-fg)]"
                        >
                            Ir a Componentes →
                        </button>
                        <button
                            type="button"
                            onClick={dismissRecorderMissing}
                            aria-label="Ocultar aviso"
                            className="shrink-0 cursor-pointer px-1 text-[14px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                        >
                            ×
                        </button>
                    </div>
                ) : hardwareNotice ? (
                    <button
                        type="button"
                        onClick={() => {
                            if (hardwareNotice.includes("Componentes")) {
                                handleOpenComponentsFromPalette();
                            }
                            handleHardwareNotice(null);
                        }}
                        title={
                            hardwareNotice.includes("Componentes")
                                ? "Haz clic para abrir Ajustes → Componentes"
                                : "Haz clic para ocultar este aviso"
                        }
                        className="matte-surface matte-surface-interactive matte-press max-w-[70%] cursor-pointer truncate rounded-full bg-[var(--km-surface-elevated)] px-4 py-1 text-[13px] font-normal text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
                    >
                        {hardwareNotice}
                    </button>
                ) : null}
            </footer>
        </div>
    );
}
