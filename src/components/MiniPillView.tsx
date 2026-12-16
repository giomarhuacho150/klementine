import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState, type MouseEvent } from "react";
import { formatRecordingDuration } from "../hooks/useScreenRecorder";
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
  if (mode === "eco") return "Silencio";
  if (mode === "gaming") return "Equilibrado";
  if (mode === "turbo") return "Turbo";
  return `${maxPerfPct}%`;
}

function formatCompactRpm(rpm: number): string {
  if (!Number.isFinite(rpm) || rpm <= 0) return "0 RPM";
  if (rpm >= 1000) {
    return `${(rpm / 1000).toFixed(1)}k RPM`;
  }
  return `${Math.round(rpm)} RPM`;
}

const RECORDING_OPTIONS: {
  mode: RecordingMode;
  label: string;
  hint: string;
}[] = [
  { mode: "video", label: "Grabar pantalla", hint: "Solo vídeo" },
  { mode: "sound", label: "Con sonido del equipo", hint: "Vídeo y audio" },
  { mode: "mic", label: "Con micrófono", hint: "Vídeo y voz" },
  { mode: "sound_mic", label: "Sonido y micrófono", hint: "Todo junto" },
  { mode: "gif", label: "Grabar GIF", hint: "Clip ligero" },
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

  // Activa fondo 100% transparente en el documento mientras está en Modo Píldora
  useEffect(() => {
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

  // Ajusta dimensiones de la ventana transparente dejando 7px de respiro para bordes redondeados y sombra
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    const baseWidth = isRecordingOrPaused ? 560 : 488;
    let targetHeight = 56;
    if (recordMenuOpen) {
      targetHeight = recorderStatus.hasSpectacle ? 340 : 302;
    } else if (lastFinished || missingComponentMsg) {
      targetHeight = 112;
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

  const cpuTemp = Math.round(metrics.cpuTempC);
  const gpuTemp = Math.round(metrics.gpuTempC);
  const dgpuSuspended =
    metrics.dgpuSuspended ||
    metrics.gpuDetail.dedicated?.powerState === "suspended";
  const hasDgpu = Boolean(metrics.gpuDetail.dedicated);
  const primaryFanRpm =
    metrics.fansRpm.length > 0 ? Math.round(Math.max(...metrics.fansRpm)) : 0;

  const cpuWarm = !paused && cpuTemp >= 82;
  const gpuWarm = !paused && hasDgpu && !dgpuSuspended && gpuTemp >= 82;
  const profileLabel = getProfileShortLabel(
    metrics.hardware.cpuLimitMode,
    metrics.hardware.cpuMaxPerfPct,
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-transparent p-[7px] select-none">
      {/* Cápsula flotante liquid-glass de 42px con bordes 999px */}
      <div
        data-tauri-drag-region
        onMouseDown={handleDragMouseDown}
        className="km-pill-capsule flex h-[42px] w-full shrink-0 cursor-grab items-center justify-between gap-2.5 rounded-full px-3.5 active:cursor-grabbing"
      >
        {/* Telemetría limpia en monoespaciado (sin punto cian) */}
        <div
          data-tauri-drag-region
          className="font-mono-num pointer-events-none flex min-w-0 items-center gap-2 whitespace-nowrap"
        >
          {/* CPU */}
          <span className="inline-flex items-baseline gap-1">
            <span className="text-[11px] font-medium text-[var(--km-text-muted)]">
              CPU
            </span>
            <span
              style={cpuWarm ? { color: "var(--km-thermal-warm)" } : undefined}
              className="text-[12.5px] font-semibold text-[var(--km-text-heading)]"
            >
              {paused ? "—" : `${cpuTemp}°`}
            </span>
          </span>

          <span className="text-[11px] text-[var(--km-text-faint)]">·</span>

          {/* GPU */}
          <span className="inline-flex items-baseline gap-1">
            <span className="text-[11px] font-medium text-[var(--km-text-muted)]">
              GPU
            </span>
            {paused ? (
              <span className="text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                —
              </span>
            ) : !hasDgpu ? (
              <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                Integrada
              </span>
            ) : dgpuSuspended ? (
              <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                Reposo
              </span>
            ) : (
              <span
                style={gpuWarm ? { color: "var(--km-thermal-warm)" } : undefined}
                className="text-[12.5px] font-semibold text-[var(--km-text-heading)]"
              >
                {gpuTemp}°
              </span>
            )}
          </span>

          <span className="text-[11px] text-[var(--km-text-faint)]">·</span>

          {/* RPM */}
          <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
            {paused ? "—" : formatCompactRpm(primaryFanRpm)}
          </span>
        </div>

        {/* Acciones minimalistas sin bordes pesados */}
        <div className="flex shrink-0 items-center gap-1">
          <span
            aria-hidden="true"
            className="mr-1 h-4 w-px bg-[var(--km-divider)]"
          />

          {/* Selector de perfil suave */}
          <button
            type="button"
            disabled={switchingProfile}
            onClick={() => void handleCycleProfile()}
            title="Alternar entre Silencio, Equilibrado y Turbo"
            className="matte-press-sm h-7 cursor-pointer rounded-full bg-white/[0.08] px-2.5 text-[11.5px] font-medium text-[var(--km-text-heading)] transition-colors hover:bg-white/[0.15] disabled:opacity-55"
          >
            {switchingProfile ? "…" : profileLabel}
          </button>

          {/* Grabador minimalista (punto rojo SOLO mientras graba) */}
          {isRecordingOrPaused ? (
            <div className="flex h-7 items-center gap-1.5 rounded-full bg-[var(--km-danger-soft)] pr-1 pl-2">
              <span
                style={{
                  backgroundColor:
                    recorderStatus.phase === "paused"
                      ? "var(--km-thermal-warm)"
                      : "var(--km-rec-red)",
                }}
                className={`h-2 w-2 shrink-0 rounded-full ${
                  recorderStatus.phase === "recording" ? "km-rec-pulse" : ""
                }`}
              />
              <span className="font-mono-num text-[11.5px] font-semibold text-[var(--km-text-heading)]">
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
                className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full bg-white/10 text-[var(--km-text-primary)] hover:bg-white/20"
              >
                {recorderStatus.phase === "paused" ? (
                  <svg width="9" height="9" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                    <path d="M3 2.2L10 6L3 9.8V2.2Z" />
                  </svg>
                ) : (
                  <svg width="9" height="9" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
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
                style={{ backgroundColor: "var(--km-rec-red)", color: "#fff" }}
                className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full hover:opacity-90"
              >
                <svg width="8" height="8" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                  <rect x="1.5" y="1.5" width="7" height="7" rx="1.4" />
                </svg>
              </button>
            </div>
          ) : isBusyPhase ? (
            <span className="font-mono-num px-2 text-[11px] font-medium text-[var(--km-accent-text)]">
              {recorderStatus.phase === "converting" ? "GIF…" : "Portal…"}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setRecordMenuOpen((prev) => !prev)}
              aria-expanded={recordMenuOpen}
              aria-label="Grabar pantalla"
              title="Grabar pantalla, sonido o GIF"
              className={`matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors ${
                recordMenuOpen
                  ? "bg-white/[0.16] text-[var(--km-text-heading)]"
                  : "bg-transparent text-[var(--km-text-secondary)] hover:bg-white/[0.1] hover:text-[var(--km-text-primary)]"
              }`}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.75" />
                <circle cx="12" cy="12" r="3.2" fill="currentColor" />
              </svg>
            </button>
          )}

          {/* Expandir limpio sin círculo pesado */}
          <button
            type="button"
            onClick={onRestoreWindow}
            aria-label="Expandir Klementine"
            title="Expandir ventana (Esc)"
            className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-transparent text-[var(--km-text-secondary)] transition-colors hover:bg-white/[0.1] hover:text-[var(--km-text-primary)]"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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

      {/* Cajón flotante esmerilado bajo la cápsula para grabación o avisos */}
      {recordMenuOpen ? (
        <div className="km-pill-drawer animate-overlay-in mt-1.5 flex flex-1 flex-col gap-0.5 overflow-y-auto rounded-[18px] p-2">
          {RECORDING_OPTIONS.map((opt) => (
            <button
              key={opt.mode}
              type="button"
              onClick={() => {
                setRecordMenuOpen(false);
                void onStartRecording(opt.mode);
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-1.5 text-left transition-colors hover:bg-white/10"
            >
              <span className="text-[12.5px] font-medium text-[var(--km-text-primary)]">
                {opt.label}
              </span>
              <span className="text-[11.5px] text-[var(--km-text-muted)]">
                {opt.hint}
              </span>
            </button>
          ))}

          <div className="my-1 border-t border-[var(--km-divider)]" />

          {recorderStatus.hasSpectacle ? (
            <button
              type="button"
              onClick={() => {
                setRecordMenuOpen(false);
                void onLaunchSpectacle();
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-1.5 text-left transition-colors hover:bg-white/10"
            >
              <span className="text-[12.5px] text-[var(--km-text-secondary)]">
                Usar Spectacle
              </span>
              <span className="text-[11px] text-[var(--km-text-muted)]">
                Sistema
              </span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setRecordMenuOpen(false);
              void onOpenRecordingsFolder();
            }}
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-1.5 text-left transition-colors hover:bg-white/10"
          >
            <span className="text-[12.5px] text-[var(--km-text-secondary)]">
              Carpeta de grabaciones
            </span>
            <span className="font-mono-num text-[11px] text-[var(--km-text-muted)]">
              Abrir
            </span>
          </button>
        </div>
      ) : lastFinished ? (
        <div className="km-pill-drawer animate-overlay-in mt-1.5 flex items-center justify-between gap-2 rounded-[16px] px-3.5 py-2">
          <span className="min-w-0 truncate text-[12px] text-[var(--km-text-primary)]">
            {lastFinished.message}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                void onOpenRecordingFile(lastFinished.path);
                onDismissFinished();
              }}
              className="km-active-pill matte-press-sm cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            >
              Abrir
            </button>
            <button
              type="button"
              onClick={() => {
                void onOpenRecordingsFolder();
                onDismissFinished();
              }}
              className="matte-press-sm cursor-pointer rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-[var(--km-text-primary)]"
            >
              Carpeta
            </button>
            <button
              type="button"
              onClick={onDismissFinished}
              aria-label="Cerrar aviso"
              className="cursor-pointer px-1 text-[13px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
            >
              ×
            </button>
          </div>
        </div>
      ) : missingComponentMsg ? (
        <div className="km-pill-drawer animate-overlay-in mt-1.5 flex items-center justify-between gap-2 rounded-[16px] px-3.5 py-2">
          <span className="min-w-0 truncate text-[12px] text-[var(--km-text-primary)]">
            {missingComponentMsg}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onDismissMissing();
                onOpenComponentsSettings();
              }}
              className="km-active-pill matte-press-sm cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            >
              Componentes
            </button>
            <button
              type="button"
              onClick={onDismissMissing}
              aria-label="Cerrar aviso"
              className="cursor-pointer px-1 text-[13px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
            >
              ×
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
