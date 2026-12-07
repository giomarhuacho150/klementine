import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  FanModeId,
  HardwareState,
  MetricsHistory,
  SessionMetricsStats,
  SystemMetrics,
  SystemProfile,
  TelemetryIntervalMs,
} from "../../types/system";
import { getHumanTempLabel } from "../../utils/temperatures";
import { FanBladeIcon, formatInvokeError } from "../HardwarePanel";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";
import {
  SegmentedControl,
  type SegmentedOption,
} from "../ui/SegmentedControl";
import { MatteSwitch } from "../ui/MatteSwitch";
import { MatteSlider } from "../ui/MatteSlider";
import { ScrollableView } from "../ui/ScrollableView";
import { SparklineChart, formatLiveWindowLabel } from "../ui/SparklineChart";

interface FansViewProps {
  metrics: SystemMetrics;
  history: MetricsHistory;
  sessionStats: SessionMetricsStats;
  profile: SystemProfile | null;
  telemetryIntervalMs: TelemetryIntervalMs;
  onHardwareNotice: (message: string | null) => void;
}

const FAN_MODES: SegmentedOption<FanModeId>[] = [
  {
    id: "auto",
    label: "Auto",
    title:
      "El portátil ajusta solo la velocidad de los ventiladores según la temperatura de cada momento.",
  },
  {
    id: "breeze",
    label: "Brisa (50%)",
    title:
      "Mantiene un aire suave y constante al 50% para evitar subidas bruscas de ruido.",
  },
  {
    id: "turbo",
    label: "Turbo (100%)",
    title:
      "Pone los ventiladores al máximo al instante para enfriar el equipo rápido durante tareas muy intensas.",
  },
  {
    id: "manual",
    label: "Manual",
    title:
      "Te permite elegir con las barras inferiores la fuerza exacta de cada ventilador.",
  },
];

const MAX_RPM_CEILING = 6000;

function getAcousticProfile(rpm: number): {
  label: "Silencioso" | "Moderado" | "Alto";
  level: 1 | 2 | 3;
} {
  if (rpm <= 2200) return { label: "Silencioso", level: 1 };
  if (rpm <= 3600) return { label: "Moderado", level: 2 };
  return { label: "Alto", level: 3 };
}

function AcousticIndicator({ level }: { level: 1 | 2 | 3 }) {
  return (
    <span className="inline-flex items-end gap-[2.5px]" aria-hidden="true">
      {[1, 2, 3].map((bar) => (
        <span
          key={bar}
          style={{ height: `${bar * 3 + 3}px` }}
          className={`w-[2.5px] rounded-full transition-colors duration-300 ${
            bar <= level ? "bg-[var(--km-accent)]" : "bg-[var(--km-track)]"
          }`}
        />
      ))}
    </span>
  );
}

interface RadialTachometerProps {
  rpm: number;
  pct: number;
}

