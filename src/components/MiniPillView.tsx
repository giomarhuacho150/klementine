import { useState, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { CpuLimitMode, SystemMetrics } from "../types/system";

interface MiniPillViewProps {
  metrics: SystemMetrics;
  paused: boolean;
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

export function MiniPillView({
  metrics,
  paused,
  onSelectCpuMode,
  onRestoreWindow,
}: MiniPillViewProps) {
  const [switchingProfile, setSwitchingProfile] = useState(false);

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
    <div
      data-tauri-drag-region
      onMouseDown={handleDragMouseDown}
      className="km-mini-hud flex h-screen w-screen cursor-grab items-center justify-between gap-2 overflow-hidden px-3 select-none active:cursor-grabbing"
    >
      {/* Telemetría HUD en una sola línea nítida con JetBrains Mono */}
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
          <span className="text-[10.5px] font-medium tracking-wider text-[var(--km-text-muted)]">
            CPU
          </span>
          <span
            style={cpuWarm ? { color: "var(--km-thermal-warm)" } : undefined}
            className="text-[12px] font-semibold text-[var(--km-text-heading)]"
          >
            {paused ? "—" : `${cpuTemp}°C`}
          </span>
          {!paused ? (
            <span className="text-[11px] font-normal text-[var(--km-text-secondary)]">
              {cpuUsage}%
            </span>
          ) : null}
        </span>

        <span className="text-[11px] text-[var(--km-text-faint)]">·</span>

        {/* GPU */}
        <span className="inline-flex items-baseline gap-1">
          <span className="text-[10.5px] font-medium tracking-wider text-[var(--km-text-muted)]">
            GPU
          </span>
          {paused ? (
            <span className="text-[12px] font-semibold text-[var(--km-text-heading)]">
              —
            </span>
          ) : !hasDgpu ? (
            <span className="text-[11.5px] font-medium text-[var(--km-text-secondary)]">
              iGPU
            </span>
          ) : dgpuSuspended ? (
            <span className="text-[11.5px] font-medium text-[var(--km-text-secondary)]">
              Reposo
            </span>
          ) : (
            <>
              <span
                style={
                  gpuWarm ? { color: "var(--km-thermal-warm)" } : undefined
                }
                className="text-[12px] font-semibold text-[var(--km-text-heading)]"
              >
                {gpuTemp}°C
              </span>
              <span className="text-[11px] font-normal text-[var(--km-text-secondary)]">
                {gpuUsage}%
              </span>
            </>
          )}
        </span>

        <span className="text-[11px] text-[var(--km-text-faint)]">·</span>

        {/* Ventilador RPM */}
        <span className="inline-flex items-baseline gap-1">
          <span className="text-[12px] font-semibold text-[var(--km-text-heading)]">
            {paused ? "—" : primaryFanRpm}
          </span>
          <span className="text-[10px] font-medium tracking-wider text-[var(--km-text-muted)]">
            RPM
          </span>
        </span>
      </div>

      {/* Controles interactivos: ciclo de perfil + expandir a Klementine */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          disabled={switchingProfile}
          onClick={() => void handleCycleProfile()}
          title="Alterna en un clic entre Eco (silencio), Gaming (90%) y Turbo (100%)."
          className="font-mono-num matte-surface matte-surface-interactive matte-press cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)] disabled:opacity-60"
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
  );
}
