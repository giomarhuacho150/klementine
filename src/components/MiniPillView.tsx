import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { formatRecordingDuration } from "../hooks/useScreenRecorder";
import { formatReplayDurationLabel, useI18n } from "../i18n";
import type {
  CpuLimitMode,
  RecorderFinishedEvent,
  RecorderStatus,
  RecordingMode,
  SystemMetrics,
} from "../types/system";

interface MiniPillViewProps {
  metrics: SystemMetrics;
  paused: boolean;
  recorderStatus: RecorderStatus;
  replayEnabled: boolean;
  replayDurationSecs: number;
  liveElapsedSecs: number;
  lastFinished: RecorderFinishedEvent | null;
  missingComponentMsg: string | null;
  onStartRecording: (mode: RecordingMode) => Promise<void>;
  onTogglePauseRecording: () => Promise<void>;
  onStopRecording: () => Promise<void>;
  onSaveReplayClip: () => Promise<void>;
  onLaunchSpectacle: () => Promise<void>;
  onOpenRecordingsFolder: () => Promise<void>;
  onOpenRecordingFile: (path: string) => Promise<void>;
  onDismissFinished: () => void;
  onDismissMissing: () => void;
  onOpenComponentsSettings: () => void;
  onSelectCpuMode: (mode: Exclude<CpuLimitMode, "custom">) => Promise<void>;
  onRestoreWindow: () => void;
}

function getNextProfile(
  current: CpuLimitMode,
): Exclude<CpuLimitMode, "custom"> {
  if (current === "eco") return "gaming";
  if (current === "gaming") return "turbo";
  return "eco";
}

function formatCompactRpm(rpm: number): string {
  if (!Number.isFinite(rpm) || rpm <= 0) return "0 RPM";
  if (rpm >= 1000) {
    return `${(rpm / 1000).toFixed(1)}k RPM`;
  }
  return `${Math.round(rpm)} RPM`;
}

function getThermalDotColor(tempC: number, active: boolean): string {
  if (!active || !Number.isFinite(tempC) || tempC <= 0) {
    return "var(--km-dot-inactive)";
  }
  if (tempC >= 85) return "var(--km-thermal-hot)";
  if (tempC >= 70) return "var(--km-thermal-warm)";
  return "var(--km-accent)";
}

