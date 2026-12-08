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
import { SurfaceCard } from "../ui/SurfaceCard";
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
    label: "Brisa 50%",
    title:
      "Mantiene un aire suave y constante al 50% para evitar subidas bruscas de ruido.",
  },
  {
    id: "turbo",
    label: "Turbo 100%",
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
    <span className="inline-flex items-end gap-[3px]" aria-hidden="true">
      {[1, 2, 3].map((bar) => (
        <span
          key={bar}
          style={{ height: `${bar * 3.5 + 3.5}px` }}
          className={`w-[3px] rounded-full transition-colors duration-300 ${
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
    <div className="relative flex h-[clamp(104px,12.5vh,142px)] w-[clamp(104px,12.5vh,142px)] shrink-0 items-center justify-center">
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

        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-track)"
          strokeWidth="4.75"
          strokeLinecap="round"
          strokeDasharray={`${arcLength.toFixed(2)} ${circumference.toFixed(2)}`}
          transform={`rotate(150 ${center} ${center})`}
          style={{ transition: "stroke 350ms ease" }}
        />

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

        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-accent)"
          strokeWidth="4.75"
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

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="font-mono-num text-[clamp(1.2rem,1.65vw,1.7rem)] leading-none font-normal tracking-[-0.02em] text-[var(--km-text-heading)]">
          {rpm}
        </span>
        <span className="font-mono-num mt-1 text-[11px] tracking-wider text-[var(--km-text-muted)]">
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
      className="flex min-h-[clamp(350px,42vh,460px)] flex-col gap-4 overflow-hidden p-[clamp(1.2rem,1.8vw,1.95rem)]"
    >
      {/* Cabecera de monitoreo */}
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <FanBladeIcon
            rpm={rpm}
            className="h-[18px] w-[18px]"
          />
          <span className="text-[clamp(14.5px,1.08vw,16.5px)] font-medium text-[var(--km-text-heading)]">
            {title}
          </span>
        </div>
        <span className="font-mono-num text-[13px] text-[var(--km-text-muted)]">
          {roundedUsePct}% esfuerzo
        </span>
      </div>

      {/* Tacómetro radial + temperatura y acústica */}
      <div className="flex shrink-0 items-center gap-4">
        <RadialTachometer rpm={rpm} pct={barPct} />

        <div className="grid min-w-0 flex-1 grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3 transition-colors duration-300">
            <span className="truncate text-[13px] text-[var(--km-text-muted)]">
              {tempCaption}
            </span>
            <div className="flex min-w-0 items-baseline gap-1.5">
              <span className="font-mono-num shrink-0 text-[clamp(15px,1.12vw,17px)] font-medium text-[var(--km-text-primary)]">
                {tempLabel}
              </span>
              {tempHumanBadge ? (
                <span
                  style={
                    isHot ? { color: "var(--km-thermal-warm)" } : undefined
                  }
                  className="truncate text-[13px] text-[var(--km-text-secondary)]"
                >
                  · {tempHumanBadge}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3 transition-colors duration-300">
            <span className="truncate text-[13px] text-[var(--km-text-muted)]">
              Nivel acústico
            </span>
            <span className="flex items-center gap-2 text-[clamp(14px,1.02vw,15.5px)] font-medium text-[var(--km-text-primary)]">
              <AcousticIndicator level={acoustic.level} />
              <span>{acoustic.label}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Gráfica interactiva en vivo */}
      <div className="flex min-h-[clamp(140px,18vh,225px)] flex-1 flex-col gap-1.5 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3 transition-colors duration-300">
        <div className="flex shrink-0 items-center justify-between text-[13px]">
          <span className="text-[var(--km-text-muted)]">
            Mín / Máx:{" "}
            <span className="font-mono-num font-medium text-[var(--km-text-primary)]">
              {minVal} / {maxVal} RPM
            </span>
          </span>
          <span className="font-mono-num text-[var(--km-text-secondary)]">
            {formatLiveWindowLabel(series.length, telemetryIntervalMs)}
          </span>
        </div>
        <div className="min-h-[clamp(96px,13vh,172px)] w-full min-w-0 flex-1 overflow-hidden">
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

  const cpuHumanTemp = getHumanTempLabel(metrics.cpuTempC);
  const gpuHumanTemp =
    !metrics.dgpuSuspended && metrics.gpuTempC > 0
      ? getHumanTempLabel(metrics.gpuTempC)
      : undefined;

  return (
    <ScrollableView className="flex flex-col gap-[clamp(1.1rem,1.9vh,1.75rem)]">
      {/* Cabecera limpia sin píldora redundante de RPM */}
      <div className="flex shrink-0 items-center justify-between gap-4">
        <h1 className="text-[clamp(1.95rem,2.6vw,2.9rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
          Ventiladores
        </h1>
      </div>

      {/* TARJETA PROTAGONISTA DE CONTROL: selector de modo + ajuste manual unificados */}
      <SurfaceCard
        interactive
        variant="control"
        staggerIndex={0}
        className="flex shrink-0 flex-col gap-4 px-[clamp(1.25rem,2vw,2rem)] py-[clamp(1.15rem,1.8vh,1.65rem)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <span className="text-[clamp(15px,1.12vw,17px)] font-medium text-[var(--km-text-heading)]">
                Control de ventilación
              </span>
              {!canControlFans ? (
                <span className="rounded-full bg-[var(--km-surface-subtle)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--km-text-strong)]">
                  Solo lectura
                </span>
              ) : null}
            </div>
            <span className="text-[clamp(13px,0.92vw,14.25px)] font-normal text-[var(--km-text-secondary)]">
              {!canControlFans
                ? "Ventiladores gestionados por firmware en este equipo."
                : mode === "manual"
                  ? "Desliza las barras y suelta para fijar la fuerza de cada turbina."
                  : mode === "auto"
                    ? "Curva automática según temperatura. Elige un perfil o pasa a Manual."
                    : "Perfil fijo activo. Cambia a Manual si prefieres ajustar cada turbina."}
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

        <SegmentedControl
          options={FAN_MODES}
          value={mode}
          disabled={!canControlFans}
          onChange={handleModeChange}
          ariaLabel="Modo de ventilación"
          className="w-full"
        />

        <div
          style={{ borderTop: "1px solid var(--km-divider)" }}
          className="grid grid-cols-1 gap-5 pt-4 md:grid-cols-2 md:gap-[clamp(1.5rem,3vw,3rem)]"
        >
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

      {/* Tarjetas secundarias de monitoreo: RPM, temperatura y gráficas en vivo */}
      <div className="grid grid-cols-1 gap-[clamp(1.05rem,2vw,1.9rem)] lg:grid-cols-2">
        <TurbineCard
          title="Ventilador CPU"
          rpm={cpuRpm}
          barPct={cpuBarPct}
          tempCaption="Temperatura CPU"
          tempLabel={`${Math.round(metrics.cpuTempC)}°C`}
          tempHumanBadge={cpuHumanTemp}
          isHot={cpuHumanTemp === "Caliente"}
          series={history.fanCpuRpm}
          sessionMin={sessionStats.fanCpuMin}
          sessionMax={sessionStats.fanCpuMax}
          telemetryIntervalMs={telemetryIntervalMs}
          staggerIndex={1}
        />

        <TurbineCard
          title="Ventilador GPU"
          rpm={gpuRpm}
          barPct={gpuBarPct}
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
          staggerIndex={2}
        />
      </div>
    </ScrollableView>
  );
}
