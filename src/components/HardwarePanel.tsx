import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  HardwareState,
  PowerModeId,
  PowerProfile,
  SystemMetrics,
  UserPreset,
} from "../types/system";
import {
  formatPresetSummary,
  isPresetActive,
  MAX_USER_PRESETS,
} from "../hooks/useUserPresets";
import { getHumanTempLabel } from "../utils/temperatures";
import { PillCapsule, SurfaceCard } from "./ui/SurfaceCard";
import { MatteProgressBar } from "./ui/MatteProgressBar";
import { SegmentedControl, type SegmentedOption } from "./ui/SegmentedControl";
import { MatteSwitch } from "./ui/MatteSwitch";

interface HardwarePanelProps {
  metrics: SystemMetrics;
  presets: UserPreset[];
  canAddPreset: boolean;
  onApplyUserPreset: (preset: UserPreset) => Promise<HardwareState | null>;
  onSaveCurrentPreset: (
    name: string,
    hardware: HardwareState,
  ) => UserPreset | null;
  onOverwritePreset: (
    id: string,
    name: string,
    hardware: HardwareState,
  ) => void;
  onDeletePreset: (id: string) => void;
  onResetPresets: () => void;
  onHardwareNotice: (message: string | null) => void;
}

const PROFILES: SegmentedOption<PowerModeId>[] = [
  {
    id: "quiet",
    label: "Silencio" satisfies PowerProfile,
    title:
      "Modo Eco (50%): baja el consumo y el calor para trabajar en silencio y alargar la batería.",
  },
  {
    id: "balanced",
    label: "Equilibrado" satisfies PowerProfile,
    title:
      "Modo Gaming 90%: ofrece gran fluidez a diario y en juegos con varios grados menos de temperatura.",
  },
  {
    id: "turbo",
    label: "Turbo" satisfies PowerProfile,
    title:
      "Modo Turbo 100%: entrega toda la potencia y refuerza la ventilación para tareas muy exigentes.",
  },
];

export function computeFanSpinDuration(rpm: number): string | undefined {
  if (!Number.isFinite(rpm) || rpm <= 0) return undefined;
  const stepped = Math.max(480, Math.min(7200, Math.round(rpm / 120) * 120));
  const seconds = Math.max(0.34, Math.min(2.6, 2650 / stepped));
  return `${seconds.toFixed(2)}s`;
}

export function FanBladeIcon({
  rpm = 0,
  className = "",
}: {
  rpm?: number;
  className?: string;
}) {
  const spinDuration = computeFanSpinDuration(rpm);

  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      style={spinDuration ? { animationDuration: spinDuration } : undefined}
      className={`shrink-0 text-[var(--km-text-primary)] ${
        spinDuration ? "fan-spin" : ""
      } ${className}`}
    >
      <path
        d="M12 10.2C10.9 6.6 11.7 3 14.3 3C16.5 3 17.8 5.2 16.4 7.7C15.5 9.3 14.1 10.1 12 10.2Z"
        fill="currentColor"
      />
      <path
        d="M13.8 12C17.4 10.9 21 11.7 21 14.3C21 16.5 18.8 17.8 16.3 16.4C14.7 15.5 13.9 14.1 13.8 12Z"
        fill="currentColor"
      />
      <path
        d="M12 13.8C13.1 17.4 12.3 21 9.7 21C7.5 21 6.2 18.8 7.6 16.3C8.5 14.7 9.9 13.9 12 13.8Z"
        fill="currentColor"
      />
      <path
        d="M10.2 12C6.6 13.1 3 12.3 3 9.7C3 7.5 5.2 6.2 7.7 7.6C9.3 8.5 10.1 9.9 10.2 12Z"
        fill="currentColor"
      />
      <circle cx="12" cy="12" r="1.9" fill="var(--km-surface)" />
    </svg>
  );
}