export function MiniPillView({
  metrics,
  paused,
  recorderStatus,
  replayEnabled,
  replayDurationSecs,
  liveElapsedSecs,
  lastFinished,
  missingComponentMsg,
  onStartRecording,
  onTogglePauseRecording,
  onStopRecording,
  onSaveReplayClip,
  onLaunchSpectacle,
  onOpenRecordingsFolder,
  onOpenRecordingFile,
  onDismissFinished,
  onDismissMissing,
  onOpenComponentsSettings,
  onSelectCpuMode,
  onRestoreWindow,
}: MiniPillViewProps) {
  const { t } = useI18n();
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);
  const exitingRef = useRef(false);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const lastRequestedSizeRef = useRef<{ w: number; h: number } | null>(null);

  const recordingOptions: {
    mode: RecordingMode;
    label: string;
    hint: string;
  }[] = [
    { mode: "video", label: t("rec.video"), hint: t("rec.pillVideoHint") },
    { mode: "sound", label: t("rec.sound"), hint: t("rec.pillSoundHint") },
    { mode: "mic", label: t("rec.mic"), hint: t("rec.pillMicHint") },
    { mode: "sound_mic", label: t("rec.soundMic"), hint: t("rec.pillSoundMicHint") },
    { mode: "gif", label: t("rec.gif"), hint: t("rec.pillGifHint") },
  ];

  const replayDurLabel = formatReplayDurationLabel(
    recorderStatus.replayActive
      ? recorderStatus.replayDurationSecs
      : replayDurationSecs,
  );

  const isRecordingOrPaused =
    recorderStatus.phase === "recording" || recorderStatus.phase === "paused";
  const isBusyPhase =
    recorderStatus.phase === "selecting" ||
    recorderStatus.phase === "converting";
  const showPillReplayButton =
    replayEnabled &&
    recorderStatus.replayActive &&
    !isRecordingOrPaused &&
    !isBusyPhase;

  // Activa fondo 100% transparente en el documento mientras está en Modo Píldora
  useEffect(() => {
    exitingRef.current = false;
    const root = document.documentElement;
    root.classList.add("km-pill-mode");
    return () => {
      root.classList.remove("km-pill-mode");
    };
  }, []);

  useEffect(() => {
    if (recorderStatus.phase !== "idle") {
      setRecordMenuOpen(false);
    }
  }, [recorderStatus.phase]);

  // Cierra cualquier desplegable ANTES de salir de Modo Píldora para evitar carreras de redimensionado en Wayland
  const handleSafeRestore = useCallback(() => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    setRecordMenuOpen(false);
    window.requestAnimationFrame(() => {
      onRestoreWindow();
    });
  }, [onRestoreWindow]);

  const handleSafeOpenComponents = useCallback(() => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    setRecordMenuOpen(false);
    onDismissMissing();
    window.requestAnimationFrame(() => {
      onOpenComponentsSettings();
    });
  }, [onDismissMissing, onOpenComponentsSettings]);

  // Mide el ancho exacto de la cápsula (w-fit) para abrazarla sin alas vacías a los lados
  const syncSnugPillWindow = useCallback(() => {
    if (
      exitingRef.current ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      return;
    }

    const measuredCapsuleW = capsuleRef.current
      ? Math.ceil(
          Math.max(
            capsuleRef.current.offsetWidth,
            capsuleRef.current.getBoundingClientRect().width,
          ),
        )
      : 0;

    // 12px = 6px margen exterior a cada lado para la sombra flotante
    const fallbackWidth = isRecordingOrPaused ? 484 : 412;
    let targetWidth =
      measuredCapsuleW > 180 ? measuredCapsuleW + 12 : fallbackWidth;

    let targetHeight = 58;
    if (recordMenuOpen) {
      const replayExtra = replayEnabled ? 52 : 0;
      targetHeight = Math.min(
        476,
        (recorderStatus.hasSpectacle ? 380 : 336) + replayExtra,
      );
      targetWidth = Math.max(targetWidth, 356);
    } else if (lastFinished || missingComponentMsg) {
      targetHeight = 120;
      targetWidth = Math.max(targetWidth, 430);
    }

    targetWidth = Math.max(310, Math.min(560, Math.ceil(targetWidth / 2) * 2));

    const prev = lastRequestedSizeRef.current;
    if (
      prev &&
      Math.abs(prev.w - targetWidth) <= 2 &&
      prev.h === targetHeight
    ) {
      return;
    }
    lastRequestedSizeRef.current = { w: targetWidth, h: targetHeight };

    void invoke("resize_mini_pill", {
      width: targetWidth,
      height: targetHeight,
    }).catch(() => {});
  }, [
    isRecordingOrPaused,
    lastFinished,
    missingComponentMsg,
    recordMenuOpen,
    recorderStatus.hasSpectacle,
    recorderStatus.replayActive,
    replayEnabled,
  ]);

  useLayoutEffect(() => {
    syncSnugPillWindow();
    const rafId = window.requestAnimationFrame(syncSnugPillWindow);
    const settleTimer = window.setTimeout(syncSnugPillWindow, 90);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
    };
  }, [
    syncSnugPillWindow,
    paused,
    metrics.cpuTempC,
    metrics.gpuTempC,
    metrics.dgpuSuspended,
    metrics.hardware.cpuLimitMode,
    recorderStatus.phase,
    liveElapsedSecs,
  ]);

  useEffect(() => {
    const el = capsuleRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      syncSnugPillWindow();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncSnugPillWindow]);

  const handleDragMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    if (e.detail === 2) {
      handleSafeRestore();
      return;
    }
    void getCurrentWindow().startDragging();
  };

  const handleCycleProfile = async () => {
    if (switchingProfile) return;
    const next = getNextProfile(metrics.hardware.cpuLimitMode);
    setSwitchingProfile(true);
    try {
      await onSelectCpuMode(next);
    } finally {
      setSwitchingProfile(false);
    }
  };

  const cpuTemp = Math.round(metrics.cpuTempC);
  const gpuTemp = Math.round(metrics.gpuTempC);
  const dgpuSuspended =
    metrics.dgpuSuspended ||
    metrics.gpuDetail.dedicated?.powerState === "suspended";
  const hasDgpu = Boolean(metrics.gpuDetail.dedicated);
  const primaryFanRpm =
    metrics.fansRpm.length > 0 ? Math.round(Math.max(...metrics.fansRpm)) : 0;

  const cpuHot = !paused && cpuTemp >= 85;
  const cpuWarm = !paused && cpuTemp >= 74 && !cpuHot;
  const gpuActive = !paused && hasDgpu && !dgpuSuspended;
  const gpuHot = gpuActive && gpuTemp >= 85;
  const gpuWarm = gpuActive && gpuTemp >= 74 && !gpuHot;
  const profileLabel =
    metrics.hardware.cpuLimitMode === "eco"
      ? t("power.quiet")
      : metrics.hardware.cpuLimitMode === "gaming"
        ? t("power.balanced")
        : metrics.hardware.cpuLimitMode === "turbo"
          ? t("power.turbo")
          : `${metrics.hardware.cpuMaxPerfPct}%`;

  return (
    <div className="km-view-enter flex h-screen w-screen flex-col items-center overflow-hidden bg-transparent p-[6px] select-none">
      {/* Cápsula compacta estilo isla dinámica ajustada exactamente al contenido */}
      <div
        ref={capsuleRef}
        data-tauri-drag-region
        onMouseDown={handleDragMouseDown}
        className="km-pill-capsule inline-flex h-[46px] w-fit max-w-full shrink-0 cursor-grab items-center gap-2 rounded-full pr-2 pl-3.5 whitespace-nowrap active:cursor-grabbing"
      >
        {/* Telemetría tabular con indicadores térmicos discretos */}
        <div
          data-tauri-drag-region
          className="font-mono-num pointer-events-none flex items-center gap-2 whitespace-nowrap"
        >
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              style={{
                backgroundColor: getThermalDotColor(metrics.cpuTempC, !paused),
              }}
              className="h-1.5 w-1.5 shrink-0 rounded-full"
            />
            <span className="text-[11px] font-medium tracking-[0.02em] text-[var(--km-text-muted)]">
              CPU
            </span>
            <span
              style={
                cpuHot
                  ? { color: "var(--km-thermal-hot)" }
                  : cpuWarm
                    ? { color: "var(--km-thermal-warm)" }
                    : undefined
              }
              className="text-[13px] font-semibold text-[var(--km-text-heading)]"
            >
              {paused ? "—" : `${cpuTemp}°`}
            </span>
          </span>

          <span
            aria-hidden="true"
            className="h-3 w-px bg-[var(--km-divider)] opacity-75"
          />

          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              style={{
                backgroundColor: getThermalDotColor(
                  metrics.gpuTempC,
                  gpuActive,
                ),
              }}
              className="h-1.5 w-1.5 shrink-0 rounded-full"
            />
            <span className="text-[11px] font-medium tracking-[0.02em] text-[var(--km-text-muted)]">
              GPU
            </span>
            {paused ? (
              <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                —
              </span>
            ) : !hasDgpu ? (
              <span className="text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                iGPU
              </span>
            ) : dgpuSuspended ? (
              <span className="text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                {t("gpu.sleep")}
              </span>
            ) : (
              <span
                style={
                  gpuHot
                    ? { color: "var(--km-thermal-hot)" }
                    : gpuWarm
                      ? { color: "var(--km-thermal-warm)" }
                      : undefined
                }
                className="text-[13px] font-semibold text-[var(--km-text-heading)]"
              >
                {gpuTemp}°
              </span>
            )}
          </span>

          <span
            aria-hidden="true"
            className="h-3 w-px bg-[var(--km-divider)] opacity-75"
          />

          <span className="text-[12.5px] font-medium text-[var(--km-text-secondary)]">
            {paused ? "—" : formatCompactRpm(primaryFanRpm)}
          </span>
        </div>

        {/* Divisor limpio entre sensores y controles */}
        <span
          aria-hidden="true"
          className="mx-0.5 h-4.5 w-px shrink-0 bg-[var(--km-divider)]"
        />

        {/* Acciones compactas */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={switchingProfile}
            onClick={() => void handleCycleProfile()}
            title={t("pill.cycleProfileTip")}
            className="km-pill-btn matte-press-sm h-7.5 cursor-pointer rounded-full px-2.5 text-[12px] font-semibold text-[var(--km-text-heading)] transition-colors disabled:opacity-55"
          >
            {switchingProfile ? "…" : profileLabel}
          </button>

          {isRecordingOrPaused ? (
            <div className="flex h-7.5 items-center gap-1.5 rounded-full border border-[var(--km-danger-border)] bg-[var(--km-danger-soft)] pr-1 pl-2.5">
              <span
                style={{
                  backgroundColor:
                    recorderStatus.phase === "paused"
                      ? "var(--km-thermal-warm)"
                      : "var(--km-rec-red)",
                }}
                className={`h-2 w-2 shrink-0 rounded-full ${
                  recorderStatus.phase === "recording" ? "km-rec-indicator" : ""
                }`}
              />
              <span className="font-mono-num text-[12px] font-semibold text-[var(--km-text-heading)]">
                {formatRecordingDuration(liveElapsedSecs)}
              </span>

              <button
                type="button"
                onClick={() => void onTogglePauseRecording()}
                title={
                  recorderStatus.phase === "paused"
                    ? t("rec.resumeRecording")
                    : t("rec.pauseRecording")
                }
                aria-label={
                  recorderStatus.phase === "paused"
                    ? t("rec.resumeRecording")
                    : t("rec.pauseRecording")
                }
                className="km-chip matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-primary)]"
              >
                {recorderStatus.phase === "paused" ? (
                  <svg
                    width="9.5"
                    height="9.5"
                    viewBox="0 0 12 12"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M3 2.2L10 6L3 9.8V2.2Z" />
                  </svg>
                ) : (
                  <svg
                    width="9.5"
                    height="9.5"
                    viewBox="0 0 12 12"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <rect x="2.5" y="2" width="2.5" height="8" rx="0.8" />
                    <rect x="7" y="2" width="2.5" height="8" rx="0.8" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                onClick={() => void onStopRecording()}
                title={t("rec.stopAndSave")}
                aria-label={t("rec.stopRecording")}
                style={{ backgroundColor: "var(--km-rec-red)", color: "#fff" }}
                className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full hover:opacity-90"
              >
                <svg
                  width="8.5"
                  height="8.5"
                  viewBox="0 0 10 10"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <rect x="1.5" y="1.5" width="7" height="7" rx="1.4" />
                </svg>
              </button>
            </div>
          ) : isBusyPhase ? (
            <span className="font-mono-num px-2 text-[11.5px] font-medium text-[var(--km-accent-text)]">
              {recorderStatus.phase === "converting"
                ? t("rec.gifShort")
                : t("rec.portalShort")}
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setRecordMenuOpen((prev) => !prev)}
                aria-expanded={recordMenuOpen}
                aria-label={t("rec.recordScreen")}
                title={t("pill.recordTip")}
                className={`matte-press-sm relative flex h-7.5 w-7.5 cursor-pointer items-center justify-center rounded-full border transition-colors ${
                  recordMenuOpen
                    ? "km-active-pill"
                    : "km-pill-icon-btn border-transparent text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                }`}
              >
                <svg
                  width="14.5"
                  height="14.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    cx="12"
                    cy="12"
                    r="8"
                    stroke="currentColor"
                    strokeWidth="1.75"
                  />
                  <circle
                    cx="12"
                    cy="12"
                    r="3.2"
                    fill="var(--km-rec-red)"
                  />
                </svg>
              </button>

              {showPillReplayButton ? (
                <button
                  type="button"
                  disabled={recorderStatus.replaySaving}
                  onClick={() => {
                    setRecordMenuOpen(false);
                    void onSaveReplayClip();
                  }}
                  title={t("rec.saveLastDuration", {
                    duration: replayDurLabel,
                  })}
                  aria-label={t("rec.saveLastDuration", {
                    duration: replayDurLabel,
                  })}
                  className="km-pill-btn matte-press-sm flex h-7.5 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-primary)] disabled:opacity-55"
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="opacity-85"
                  >
                    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                    <path d="M3 3v5h5" />
                  </svg>
                  <span className="font-mono-num">
                    {recorderStatus.replaySaving ? "…" : replayDurLabel}
                  </span>
                </button>
              ) : null}
            </>
          )}

          <button
            type="button"
            onClick={handleSafeRestore}
            aria-label={t("pill.expandApp")}
            title={t("pill.expandTip")}
            className="km-pill-icon-btn matte-press-sm flex h-7.5 w-7.5 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-primary)]"
          >
            <svg
              width="13.5"
              height="13.5"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M9.75 2.75H13.25V6.25M13 3L9.25 6.75M6.25 13.25H2.75V9.75M3 13L6.75 9.25"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* Cajón flotante bajo la cápsula con scroll seguro para que ningún botón quede recortado */}
      {recordMenuOpen ? (
        <div className="km-pill-drawer matte-scroll animate-overlay-in mt-1.5 flex min-h-0 w-full flex-1 flex-col gap-1 overflow-y-auto rounded-[18px] p-2">
          {replayEnabled ? (
            <>
              {recorderStatus.replayActive ? (
                <button
                  type="button"
                  disabled={recorderStatus.replaySaving}
                  onClick={() => {
                    setRecordMenuOpen(false);
                    void onSaveReplayClip();
                  }}
                  className="km-active-pill matte-press-sm flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[11px] text-[13px] font-semibold disabled:opacity-55"
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                    <path d="M3 3v5h5" />
                  </svg>
                  <span>
                    {recorderStatus.replaySaving
                      ? t("rec.savingClip")
                      : t("rec.saveLastDuration", {
                          duration: replayDurLabel,
                        })}
                  </span>
                </button>
              ) : (
                <div
                  aria-disabled="true"
                  className="flex h-8.5 w-full shrink-0 select-none items-center justify-center rounded-[11px] px-3 text-[12.5px] font-medium text-[var(--km-text-muted)]"
                >
                  {t("rec.preparingReplay")}
                </div>
              )}
              <div className="my-0.5 shrink-0 border-t border-[var(--km-divider)]" />
            </>
          ) : null}

          {recordingOptions.map((opt) => (
            <button
              key={opt.mode}
              type="button"
              onClick={() => {
                setRecordMenuOpen(false);
                void onStartRecording(opt.mode);
              }}
              className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-left transition-colors hover:bg-[var(--km-chip-hover)]"
            >
              <span className="text-[13.5px] font-medium text-[var(--km-text-primary)]">
                {opt.label}
              </span>
              <span className="text-[12px] text-[var(--km-text-muted)]">
                {opt.hint}
              </span>
            </button>
          ))}

          <div className="my-1 shrink-0 border-t border-[var(--km-divider)]" />

          {recorderStatus.hasSpectacle ? (
            <button
              type="button"
              onClick={() => {
                setRecordMenuOpen(false);
                void onLaunchSpectacle();
              }}
              className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-left transition-colors hover:bg-[var(--km-chip-hover)]"
            >
              <span className="text-[13.5px] text-[var(--km-text-secondary)]">
                {t("rec.useSpectacle")}
              </span>
              <span className="text-[12px] text-[var(--km-text-muted)]">
                {t("common.system")}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setRecordMenuOpen(false);
              void onOpenRecordingsFolder();
            }}
            className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-left transition-colors hover:bg-[var(--km-chip-hover)]"
          >
            <span className="text-[13.5px] text-[var(--km-text-secondary)]">
              {t("rec.recordingsFolder")}
            </span>
            <span className="font-mono-num text-[12px] text-[var(--km-text-muted)]">
              {t("common.open")}
            </span>
          </button>
        </div>
      ) : lastFinished ? (
        <div className="km-pill-drawer animate-overlay-in mt-1.5 flex w-full items-center justify-between gap-2 rounded-[16px] px-3.5 py-2.5">
          <span className="min-w-0 truncate text-[13px] text-[var(--km-text-primary)]">
            {lastFinished.message}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                void onOpenRecordingFile(lastFinished.path);
                onDismissFinished();
              }}
              className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium whitespace-nowrap"
            >
              {t("rec.watchVideo")}
            </button>
            <button
              type="button"
              onClick={() => {
                void onOpenRecordingsFolder();
                onDismissFinished();
              }}
              className="km-chip matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[12px] whitespace-nowrap text-[var(--km-text-primary)]"
            >
              {t("rec.openFolder")}
            </button>
            <button
              type="button"
              onClick={onDismissFinished}
              aria-label={t("common.dismissNotice")}
              className="cursor-pointer px-1 text-[14px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
            >
              ×
            </button>
          </div>
        </div>
      ) : missingComponentMsg ? (
        <div className="km-pill-drawer animate-overlay-in mt-1.5 flex w-full items-center justify-between gap-2 rounded-[16px] px-3.5 py-2.5">
          <span className="min-w-0 truncate text-[13px] text-[var(--km-text-primary)]">
            {missingComponentMsg}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleSafeOpenComponents}
              className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium whitespace-nowrap"
            >
              {t("settings.tab.myDevice")}
            </button>
            <button
              type="button"
              onClick={onDismissMissing}
              aria-label={t("common.dismissNotice")}
              className="cursor-pointer px-1 text-[14px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
            >
              ×
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
