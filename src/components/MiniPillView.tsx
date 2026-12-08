import { useEffect, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  CpuLimitMode,
  RecorderFinishedEvent,
  RecorderStatus,
  RecordingMode,
  SystemMetrics,
} from "../types/system";
import { formatRecordingDuration } from "../hooks/useScreenRecorder";

interface MiniPillViewProps {
  metrics: SystemMetrics;
  paused: boolean;
  recorderStatus: RecorderStatus;
  liveElapsedSecs: number;
  lastFinished: RecorderFinishedEvent | null;
  missingComponentMsg: string | null;
  onStartRecording: (mode: RecordingMode) => Promise<void>;
  onTogglePauseRecording: () => Promise<void>;
  onStopRecording: () => Promise<void>;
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

function getProfileShortLabel(mode: CpuLimitMode, maxPerfPct: number): string {
  if (mode === "eco") return "Eco";
  if (mode === "gaming") return "Gaming";
  if (mode === "turbo") return "Turbo";
  return `${maxPerfPct}%`;
}

const RECORDING_OPTIONS: {
  mode: RecordingMode;
  label: string;
  hint: string;
}[] = [
  { mode: "video", label: "Grabar", hint: "Solo pantalla" },
  { mode: "sound", label: "Grabar con sonido", hint: "Audio del equipo" },
  { mode: "mic", label: "Grabar con micrófono", hint: "Tu voz" },
  { mode: "sound_mic", label: "Sonido y micrófono", hint: "Equipo y voz" },
  { mode: "gif", label: "Grabar GIF", hint: "Convierte al detener" },
];

export function MiniPillView({
  metrics,
  paused,
  recorderStatus,
  liveElapsedSecs,
  lastFinished,
  missingComponentMsg,
  onStartRecording,
  onTogglePauseRecording,
  onStopRecording,
  onLaunchSpectacle,
  onOpenRecordingsFolder,
  onOpenRecordingFile,
  onDismissFinished,
  onDismissMissing,
  onOpenComponentsSettings,
  onSelectCpuMode,
  onRestoreWindow,
}: MiniPillViewProps) {
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);

  const isRecordingOrPaused =
    recorderStatus.phase === "recording" || recorderStatus.phase === "paused";
  const isBusyPhase =
    recorderStatus.phase === "selecting" ||
    recorderStatus.phase === "converting";

  // Cierra el menú en cuanto empieza una grabación
  useEffect(() => {
    if (recorderStatus.phase !== "idle") {
      setRecordMenuOpen(false);
    }
  }, [recorderStatus.phase]);