interface MetricCardProps {
  label: string;
  usage: number;
  tempC: number;
  suspended?: boolean;
  staggerIndex?: number;
}

function MetricCard({
  label,
  usage,
  tempC,
  suspended = false,
  staggerIndex,
}: MetricCardProps) {
  const clampedUsage = Math.max(0, Math.min(100, Math.round(usage)));
  const roundedTemp = Math.round(tempC);
  const humanTemp =
    suspended && roundedTemp <= 0 ? "En reposo" : getHumanTempLabel(roundedTemp);
  const isHot = !suspended && humanTemp === "Caliente";

  return (
    <SurfaceCard
      interactive
      staggerIndex={staggerIndex}
      className="flex flex-col gap-[clamp(10px,1.35vh,17px)] px-[clamp(18px,1.7vw,26px)] py-[clamp(13px,1.65vh,22px)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[clamp(12.5px,0.95vw,14.5px)] font-normal text-[var(--km-text-secondary)]">
          {label} (<span className="font-mono-num">{clampedUsage}%</span>)
        </span>
        <div className="flex items-baseline gap-1.5">
          <span
            style={isHot ? { color: "var(--km-thermal-warm)" } : undefined}
            className="text-[clamp(11px,0.8vw,12.5px)] font-normal text-[var(--km-text-muted)]"
          >
            {humanTemp}
          </span>
          <span className="text-[11px] text-[var(--km-text-faint)]">·</span>
          <span className="font-mono-num text-[clamp(14px,1.08vw,17px)] font-medium text-[var(--km-text-primary)]">
            {suspended && roundedTemp <= 0 ? "0°C" : `${roundedTemp}°C`}
          </span>
        </div>
      </div>
      <MatteProgressBar value={clampedUsage} />
    </SurfaceCard>
  );
}

export function formatBatterySubLabel(
  status: string | null,
  powerW: number | null,
): string {
  const norm = (status ?? "").trim().toLowerCase();
  const hasPower = powerW !== null && Number.isFinite(powerW) && powerW >= 0.5;
  if (norm === "charging") {
    return hasPower ? `+${powerW.toFixed(0)} W` : "Cargando";
  }
  if (norm === "discharging") {
    return hasPower ? `-${powerW.toFixed(0)} W` : "En batería";
  }
  if (norm === "full" || norm === "not charging") {
    return "Enchufado";
  }
  return hasPower ? `${powerW.toFixed(0)} W` : "Enchufado";
}

export function formatInvokeError(err: unknown): string {
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return "No se pudo aplicar el ajuste de hardware.";
}