function RadialTachometer({ rpm, pct }: RadialTachometerProps) {
  const rawId = useId();
  const haloFilterId = `km-fan-halo-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const clampedPct = Math.max(0, Math.min(100, pct));
  const size = 112;
  const center = size / 2;
  const radius = 46;
  const circumference = 2 * Math.PI * radius;
  const arcFraction = 240 / 360;
  const arcLength = circumference * arcFraction;
  const visualPct = clampedPct > 0 ? Math.max(2, clampedPct) : 0;
  const dashOffset = arcLength * (1 - visualPct / 100);
  const showBreathingHalo = visualPct > 0 && rpm >= 2200;

  return (
    <div className="relative flex h-[clamp(82px,11vh,118px)] w-[clamp(82px,11vh,118px)] shrink-0 items-center justify-center">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="h-full w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <filter
            id={haloFilterId}
            x="-25%"
            y="-25%"
            width="150%"
            height="150%"
          >
            <feGaussianBlur stdDeviation="3.2" />
          </filter>
        </defs>

        {/* Pista base de 240° */}
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-track)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={`${arcLength.toFixed(2)} ${circumference.toFixed(2)}`}
          transform={`rotate(150 ${center} ${center})`}
          style={{ transition: "stroke 350ms ease" }}
        />

        {/* Halo respiratorio sutil cuando suben las RPM */}
        {showBreathingHalo ? (
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="var(--km-accent)"
            strokeWidth="7.5"
            strokeLinecap="round"
            strokeDasharray={`${arcLength.toFixed(2)} ${circumference.toFixed(2)}`}
            strokeDashoffset={dashOffset.toFixed(2)}
            transform={`rotate(150 ${center} ${center})`}
            filter={`url(#${haloFilterId})`}
            className="km-arc-breathe"
            style={{
              transition:
                "stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1), stroke 350ms ease",
            }}
          />
        ) : null}

        {/* Arco activo animado suavemente con CSS */}
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-accent)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={`${arcLength.toFixed(2)} ${circumference.toFixed(2)}`}
          strokeDashoffset={dashOffset.toFixed(2)}
          transform={`rotate(150 ${center} ${center})`}
          style={{
            transition:
              "stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1), stroke 350ms ease",
            opacity: visualPct > 0 ? 1 : 0,
          }}
        />
      </svg>

      {/* Cifra principal centrada dentro del arco radial */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="font-mono-num text-[clamp(1.1rem,1.55vw,1.6rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
          {rpm}
        </span>
        <span className="font-mono-num mt-0.5 text-[clamp(8.5px,0.68vw,10.5px)] tracking-wider text-[var(--km-text-muted)]">
          RPM
        </span>
      </div>
    </div>
  );
}

interface TurbineCardProps {
  title: string;
  rpm: number;
  barPct: number;
  targetLabel: string;
  tempLabel: string;
  tempHumanBadge?: string;
  isHot?: boolean;
  tempCaption: string;
  series: number[];
  sessionMin: number | null;
  sessionMax: number | null;
  telemetryIntervalMs: TelemetryIntervalMs;
  staggerIndex?: number;
}