  // Ajusta el tamaño exacto de la ventana flotante Mini-Píldora según menú/banner/grabación
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    const baseWidth = isRecordingOrPaused ? 610 : 520;
    let targetHeight = 56;
    if (recordMenuOpen) {
      targetHeight = recorderStatus.hasSpectacle ? 344 : 306;
    } else if (lastFinished || missingComponentMsg) {
      targetHeight = 104;
    }
    void invoke("resize_mini_pill", {
      width: baseWidth,
      height: targetHeight,
    }).catch(() => {});
  }, [
    isRecordingOrPaused,
    lastFinished,
    missingComponentMsg,
    recordMenuOpen,
    recorderStatus.hasSpectacle,
  ]);

  const handleDragMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    if (e.detail === 2) {
      onRestoreWindow();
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

  const handlePickMode = (mode: RecordingMode) => {
    setRecordMenuOpen(false);
    void onStartRecording(mode);
  };

  const cpuTemp = Math.round(metrics.cpuTempC);
  const cpuUsage = Math.round(metrics.cpuUsage);
  const gpuTemp = Math.round(metrics.gpuTempC);
  const gpuUsage = Math.round(metrics.gpuUsage);
  const dgpuSuspended =
    metrics.dgpuSuspended ||
    metrics.gpuDetail.dedicated?.powerState === "suspended";
  const hasDgpu = Boolean(metrics.gpuDetail.dedicated);

  const primaryFanRpm =
    metrics.fansRpm.length > 0 ? Math.round(Math.max(...metrics.fansRpm)) : 0;

  const peakTemp = Math.max(
    cpuTemp,
    hasDgpu && !dgpuSuspended ? gpuTemp : 0,
  );
  const indicatorColor = paused
    ? "var(--km-dot-inactive)"
    : peakTemp >= 88
      ? "var(--km-hud-hot)"
      : peakTemp >= 78
        ? "var(--km-thermal-warm)"
        : "var(--km-hud-ok)";

  const cpuWarm = !paused && cpuTemp >= 82;
  const gpuWarm = !paused && hasDgpu && !dgpuSuspended && gpuTemp >= 82;
  const profileLabel = getProfileShortLabel(
    metrics.hardware.cpuLimitMode,
    metrics.hardware.cpuMaxPerfPct,
  );

  return (
    <div className="km-mini-hud flex h-screen w-screen flex-col overflow-hidden select-none">
      {/* Barra superior HUD de 56px */}
      <div
        data-tauri-drag-region
        onMouseDown={handleDragMouseDown}
        className="flex h-[56px] w-full shrink-0 cursor-grab items-center justify-between gap-2 px-3 active:cursor-grabbing"
      >
        {/* Telemetría HUD */}
        <div
          data-tauri-drag-region
          className="font-mono-num pointer-events-none flex min-w-0 items-center gap-2 whitespace-nowrap"
        >
          <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
            {!paused ? (
              <span
                aria-hidden="true"
                style={{ backgroundColor: indicatorColor }}
                className="km-status-pulse absolute inset-0 rounded-full"
              />
            ) : null}
            <span
              style={{ backgroundColor: indicatorColor }}
              className="relative h-2 w-2 rounded-full"
            />
          </span>

          {/* CPU */}
          <span className="inline-flex items-baseline gap-1">
            <span className="text-[11px] font-medium tracking-wider text-[var(--km-text-muted)]">
              CPU
            </span>
            <span
              style={cpuWarm ? { color: "var(--km-thermal-warm)" } : undefined}
              className="text-[12.5px] font-semibold text-[var(--km-text-heading)]"
            >
              {paused ? "—" : `${cpuTemp}°C`}
            </span>
            {!paused && !isRecordingOrPaused ? (
              <span className="text-[11.5px] font-normal text-[var(--km-text-secondary)]">
                {cpuUsage}%
              </span>
            ) : null}
          </span>

          <span className="text-[11px] text-[var(--km-text-faint)]">·</span>

          {/* GPU */}
          <span className="inline-flex items-baseline gap-1">
            <span className="text-[11px] font-medium tracking-wider text-[var(--km-text-muted)]">
              GPU
            </span>
            {paused ? (
              <span className="text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                —
              </span>
            ) : !hasDgpu ? (
              <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                iGPU
              </span>
            ) : dgpuSuspended ? (
              <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                Reposo
              </span>
            ) : (
              <>
                <span
                  style={
                    gpuWarm ? { color: "var(--km-thermal-warm)" } : undefined
                  }
                  className="text-[12.5px] font-semibold text-[var(--km-text-heading)]"
                >
                  {gpuTemp}°C
                </span>
                {!isRecordingOrPaused ? (
                  <span className="text-[11.5px] font-normal text-[var(--km-text-secondary)]">
                    {gpuUsage}%
                  </span>
                ) : null}
              </>
            )}
          </span>

          <span className="text-[11px] text-[var(--km-text-faint)]">·</span>

          {/* Ventilador RPM */}
          <span className="inline-flex items-baseline gap-1">
            <span className="text-[12.5px] font-semibold text-[var(--km-text-heading)]">
              {paused ? "—" : primaryFanRpm}
            </span>
            <span className="text-[10.5px] font-medium tracking-wider text-[var(--km-text-muted)]">
              RPM
            </span>
          </span>
        </div>

        {/* Controles: grabador de pantalla + ciclo de perfil + expandir */}
        <div className="flex shrink-0 items-center gap-1.5">
          {isRecordingOrPaused ? (
            <div className="matte-surface flex items-center gap-1.5 rounded-full bg-[var(--km-surface-elevated)] py-0.5 pr-1 pl-2.5">
              <span
                style={{
                  backgroundColor:
                    recorderStatus.phase === "paused"
                      ? "var(--km-thermal-warm)"
                      : "var(--km-hud-hot)",
                }}
                className={`h-2 w-2 shrink-0 rounded-full ${
                  recorderStatus.phase === "recording" ? "km-rec-pulse" : ""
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
                    ? "Reanudar grabación"
                    : "Pausar grabación"
                }
                aria-label={
                  recorderStatus.phase === "paused"
                    ? "Reanudar grabación"
                    : "Pausar grabación"
                }
                className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface-subtle)] text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
              >
                {recorderStatus.phase === "paused" ? (
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                    <path d="M3 2.2L10 6L3 9.8V2.2Z" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                    <rect x="2.5" y="2" width="2.5" height="8" rx="0.8" />
                    <rect x="7" y="2" width="2.5" height="8" rx="0.8" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                onClick={() => void onStopRecording()}
                title="Detener y guardar grabación"
                aria-label="Detener grabación"
                style={{ backgroundColor: "var(--km-hud-hot)", color: "#fff" }}
                className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full hover:opacity-90"
              >
                <svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                  <rect x="1.5" y="1.5" width="7" height="7" rx="1.4" />
                </svg>
              </button>
            </div>
          ) : isBusyPhase ? (
            <span className="font-mono-num matte-surface rounded-full bg-[var(--km-surface-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--km-accent)]">
              {recorderStatus.phase === "converting" ? "GIF…" : "Portal…"}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setRecordMenuOpen((prev) => !prev)}
              aria-expanded={recordMenuOpen}
              aria-label="Grabar pantalla"
              title="Grabar pantalla (vídeo, audio o GIF)"
              className={`matte-surface matte-surface-interactive matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full ${
                recordMenuOpen
                  ? "bg-[var(--km-accent)] text-[var(--km-accent-fg)]"
                  : "bg-[var(--km-surface-elevated)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
              }`}
            >
              <span
                style={{
                  backgroundColor: recordMenuOpen
                    ? "currentColor"
                    : "var(--km-hud-hot)",
                }}
                className="h-2.5 w-2.5 rounded-full"
              />
            </button>
          )}

          <button
            type="button"
            disabled={switchingProfile}
            onClick={() => void handleCycleProfile()}
            title="Alterna en un clic entre Eco (silencio), Gaming (90%) y Turbo (100%)."
            className="font-mono-num matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)] disabled:opacity-60"
          >
            {switchingProfile ? "…" : profileLabel}
          </button>

          <button
            type="button"
            onClick={onRestoreWindow}
            aria-label="Expandir Klementine"
            title="Expandir de vuelta a la ventana completa de Klementine (Esc)."
            className="matte-surface matte-surface-interactive matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface-elevated)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
          >
            <svg
              width="12.5"
              height="12.5"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M9.75 2.75H13.25V6.25M13 3L9.25 6.75M6.25 13.25H2.75V9.75M3 13L6.75 9.25"
                stroke="currentColor"
                strokeWidth="1.45"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* Menú desplegable de grabación integrado en Modo Píldora */}
      {recordMenuOpen ? (
        <div
          style={{ borderTop: "1px solid var(--km-divider)" }}
          className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-2"
        >
          {RECORDING_OPTIONS.map((opt) => (
            <button
              key={opt.mode}
              type="button"
              onClick={() => handlePickMode(opt.mode)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-left transition-colors hover:bg-[var(--km-surface-hover)]"
            >
              <span className="text-[13px] font-medium text-[var(--km-text-primary)]">
                {opt.label}
              </span>
              <span className="text-[12px] text-[var(--km-text-muted)]">
                {opt.hint}
              </span>
            </button>
          ))}

          <div
            style={{ borderTop: "1px solid var(--km-divider)" }}
            className="my-0.5"
          />

          {recorderStatus.hasSpectacle ? (
            <button
              type="button"
              onClick={() => {
                setRecordMenuOpen(false);
                void onLaunchSpectacle();
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-left transition-colors hover:bg-[var(--km-surface-hover)]"
            >
              <span className="text-[13px] font-medium text-[var(--km-text-primary)]">
                Usar Spectacle
              </span>
              <span className="text-[12px] text-[var(--km-text-muted)]">
                Usar herramienta del sistema
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setRecordMenuOpen(false);
              void onOpenRecordingsFolder();
            }}
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-left transition-colors hover:bg-[var(--km-surface-hover)]"
          >
            <span className="text-[13px] text-[var(--km-text-secondary)]">
              Abrir carpeta de grabaciones
            </span>
            <span className="font-mono-num text-[11.5px] text-[var(--km-text-muted)]">
              Klementine
            </span>
          </button>
        </div>
      ) : lastFinished ? (
        <div
          style={{ borderTop: "1px solid var(--km-divider)" }}
          className="flex flex-1 items-center justify-between gap-2 px-3 py-1.5"
        >
          <span className="min-w-0 truncate text-[12.5px] text-[var(--km-text-primary)]">
            {lastFinished.message}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                void onOpenRecordingFile(lastFinished.path);
                onDismissFinished();
              }}
              className="matte-press-sm cursor-pointer rounded-full bg-[var(--km-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--km-accent-fg)]"
            >
              Abrir
            </button>
            <button
              type="button"
              onClick={() => {
                void onOpenRecordingsFolder();
                onDismissFinished();
              }}
              className="matte-press-sm cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-2.5 py-1 text-[11.5px] text-[var(--km-text-primary)]"
            >
              Carpeta
            </button>
            <button
              type="button"
              onClick={onDismissFinished}
              aria-label="Cerrar aviso"
              className="cursor-pointer px-1 text-[14px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
            >
              ×
            </button>
          </div>
        </div>
      ) : missingComponentMsg ? (
        <div
          style={{ borderTop: "1px solid var(--km-divider)" }}
          className="flex flex-1 items-center justify-between gap-2 px-3 py-1.5"
        >
          <span className="min-w-0 truncate text-[12.5px] text-[var(--km-text-primary)]">
            {missingComponentMsg}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onDismissMissing();
                onOpenComponentsSettings();
              }}
              className="matte-press-sm cursor-pointer rounded-full bg-[var(--km-accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--km-accent-fg)]"
            >
              Componentes
            </button>
            <button
              type="button"
              onClick={onDismissMissing}
              aria-label="Cerrar aviso"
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