export function HardwarePanel({
  metrics,
  presets,
  canAddPreset,
  onApplyUserPreset,
  onSaveCurrentPreset,
  onOverwritePreset,
  onDeletePreset,
  onResetPresets,
  onHardwareNotice,
}: HardwarePanelProps) {
  const [hwState, setHwState] = useState<HardwareState>(metrics.hardware);
  const [presetPopoverOpen, setPresetPopoverOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState("");
  const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);
  const pendingOps = useRef(0);
  const presetPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pendingOps.current === 0) {
      setHwState(metrics.hardware);
    }
  }, [metrics.hardware]);

  useEffect(() => {
    if (!presetPopoverOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        presetPopoverRef.current &&
        !presetPopoverRef.current.contains(e.target as Node)
      ) {
        setPresetPopoverOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPresetPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKey);
    };
  }, [presetPopoverOpen]);

  const handleApplyPreset = async (preset: UserPreset) => {
    if (applyingPresetId) return;
    const snapshot = hwState;
    setApplyingPresetId(preset.id);
    pendingOps.current += 1;
    try {
      const updated = await onApplyUserPreset(preset);
      if (updated) {
        setHwState(updated);
      }
    } catch {
      setHwState(snapshot);
    } finally {
      pendingOps.current = Math.max(0, pendingOps.current - 1);
      setApplyingPresetId(null);
    }
  };

  const handleCreatePreset = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const created = onSaveCurrentPreset(newPresetName, hwState);
    if (created) {
      setNewPresetName("");
      onHardwareNotice(
        `Ajuste rápido «${created.name}» guardado (${formatPresetSummary(created)}).`,
      );
    }
  };

  const currentSummaryPreview = formatPresetSummary({
    id: "current",
    name: "Actual",
    cpuMode: hwState.cpuLimitMode,
    cpuCustomPct:
      hwState.cpuLimitMode === "custom" ? hwState.cpuMaxPerfPct : undefined,
    fanMode: hwState.fanMode,
    fanSpeedPct: hwState.fanSpeedPct,
  });

  const handleSelectPowerMode = async (mode: PowerModeId) => {
    if (mode === hwState.powerMode && pendingOps.current === 0) return;

    const snapshot = hwState;
    setHwState((prev) => ({
      ...prev,
      powerMode: mode,
      cpuLimitMode:
        mode === "quiet" ? "eco" : mode === "balanced" ? "gaming" : "turbo",
      cpuMaxPerfPct: mode === "quiet" ? 50 : mode === "balanced" ? 90 : 100,
      maxFan: false,
    }));
    pendingOps.current += 1;

    try {
      const updated = await invoke<HardwareState>("set_power_mode", { mode });
      setHwState(updated);
      onHardwareNotice(null);
    } catch (err) {
      setHwState(snapshot);
      onHardwareNotice(formatInvokeError(err));
    } finally {
      pendingOps.current = Math.max(0, pendingOps.current - 1);
    }
  };

  const handleToggleBatteryLimiter = async () => {
    const nextEnabled = !hwState.batteryLimiter;
    const snapshot = hwState;
    setHwState((prev) => ({ ...prev, batteryLimiter: nextEnabled }));
    pendingOps.current += 1;

    try {
      const updated = await invoke<HardwareState>("set_battery_limiter", {
        enabled: nextEnabled,
      });
      setHwState(updated);
      onHardwareNotice(null);
    } catch (err) {
      setHwState(snapshot);
      onHardwareNotice(formatInvokeError(err));
    } finally {
      pendingOps.current = Math.max(0, pendingOps.current - 1);
    }
  };

  const handleToggleMaxFan = async () => {
    const nextEnabled = !hwState.maxFan;
    const snapshot = hwState;
    setHwState((prev) => ({ ...prev, maxFan: nextEnabled }));
    pendingOps.current += 1;

    try {
      const updated = await invoke<HardwareState>("set_max_fan", {
        enabled: nextEnabled,
      });
      setHwState(updated);
      onHardwareNotice(null);
    } catch (err) {
      setHwState(snapshot);
      onHardwareNotice(formatInvokeError(err));
    } finally {
      pendingOps.current = Math.max(0, pendingOps.current - 1);
    }
  };

  const fan1Rpm = metrics.fansRpm[0] ?? 0;
  const fan2Rpm = metrics.fansRpm[1] ?? 0;

  return (
    <section className="flex w-[clamp(335px,30vw,495px)] shrink-0 flex-col justify-center gap-[clamp(10px,1.55vh,20px)] self-center pt-[clamp(0.35rem,1.25vh,1.2rem)]">
      {/* Cabecera limpia solo con el nombre del equipo */}
      <div className="mb-0.5 flex w-full items-center">
        <h2 className="min-w-0 truncate text-[clamp(22px,1.85vw,31px)] leading-none font-light tracking-[-0.015em] text-[var(--km-text-heading)]">
          {metrics.productName}
        </h2>
      </div>

      {/* Resumen de CPU y GPU con indicador térmico cercano */}
      <div className="flex flex-col gap-[clamp(10px,1.5vh,19px)]">
        <MetricCard
          label="CPU"
          usage={metrics.cpuUsage}
          tempC={metrics.cpuTempC}
          staggerIndex={0}
        />
        <MetricCard
          label="GPU"
          usage={metrics.gpuUsage}
          tempC={metrics.gpuTempC}
          suspended={metrics.dgpuSuspended}
          staggerIndex={1}
        />
      </div>

      <SegmentedControl
        options={PROFILES}
        value={hwState.powerMode}
        onChange={(mode) => void handleSelectPowerMode(mode)}
        ariaLabel="Perfil de energía"
      />

      {/* Fila compacta de Presets rápidos personalizados (CPU + Ventiladores en 1 clic) */}
      <div ref={presetPopoverRef} className="relative flex items-center gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {presets.map((preset) => {
            const active = isPresetActive(preset, hwState);
            const busy = applyingPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={Boolean(applyingPresetId)}
                onClick={() => void handleApplyPreset(preset)}
                title={`Aplica tu combinación guardada «${preset.name}» (${formatPresetSummary(preset)}) en un solo clic.`}
                className={`matte-surface matte-surface-interactive matte-press min-w-0 flex-1 cursor-pointer truncate rounded-full px-3 py-[clamp(5px,0.65vh,7px)] text-[clamp(10.5px,0.78vw,12px)] disabled:cursor-not-allowed disabled:opacity-60 ${
                  active
                    ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                    : "bg-[var(--km-surface-elevated)] font-normal text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                }`}
              >
                {busy ? "Aplicando…" : preset.name}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setPresetPopoverOpen((prev) => !prev)}
          aria-expanded={presetPopoverOpen}
          aria-label="Gestionar ajustes rápidos"
          title="Guarda tu combinación actual de potencia y ventiladores para activarla cuando quieras en un clic."
          className={`matte-surface matte-surface-interactive matte-press-sm flex h-[clamp(26px,2.9vh,32px)] w-[clamp(26px,2.9vh,32px)] shrink-0 cursor-pointer items-center justify-center rounded-full ${
            presetPopoverOpen
              ? "bg-[var(--km-accent)] text-[var(--km-accent-fg)]"
              : "bg-[var(--km-surface-elevated)] text-[var(--km-text-muted)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
          }`}
        >
          <svg
            width="12.5"
            height="12.5"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M7 2.5V11.5M2.5 7H11.5"
              stroke="currentColor"
              strokeWidth="1.45"
              strokeLinecap="round"
            />
          </svg>
        </button>

        {presetPopoverOpen ? (
          <div
            role="dialog"
            aria-label="Ajustes rápidos guardados"
            style={{
              backgroundColor: "var(--km-overlay-card)",
              border: "1px solid var(--km-border-hover)",
              boxShadow: "var(--km-overlay-shadow)",
            }}
            className="animate-overlay-in absolute right-0 bottom-[calc(100%+10px)] z-30 flex w-full min-w-[300px] flex-col gap-3 rounded-[22px] p-4 backdrop-blur-md"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <span className="text-[12.5px] font-medium text-[var(--km-text-heading)]">
                  Tus combinaciones ({presets.length}/{MAX_USER_PRESETS})
                </span>
                <span className="text-[10.75px] text-[var(--km-text-muted)]">
                  Procesador + ventiladores en un clic
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onResetPresets();
                  onHardwareNotice(
                    "Combinaciones rápidas restauradas a los valores iniciales.",
                  );
                }}
                className="cursor-pointer text-[10.5px] text-[var(--km-text-faint)] transition-colors hover:text-[var(--km-text-primary)]"
              >
                Restaurar
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              {presets.map((preset) => (
                <div
                  key={preset.id}
                  className="flex items-center justify-between gap-2 rounded-[14px] bg-[var(--km-surface-subtle)] px-3 py-2"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPresetPopoverOpen(false);
                      void handleApplyPreset(preset);
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
                  >
                    <span className="truncate text-[12px] font-normal text-[var(--km-text-primary)]">
                      {preset.name}
                    </span>
                    <span className="font-mono-num truncate text-[10.25px] text-[var(--km-text-muted)]">
                      {formatPresetSummary(preset)}
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Sobrescribe esta combinación con tus ajustes actuales"
                      onClick={() => {
                        onOverwritePreset(preset.id, preset.name, hwState);
                        onHardwareNotice(
                          `«${preset.name}» actualizado a ${currentSummaryPreview}.`,
                        );
                      }}
                      className="matte-press-sm cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-2 py-0.5 text-[10px] text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-primary)]"
                    >
                      Actualizar
                    </button>
                    {presets.length > 1 ? (
                      <button
                        type="button"
                        aria-label={`Eliminar ${preset.name}`}
                        title="Eliminar combinación"
                        onClick={() => onDeletePreset(preset.id)}
                        className="matte-press-sm flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface-elevated)] text-[11px] text-[var(--km-text-muted)] transition-colors hover:text-[var(--km-text-primary)]"
                      >
                        ×
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            {canAddPreset ? (
              <form
                onSubmit={handleCreatePreset}
                style={{ borderTop: "1px solid var(--km-divider)" }}
                className="flex flex-col gap-2 pt-3"
              >
                <div className="flex items-baseline justify-between gap-2 text-[10.75px]">
                  <span className="text-[var(--km-text-strong)]">
                    Guardar estado actual
                  </span>
                  <span className="font-mono-num truncate text-[var(--km-text-faint)]">
                    {currentSummaryPreview}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    maxLength={28}
                    placeholder="Ej. Estudio silencioso"
                    className="matte-input min-w-0 flex-1 rounded-full px-3 py-1.5 text-[11.5px]"
                  />
                  <button
                    type="submit"
                    disabled={newPresetName.trim().length === 0}
                    className="matte-surface matte-press shrink-0 cursor-pointer rounded-full bg-[var(--km-accent)] px-3 py-1.5 text-[11px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Guardar
                  </button>
                </div>
              </form>
            ) : (
              <span
                style={{ borderTop: "1px solid var(--km-divider)" }}
                className="pt-2.5 text-[10.5px] text-[var(--km-text-faint)]"
              >
                Máximo de {MAX_USER_PRESETS} combinaciones · actualiza o borra
                una para crear otra.
              </span>
            )}
          </div>
        ) : null}
      </div>

      {/* Ventiladores: dos cápsulas paralelas rounded-full */}
      <div className="grid grid-cols-2 gap-[clamp(10px,1.1vw,15px)]">
        <PillCapsule
          interactive
          className="flex items-center justify-center gap-2.5 px-4 py-[clamp(9px,1.2vh,14px)]"
        >
          <FanBladeIcon rpm={fan1Rpm} className="h-[15px] w-[15px]" />
          <span
            title="Velocidad actual del ventilador del procesador en revoluciones por minuto"
            className="font-mono-num text-[clamp(11.5px,0.88vw,13.5px)] font-normal whitespace-nowrap text-[var(--km-text-strong)]"
          >
            {fan1Rpm} RPM
          </span>
        </PillCapsule>

        <PillCapsule
          interactive
          className="flex items-center justify-center gap-2.5 px-4 py-[clamp(9px,1.2vh,14px)]"
        >
          <FanBladeIcon rpm={fan2Rpm} className="h-[15px] w-[15px]" />
          <span
            title="Velocidad actual del ventilador de la gráfica en revoluciones por minuto"
            className="font-mono-num text-[clamp(11.5px,0.88vw,13.5px)] font-normal whitespace-nowrap text-[var(--km-text-strong)]"
          >
            {fan2Rpm} RPM
          </span>
        </PillCapsule>
      </div>

      {/* Switches reales con micro-ayudas didácticas: Batería 80% y Max Fan */}
      <div className="flex items-center gap-[clamp(10px,1.1vw,15px)]">
        <MatteSwitch
          label="Batería 80%"
          title="Detiene la carga al 80% para alargar la vida útil de la batería cuando usas el portátil enchufado."
          enabled={hwState.batteryLimiter}
          onToggle={() => void handleToggleBatteryLimiter()}
          className="flex-[1.2]"
        />
        <MatteSwitch
          label="Max Fan"
          title="Pone los ventiladores al máximo al instante para enfriar el equipo rápido durante tareas muy intensas."
          enabled={hwState.maxFan}
          onToggle={() => void handleToggleMaxFan()}
          className="flex-1"
        />
      </div>

      {/* Tira de 3 micro-tarjetas equilibradas: RAM, SSD y Batería */}
      <div className="grid grid-cols-3 gap-[clamp(9px,0.9vw,13px)]">
        <SurfaceCard
          interactive
          radius="inner"
          staggerIndex={2}
          className="flex min-w-0 flex-col gap-1.5 px-[clamp(11px,1vw,15px)] py-[clamp(10px,1.15vh,14px)]"
        >
          <span className="text-[clamp(10px,0.75vw,11.5px)] text-[var(--km-text-muted)]">
            Memoria
          </span>
          <div className="flex items-baseline justify-between gap-1">
            <span className="font-mono-num truncate text-[clamp(12px,0.9vw,14px)] font-medium text-[var(--km-text-primary)]">
              {metrics.ramUsedGb.toFixed(1)} GB
            </span>
            {metrics.ramTotalGb > 0 ? (
              <span className="font-mono-num shrink-0 text-[clamp(9px,0.68vw,10.25px)] text-[var(--km-text-faint)]">
                /{Math.round(metrics.ramTotalGb)}G
              </span>
            ) : null}
          </div>
          <MatteProgressBar
            value={
              metrics.ramTotalGb > 0
                ? (metrics.ramUsedGb / metrics.ramTotalGb) * 100
                : 0
            }
            size="sm"
          />
        </SurfaceCard>

        <SurfaceCard
          interactive
          radius="inner"
          staggerIndex={3}
          className="flex min-w-0 flex-col gap-1.5 px-[clamp(11px,1vw,15px)] py-[clamp(10px,1.15vh,14px)]"
        >
          <span className="text-[clamp(10px,0.75vw,11.5px)] text-[var(--km-text-muted)]">
            Disco
          </span>
          <div className="flex items-baseline justify-between gap-1">
            <span className="font-mono-num text-[clamp(12px,0.9vw,14px)] font-medium text-[var(--km-text-primary)]">
              {metrics.ssdUsagePercent}%
            </span>
            <span className="truncate text-[clamp(9px,0.68vw,10.5px)] text-[var(--km-text-faint)]">
              Ocupado
            </span>
          </div>
          <MatteProgressBar value={metrics.ssdUsagePercent} size="sm" />
        </SurfaceCard>

        <SurfaceCard
          interactive
          radius="inner"
          staggerIndex={4}
          className="flex min-w-0 flex-col gap-1.5 px-[clamp(11px,1vw,15px)] py-[clamp(10px,1.15vh,14px)]"
        >
          <span className="text-[clamp(10px,0.75vw,11.5px)] text-[var(--km-text-muted)]">
            Batería
          </span>
          <div className="flex items-baseline justify-between gap-1">
            <span className="font-mono-num shrink-0 text-[clamp(12px,0.9vw,14px)] font-medium text-[var(--km-text-primary)]">
              {metrics.batteryPercent}%
            </span>
            <span className="truncate text-[clamp(9px,0.68vw,10.5px)] text-[var(--km-text-faint)]">
              {formatBatterySubLabel(
                metrics.batteryStatus,
                metrics.batteryPowerW,
              )}
            </span>
          </div>
          <MatteProgressBar value={metrics.batteryPercent} size="sm" />
        </SurfaceCard>
      </div>
    </section>
  );
}