function TurbineCard({
  title,
  rpm,
  barPct,
  targetLabel,
  tempLabel,
  tempHumanBadge,
  isHot = false,
  tempCaption,
  series,
  sessionMin,
  sessionMax,
  telemetryIntervalMs,
  staggerIndex,
}: TurbineCardProps) {
  const acoustic = getAcousticProfile(rpm);
  const minVal = sessionMin ?? rpm;
  const maxVal = sessionMax ?? rpm;
  const chartMax = Math.max(
    MAX_RPM_CEILING,
    Math.ceil(Math.max(maxVal, rpm) / 1000) * 1000,
  );
  const roundedUsePct = Math.round(barPct);

  return (
    <SurfaceCard
      interactive
      staggerIndex={staggerIndex}
      className="flex min-h-0 flex-col gap-[clamp(0.65rem,1.3vh,1.3rem)] overflow-hidden p-[clamp(1rem,1.75vw,1.85rem)]"
    >
      {/* Cabecera */}
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <FanBladeIcon
            rpm={rpm}
            className="h-[clamp(16px,1.35vw,20px)] w-[clamp(16px,1.35vw,20px)]"
          />
          <span className="text-[clamp(13px,1.02vw,15.5px)] font-normal text-[var(--km-text-strong)]">
            {title}
          </span>
        </div>
        <PillCapsule
          elevated
          className="font-mono-num px-3 py-0.5 text-[clamp(10px,0.78vw,11.75px)] text-[var(--km-text-secondary)]"
        >
          {targetLabel}
        </PillCapsule>
      </div>

      {/* Tacómetro de arco radial + resumen térmico y uso actual */}
      <div className="flex shrink-0 items-center gap-[clamp(0.9rem,1.6vw,1.75rem)]">
        <RadialTachometer rpm={rpm} pct={barPct} />

        <div className="grid min-w-0 flex-1 grid-cols-2 gap-[clamp(0.55rem,0.9vw,0.95rem)]">
          <div className="flex min-w-0 flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300">
            <span className="truncate text-[clamp(9.75px,0.72vw,11px)] text-[var(--km-text-muted)]">
              {tempCaption}
            </span>
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="font-mono-num shrink-0 text-[clamp(13px,1vw,15.5px)] font-normal text-[var(--km-text-primary)]">
                {tempLabel}
              </span>
              {tempHumanBadge ? (
                <span
                  style={
                    isHot ? { color: "var(--km-thermal-warm)" } : undefined
                  }
                  className="truncate text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-muted)]"
                >
                  · {tempHumanBadge}
                </span>
              ) : null}
            </div>
          </div>

          <div
            title="Porcentaje de giro actual respecto al máximo aproximado del ventilador"
            className="flex min-w-0 flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300"
          >
            <span className="truncate text-[clamp(9.75px,0.72vw,11px)] text-[var(--km-text-muted)]">
              Esfuerzo
            </span>
            <span className="truncate text-[clamp(12px,0.94vw,14.5px)] font-normal text-[var(--km-text-primary)]">
              Uso actual:{" "}
              <span className="font-mono-num">{roundedUsePct}%</span>
            </span>
          </div>
        </div>
      </div>

      {/* Gráfica interactiva en vivo (SVG) contenida sin posibilidad de desbordar */}
      <div className="flex min-h-[116px] flex-1 flex-col gap-1 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300">
        <div className="flex shrink-0 items-center justify-end text-[clamp(9.75px,0.72vw,11px)]">
          <span className="font-mono-num text-[var(--km-text-faint)]">
            {formatLiveWindowLabel(series.length, telemetryIntervalMs)}
          </span>
        </div>
        <div className="min-h-[72px] min-w-0 w-full flex-1 overflow-hidden">
          <SparklineChart
            data={series}
            min={0}
            max={chartMax}
            unit=" RPM"
            sessionPeak={sessionMax}
            sampleIntervalMs={telemetryIntervalMs}
            ariaLabel={`Evolución de velocidad ${title}`}
          />
        </div>
      </div>

      {/* Pie limpio: Mín / Máx sesión y nivel acústico estimado */}
      <div
        style={{ borderTop: "1px solid var(--km-divider)" }}
        className="flex shrink-0 items-center justify-between gap-4 pt-2.5 text-[clamp(10.75px,0.82vw,12.75px)]"
      >
        <div className="flex flex-col gap-0.5">
          <span className="text-[clamp(9.75px,0.72vw,11px)] text-[var(--km-text-muted)]">
            Mín / Máx sesión
          </span>
          <span className="font-mono-num text-[var(--km-text-primary)]">
            {minVal} / {maxVal} RPM
          </span>
        </div>

        <div className="flex flex-col items-end gap-0.5">
          <span className="text-[clamp(9.75px,0.72vw,11px)] text-[var(--km-text-muted)]">
            Nivel acústico
          </span>
          <span className="flex items-center gap-2 text-[var(--km-text-primary)]">
            <AcousticIndicator level={acoustic.level} />
            <span>{acoustic.label}</span>
          </span>
        </div>
      </div>
    </SurfaceCard>
  );
}

export function FansView({
  metrics,
  history,
  sessionStats,
  profile,
  telemetryIntervalMs,
  onHardwareNotice,
}: FansViewProps) {
  const canControlFans =
    profile?.capabilities.fanControl ?? metrics.hardware.nitroSenseAvailable;

  const [mode, setMode] = useState<FanModeId>(metrics.hardware.fanMode);
  const [cpuPct, setCpuPct] = useState<number>(
    metrics.hardware.fanSpeedPct[0] || 55,
  );
  const [gpuPct, setGpuPct] = useState<number>(
    metrics.hardware.fanSpeedPct[1] || 55,
  );
  const [linked, setLinked] = useState<boolean>(
    metrics.hardware.fanSpeedPct[0] === metrics.hardware.fanSpeedPct[1],
  );

  const pendingOps = useRef(0);
  const isManualOverride = useRef(false);

  useEffect(() => {
    if (pendingOps.current > 0) return;

    const [hwCpu, hwGpu] = metrics.hardware.fanSpeedPct;
    if (!isManualOverride.current) {
      setMode(metrics.hardware.fanMode);
      if (hwCpu > 0 || hwGpu > 0) {
        setCpuPct(hwCpu);
        setGpuPct(hwGpu);
      }
    }
  }, [metrics.hardware]);

  const applyFanSpeeds = async (
    nextCpu: number,
    nextGpu: number,
    fallbackMode: FanModeId,
  ) => {
    pendingOps.current += 1;
    try {
      const updated = await invoke<HardwareState>("set_fan_speeds", {
        cpuPct: Math.max(0, Math.min(100, Math.round(nextCpu))),
        gpuPct: Math.max(0, Math.min(100, Math.round(nextGpu))),
      });
      if (!isManualOverride.current) {
        setMode(updated.fanMode);
      }
      onHardwareNotice(null);
    } catch (err) {
      isManualOverride.current = false;
      setMode(fallbackMode);
      setCpuPct(metrics.hardware.fanSpeedPct[0]);
      setGpuPct(metrics.hardware.fanSpeedPct[1]);
      onHardwareNotice(formatInvokeError(err));
    } finally {
      pendingOps.current = Math.max(0, pendingOps.current - 1);
    }
  };

  const handleModeChange = (nextMode: FanModeId) => {
    if (!canControlFans) return;
    const prevMode = mode;
    setMode(nextMode);

    if (nextMode === "auto") {
      isManualOverride.current = false;
      setCpuPct(0);
      setGpuPct(0);
      void applyFanSpeeds(0, 0, prevMode);
    } else if (nextMode === "breeze") {
      isManualOverride.current = false;
      setCpuPct(50);
      setGpuPct(50);
      void applyFanSpeeds(50, 50, prevMode);
    } else if (nextMode === "turbo") {
      isManualOverride.current = false;
      setCpuPct(100);
      setGpuPct(100);
      void applyFanSpeeds(100, 100, prevMode);
    } else {
      isManualOverride.current = true;
      const baseCpu = cpuPct > 0 && cpuPct < 100 ? cpuPct : 60;
      const baseGpu = linked
        ? baseCpu
        : gpuPct > 0 && gpuPct < 100
          ? gpuPct
          : 60;
      setCpuPct(baseCpu);
      setGpuPct(baseGpu);
      void applyFanSpeeds(baseCpu, baseGpu, prevMode);
    }
  };

  const handleCpuSliderChange = (val: number) => {
    setCpuPct(val);
    if (linked) {
      setGpuPct(val);
    }
  };

  const handleGpuSliderChange = (val: number) => {
    setGpuPct(val);
    if (linked) {
      setCpuPct(val);
    }
  };

  const handleCpuCommit = (val: number) => {
    if (mode !== "manual" || !canControlFans) return;
    const nextGpu = linked ? val : gpuPct;
    void applyFanSpeeds(val, nextGpu, mode);
  };

  const handleGpuCommit = (val: number) => {
    if (mode !== "manual" || !canControlFans) return;
    const nextCpu = linked ? val : cpuPct;
    void applyFanSpeeds(nextCpu, val, mode);
  };

  const handleToggleLinked = () => {
    const next = !linked;
    setLinked(next);
    if (next && mode === "manual" && canControlFans && gpuPct !== cpuPct) {
      setGpuPct(cpuPct);
      void applyFanSpeeds(cpuPct, cpuPct, mode);
    }
  };

  const cpuRpm = metrics.fansRpm[0] ?? 0;
  const gpuRpm = metrics.fansRpm[1] ?? 0;

  const cpuBarPct = Math.min(100, (cpuRpm / MAX_RPM_CEILING) * 100);
  const gpuBarPct = Math.min(100, (gpuRpm / MAX_RPM_CEILING) * 100);

  const targetCpuLabel =
    mode === "auto" ? "Auto" : `${Math.round(cpuPct)}% objetivo`;
  const targetGpuLabel =
    mode === "auto" ? "Auto" : `${Math.round(gpuPct)}% objetivo`;

  const cpuHumanTemp = getHumanTempLabel(metrics.cpuTempC);
  const gpuHumanTemp =
    !metrics.dgpuSuspended && metrics.gpuTempC > 0
      ? getHumanTempLabel(metrics.gpuTempC)
      : undefined;

  return (
    <ScrollableView className="flex flex-col gap-[clamp(0.85rem,1.6vh,1.65rem)]">
      {/* Cabecera y selector de modo */}
      <div className="flex shrink-0 items-center justify-between gap-6">
        <h1 className="text-[clamp(1.9rem,2.6vw,2.9rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
          Ventiladores
        </h1>

        <SegmentedControl
          options={FAN_MODES}
          value={mode}
          disabled={!canControlFans}
          onChange={handleModeChange}
          ariaLabel="Modo de ventilación"
          className="w-[clamp(380px,35vw,540px)] shrink-0"
        />
      </div>

      {/* Dos tarjetas de ventiladores principales con tacómetro radial y gráfica contenida */}
      <div className="grid flex-1 grid-cols-2 gap-[clamp(1.05rem,2vw,2.05rem)]">
        <TurbineCard
          title="Ventilador CPU"
          rpm={cpuRpm}
          barPct={cpuBarPct}
          targetLabel={targetCpuLabel}
          tempCaption="Temperatura CPU"
          tempLabel={`${Math.round(metrics.cpuTempC)}°C`}
          tempHumanBadge={cpuHumanTemp}
          isHot={cpuHumanTemp === "Caliente"}
          series={history.fanCpuRpm}
          sessionMin={sessionStats.fanCpuMin}
          sessionMax={sessionStats.fanCpuMax}
          telemetryIntervalMs={telemetryIntervalMs}
          staggerIndex={0}
        />

        <TurbineCard
          title="Ventilador GPU"
          rpm={gpuRpm}
          barPct={gpuBarPct}
          targetLabel={targetGpuLabel}
          tempCaption="Temperatura GPU"
          tempLabel={
            metrics.dgpuSuspended
              ? "En reposo"
              : `${Math.round(metrics.gpuTempC)}°C`
          }
          tempHumanBadge={gpuHumanTemp}
          isHot={gpuHumanTemp === "Caliente"}
          series={history.fanGpuRpm}
          sessionMin={sessionStats.fanGpuMin}
          sessionMax={sessionStats.fanGpuMax}
          telemetryIntervalMs={telemetryIntervalMs}
          staggerIndex={1}
        />
      </div>

      {/* Bloque inferior de control deslizante Manual */}
      <SurfaceCard
        interactive
        staggerIndex={2}
        className="flex shrink-0 flex-col gap-[clamp(0.85rem,1.45vh,1.45rem)] px-[clamp(1.2rem,2vw,2rem)] py-[clamp(0.95rem,1.55vh,1.5rem)]"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <span className="text-[clamp(13px,1vw,15.5px)] font-normal text-[var(--km-text-primary)]">
              Control manual de velocidad
            </span>
            <span className="text-[clamp(11px,0.82vw,12.5px)] font-normal text-[var(--km-text-muted)]">
              {!canControlFans
                ? "En este equipo los ventiladores se gestionan solos (solo lectura)."
                : mode === "manual"
                  ? "Mueve las barras y suelta para fijar la fuerza de cada ventilador."
                  : mode === "auto"
                    ? "Modo automático activo. Pulsa Manual arriba si quieres elegir la velocidad."
                    : "Preajuste rápido activo. Pulsa Manual arriba si quieres ajustar a tu gusto."}
            </span>
          </div>

          <MatteSwitch
            label="Enlazar ambos"
            title="Mueve los dos ventiladores a la misma velocidad al arrastrar cualquiera de las barras."
            enabled={linked}
            disabled={!canControlFans || mode !== "manual"}
            onToggle={handleToggleLinked}
            className="shrink-0"
          />
        </div>

        <div className="grid grid-cols-2 gap-[clamp(1.5rem,3.2vw,3.5rem)]">
          <MatteSlider
            label="Potencia ventilador CPU"
            value={mode === "auto" ? 0 : cpuPct}
            valueLabel={mode === "auto" ? "Auto" : undefined}
            disabled={!canControlFans || mode !== "manual"}
            onChange={handleCpuSliderChange}
            onCommit={handleCpuCommit}
          />
          <MatteSlider
            label="Potencia ventilador GPU"
            value={mode === "auto" ? 0 : gpuPct}
            valueLabel={mode === "auto" ? "Auto" : undefined}
            disabled={!canControlFans || mode !== "manual"}
            onChange={handleGpuSliderChange}
            onCommit={handleGpuCommit}
          />
        </div>
      </SurfaceCard>
    </ScrollableView>
  );
}
