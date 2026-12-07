import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  CoreTelemetry,
  CpuLimitMode,
  HardwareState,
  MetricsHistory,
  SessionMetricsStats,
  SystemMetrics,
  SystemProfile,
  TelemetryIntervalMs,
} from "../../types/system";
import { getHumanTempLabel } from "../../utils/temperatures";
import { formatInvokeError } from "../HardwarePanel";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";
import { MatteProgressBar } from "../ui/MatteProgressBar";
import {
  SegmentedControl,
  type SegmentedOption,
} from "../ui/SegmentedControl";
import { MatteSlider } from "../ui/MatteSlider";
import { ScrollableView } from "../ui/ScrollableView";
import { SparklineChart, formatLiveWindowLabel } from "../ui/SparklineChart";

interface CpuViewProps {
  metrics: SystemMetrics;
  history: MetricsHistory;
  sessionStats: SessionMetricsStats;
  profile: SystemProfile | null;
  telemetryIntervalMs: TelemetryIntervalMs;
  onHardwareNotice: (message: string | null) => void;
}

const CPU_PROFILES: SegmentedOption<CpuLimitMode>[] = [
  {
    id: "eco",
    label: "Eco",
    title:
      "Reduce la potencia al 50% sin Turbo para trabajar en silencio, mantener el equipo fresco y ahorrar batería.",
  },
  {
    id: "gaming",
    label: "Gaming 90%",
    title:
      "Aprovecha el 90% del procesador para jugar o trabajar fluido con varios grados menos de calor y menos ruido.",
  },
  {
    id: "turbo",
    label: "Turbo 100%",
    title:
      "Libera el 100% de potencia del procesador para tareas pesadas puntuales como exportar vídeo o compilar.",
  },
  {
    id: "custom",
    label: "Manual",
    title:
      "Te permite elegir a mano el límite exacto de potencia del procesador entre 50% y 100%.",
  },
];

const CPU_PROFILE_NOTES: Record<CpuLimitMode, string> = {
  eco: "Máximo silencio y ahorro de batería para tareas ligeras (tope al 50%).",
  gaming: "Fluidez ideal con temperaturas frescas para uso diario y juegos (90%).",
  turbo: "Toda la potencia disponible para cargas muy pesadas (100%).",
  custom: "Elige a tu medida cuánta potencia máxima puede usar el procesador.",
};

function clampPct50To100(val: number): number {
  if (!Number.isFinite(val)) return 90;
  return Math.max(50, Math.min(100, Math.round(val)));
}

function formatPriorityLabel(
  epp: string,
  turboEnabled: boolean,
  maxPerfPct: number,
): "Ahorro" | "Equilibrada" | "Máxima" {
  const normalized = epp.trim().toLowerCase();
  if (
    normalized === "power" ||
    normalized === "balance_power" ||
    !turboEnabled
  ) {
    return "Ahorro";
  }
  if (normalized === "performance" || maxPerfPct >= 95) {
    return "Máxima";
  }
  return "Equilibrada";
}

function formatProcessMemory(memMb: number): string {
  if (!Number.isFinite(memMb) || memMb <= 0) return "0 MB";
  if (memMb >= 1024) {
    return `${(memMb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(memMb)} MB`;
}

function formatUptime(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs) || secs < 0) return "—";
  const totalMins = Math.floor(secs / 60);
  if (totalMins < 1) return "< 1m";
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h ${mins}m` : `${days}d ${mins}m`;
  }
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins}m`;
}

function CoreCell({ core }: { core: CoreTelemetry }) {
  const pct = Math.max(0, Math.min(100, Math.round(core.usage)));
  const labelIdx = String(core.index).padStart(2, "0");
  const tintPct = Math.round((pct / 100) * 24);
  const borderMix = Math.round(8 + (pct / 100) * 26);
  const kindLabel =
    core.coreType === "P"
      ? " (Núcleo potente)"
      : core.coreType === "E"
        ? " (Núcleo de ahorro)"
        : "";

  return (
    <div
      title={`Hilo ${labelIdx}${kindLabel} · Uso ${pct}% · ${core.freqGhz > 0 ? `${core.freqGhz.toFixed(2)} GHz` : "—"}`}
      style={{
        backgroundColor:
          tintPct > 0
            ? `color-mix(in srgb, var(--km-accent) ${tintPct}%, var(--km-surface-subtle))`
            : "var(--km-surface-subtle)",
        borderColor:
          pct >= 15
            ? `color-mix(in srgb, var(--km-accent) ${borderMix}%, var(--km-border))`
            : "var(--km-border)",
      }}
      className="relative flex h-full min-h-[58px] flex-col justify-between gap-1 overflow-hidden rounded-[14px] border px-2.5 py-2 transition-[background-color,border-color] duration-300"
    >
      <div className="flex items-baseline justify-between gap-1 leading-none">
        <span className="font-mono-num text-[clamp(9px,0.7vw,10.5px)] text-[var(--km-text-faint)]">
          {labelIdx}
        </span>
        <span className="font-mono-num text-[clamp(10.5px,0.82vw,12.5px)] font-medium text-[var(--km-text-primary)]">
          {pct}%
        </span>
      </div>

      <div className="flex items-center justify-between gap-1 leading-none">
        <span className="font-mono-num truncate text-[clamp(9px,0.68vw,10.5px)] text-[var(--km-text-muted)]">
          {core.freqGhz > 0 ? `${core.freqGhz.toFixed(1)}G` : "—"}
        </span>
      </div>

      {/* Micro-barra proporcional en el borde inferior de la celda */}
      <div className="h-[2.5px] w-full shrink-0 overflow-hidden rounded-full bg-[var(--km-track)]">
        <div
          className="h-full w-full rounded-full bg-[var(--km-accent)] transition-transform duration-300 ease-out"
          style={{
            transform: `translateX(${(pct > 0 ? Math.max(4, pct) : 0) - 100}%)`,
          }}
        />
      </div>
    </div>
  );
}

function getMatrixGridCols(count: number): string {
  if (count <= 4) return "grid-cols-4";
  if (count <= 8) return "grid-cols-4";
  if (count <= 10) return "grid-cols-5";
  if (count <= 12) return "grid-cols-6";
  if (count <= 16) return "grid-cols-4 xl:grid-cols-8";
  if (count <= 20) return "grid-cols-5";
  return "grid-cols-6";
}

type CpuChartMetric = "temp" | "usage";

export function CpuView({
  metrics,
  history,
  sessionStats,
  profile,
  telemetryIntervalMs,
  onHardwareNotice,
}: CpuViewProps) {
  const cpu = metrics.cpuDetail;
  const canSetCpu = profile?.capabilities.cpuEpp ?? true;

  const [mode, setMode] = useState<CpuLimitMode>(metrics.hardware.cpuLimitMode);
  const [sliderPct, setSliderPct] = useState<number>(
    clampPct50To100(metrics.hardware.cpuMaxPerfPct),
  );
  const [chartMetric, setChartMetric] = useState<CpuChartMetric>("temp");

  const pendingOps = useRef(0);
  const isManualOverride = useRef(metrics.hardware.cpuLimitMode === "custom");

  useEffect(() => {
    if (pendingOps.current > 0) return;

    const hwMode = metrics.hardware.cpuLimitMode;
    const hwPct = clampPct50To100(metrics.hardware.cpuMaxPerfPct);

    if (!isManualOverride.current) {
      setMode(hwMode);
      setSliderPct(hwPct);
    } else if (hwMode === "eco") {
      isManualOverride.current = false;
      setMode("eco");
      setSliderPct(50);
    } else {
      setSliderPct(hwPct);
    }
  }, [metrics.hardware.cpuLimitMode, metrics.hardware.cpuMaxPerfPct]);

  const applyCpuProfile = async (
    nextMode: CpuLimitMode,
    customPct?: number,
    fallbackMode?: CpuLimitMode,
    fallbackPct?: number,
  ) => {
    pendingOps.current += 1;
    try {
      const payload =
        nextMode === "custom"
          ? { mode: "custom", customPct: clampPct50To100(customPct ?? 85) }
          : { mode: nextMode };
      const updated = await invoke<HardwareState>("set_cpu_limit", payload);

      if (nextMode !== "custom") {
        setMode(updated.cpuLimitMode);
      }
      setSliderPct(clampPct50To100(updated.cpuMaxPerfPct));
      onHardwareNotice(null);
    } catch (err) {
      if (fallbackMode) {
        isManualOverride.current = fallbackMode === "custom";
        setMode(fallbackMode);
      }
      if (fallbackPct !== undefined) {
        setSliderPct(fallbackPct);
      }
      onHardwareNotice(formatInvokeError(err));
    } finally {
      pendingOps.current = Math.max(0, pendingOps.current - 1);
    }
  };

  const handleModeChange = (nextMode: CpuLimitMode) => {
    if (!canSetCpu) return;
    const prevMode = mode;
    const prevPct = sliderPct;

    setMode(nextMode);

    if (nextMode === "eco") {
      isManualOverride.current = false;
      setSliderPct(50);
      void applyCpuProfile("eco", undefined, prevMode, prevPct);
    } else if (nextMode === "gaming") {
      isManualOverride.current = false;
      setSliderPct(90);
      void applyCpuProfile("gaming", undefined, prevMode, prevPct);
    } else if (nextMode === "turbo") {
      isManualOverride.current = false;
      setSliderPct(100);
      void applyCpuProfile("turbo", undefined, prevMode, prevPct);
    } else {
      isManualOverride.current = true;
      const initialManual =
        prevPct > 50 && prevPct < 100 && prevPct !== 90 ? prevPct : 85;
      setSliderPct(initialManual);
      void applyCpuProfile("custom", initialManual, prevMode, prevPct);
    }
  };

  const handleSliderChange = (val: number) => {
    setSliderPct(clampPct50To100(val));
  };

  const handleSliderCommit = (val: number) => {
    if (mode !== "custom" || !canSetCpu) return;
    const targetPct = clampPct50To100(val);
    setSliderPct(targetPct);
    void applyCpuProfile(
      "custom",
      targetPct,
      mode,
      metrics.hardware.cpuMaxPerfPct,
    );
  };

  const modelName =
    cpu.modelName || profile?.cpuModel || "Procesador detectado";
  const physCores = cpu.physicalCores || profile?.cpuPhysicalCores || 1;
  const logThreads = cpu.logicalThreads || profile?.cpuLogicalThreads || 1;
  const globalUsage = Math.round(cpu.globalUsage);
  const tempC = Math.round(cpu.tempC);
  const humanTemp = getHumanTempLabel(tempC);
  const peakFreqGhz =
    metrics.cpuFreqGhz > 0 ? metrics.cpuFreqGhz : cpu.currentFreqGhz;

  const displaySliderPct =
    mode === "eco"
      ? 50
      : mode === "gaming"
        ? 90
        : mode === "turbo"
          ? 100
          : sliderPct;

  const liveTopePct =
    pendingOps.current > 0 ? displaySliderPct : cpu.maxPerfPct;
  const priorityLabel = formatPriorityLabel(
    cpu.epp,
    cpu.turboEnabled,
    liveTopePct,
  );

  const peakSessionTemp = Math.round(Math.max(sessionStats.cpuTempPeak, tempC));
  const peakSessionFreq = Math.max(sessionStats.cpuFreqPeak, peakFreqGhz);
  const avgSessionUsage = Math.round(
    sessionStats.cpuUsageAvg > 0 ? sessionStats.cpuUsageAvg : globalUsage,
  );

  const pCores = cpu.cores.filter((c) => c.coreType === "P");
  const eCores = cpu.cores.filter((c) => c.coreType === "E");
  const showHybridGroups =
    cpu.isHybrid && pCores.length > 0 && eCores.length > 0;

  const topProcesses = cpu.topProcesses ?? [];
  const topProcessPeak = Math.max(
    10,
    ...topProcesses.map((p) => (Number.isFinite(p.cpuPct) ? p.cpuPct : 0)),
  );

  const activeSeries =
    chartMetric === "temp" ? history.cpuTempC : history.cpuUsage;

  const powerWatts = cpu.packagePowerW;
  const thermalRefWatts =
    powerWatts !== null && powerWatts > 65
      ? 95
      : powerWatts !== null && powerWatts > 45
        ? 65
        : 45;
  const thermalMarginC = Math.max(0, Math.min(100, 100 - tempC));
  const uptimeLabel = formatUptime(metrics.uptimeSecs);

  const pRows = Math.max(1, Math.ceil(pCores.length / 6));
  const eRows = Math.max(1, Math.ceil(eCores.length / 4));

  return (
    <ScrollableView className="grid grid-cols-12 items-stretch gap-[clamp(1.05rem,2vw,2.15rem)]">
      {/* Columna izquierda: resumen global + perfil y límite + resumen de energía y sesión */}
      <div className="col-span-5 flex flex-col gap-[clamp(0.8rem,1.45vh,1.4rem)]">
        <div className="flex shrink-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-[clamp(1.9rem,2.6vw,2.9rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
              CPU
            </h1>
            <PillCapsule
              elevated
              className="font-mono-num shrink-0 px-3.5 py-1 text-[clamp(10.5px,0.82vw,12.5px)] text-[var(--km-text-secondary)]"
            >
              {physCores} núcleos · {logThreads} hilos
            </PillCapsule>
          </div>
          <p
            title={modelName}
            className="truncate text-[clamp(12px,0.9vw,14px)] font-normal text-[var(--km-text-secondary)]"
          >
            {modelName}
          </p>
        </div>

        {/* Tarjeta resumen principal */}
        <SurfaceCard
          interactive
          staggerIndex={0}
          className="flex shrink-0 flex-col gap-[clamp(0.85rem,1.4vh,1.3rem)] p-[clamp(1.05rem,1.65vw,1.7rem)]"
        >
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <span className="text-[clamp(12.5px,0.92vw,14.5px)] font-normal text-[var(--km-text-secondary)]">
                Carga global
              </span>
              <span className="font-mono-num text-[clamp(21px,1.8vw,29px)] leading-none font-light text-[var(--km-text-heading)]">
                {globalUsage}%
              </span>
            </div>
            <MatteProgressBar value={globalUsage} />
          </div>

          <div className="grid grid-cols-3 gap-[clamp(0.6rem,0.95vw,0.95rem)]">
            <div className="flex flex-col justify-between gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-[clamp(0.75rem,1.05vw,1.1rem)] py-[clamp(0.65rem,0.95vh,0.9rem)] transition-colors duration-300">
              <span className="text-[clamp(10px,0.76vw,11.5px)] text-[var(--km-text-muted)]">
                Temperatura
              </span>
              <span className="font-mono-num text-[clamp(15px,1.18vw,19px)] font-normal text-[var(--km-text-primary)]">
                {tempC}°C
              </span>
              <span
                style={
                  humanTemp === "Caliente"
                    ? { color: "var(--km-thermal-warm)" }
                    : undefined
                }
                className="text-[clamp(9.5px,0.72vw,10.75px)] text-[var(--km-text-muted)]"
              >
                {humanTemp}
              </span>
            </div>

            <div className="flex flex-col justify-between gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-[clamp(0.75rem,1.05vw,1.1rem)] py-[clamp(0.65rem,0.95vh,0.9rem)] transition-colors duration-300">
              <span className="text-[clamp(10px,0.76vw,11.5px)] text-[var(--km-text-muted)]">
                Velocidad
              </span>
              <span className="font-mono-num text-[clamp(14.5px,1.14vw,18.5px)] font-normal text-[var(--km-text-primary)]">
                {peakFreqGhz.toFixed(2)} GHz
              </span>
              {cpu.maxFreqGhz > 0 ? (
                <span className="font-mono-num text-[clamp(9.5px,0.72vw,10.75px)] text-[var(--km-text-faint)]">
                  máx {cpu.maxFreqGhz.toFixed(2)} GHz
                </span>
              ) : null}
            </div>

            <div className="flex flex-col justify-between gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-[clamp(0.75rem,1.05vw,1.1rem)] py-[clamp(0.65rem,0.95vh,0.9rem)] transition-colors duration-300">
              <span className="text-[clamp(10px,0.76vw,11.5px)] text-[var(--km-text-muted)]">
                Consumo
              </span>
              <span className="font-mono-num text-[clamp(15px,1.18vw,19px)] font-normal text-[var(--km-text-primary)]">
                {powerWatts !== null ? `${powerWatts.toFixed(1)} W` : "—"}
              </span>
              <span className="text-[clamp(9.5px,0.72vw,10.75px)] text-[var(--km-text-faint)]">
                {powerWatts !== null ? "Energía actual" : "No disponible"}
              </span>
            </div>
          </div>
        </SurfaceCard>

        {/* Tarjeta cohesionada: Perfil y límite de CPU */}
        <SurfaceCard
          interactive
          staggerIndex={1}
          className="flex shrink-0 flex-col gap-[clamp(0.75rem,1.3vh,1.2rem)] p-[clamp(1.05rem,1.65vw,1.7rem)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[clamp(13px,0.98vw,15px)] font-normal text-[var(--km-text-primary)]">
              Modo de potencia del procesador
            </span>
          </div>

          <SegmentedControl
            options={CPU_PROFILES}
            value={mode}
            disabled={!canSetCpu}
            onChange={handleModeChange}
            ariaLabel="Modo de potencia del procesador"
          />

          <MatteSlider
            label="Límite manual de potencia (50% – 100%)"
            value={displaySliderPct}
            min={50}
            max={100}
            step={1}
            disabled={!canSetCpu || mode !== "custom"}
            onChange={handleSliderChange}
            onCommit={handleSliderCommit}
          />

          <p className="truncate text-[clamp(11px,0.82vw,12.5px)] font-normal text-[var(--km-text-muted)]">
            {CPU_PROFILE_NOTES[mode]}
          </p>

          <div
            style={{ borderTop: "1px solid var(--km-divider)" }}
            className="flex items-center justify-between gap-2 pt-[clamp(0.5rem,0.9vh,0.75rem)] text-[clamp(10.5px,0.8vw,12px)] text-[var(--km-text-muted)]"
          >
            <span className="truncate">
              Prioridad:{" "}
              <span className="text-[var(--km-text-strong)]">
                {priorityLabel}
              </span>
            </span>
            <span className="shrink-0">
              Turbo:{" "}
              <span className="text-[var(--km-text-strong)]">
                {cpu.turboEnabled ? "Activo" : "Apagado"}
              </span>
            </span>
            <span className="shrink-0">
              Tope{" "}
              <span className="font-mono-num text-[var(--km-text-primary)]">
                {liveTopePct}%
              </span>
            </span>
          </div>
        </SurfaceCard>

        {/* Tarjeta inferior izquierda con min-height segura para nunca aplastarse */}
        <SurfaceCard
          interactive
          staggerIndex={2}
          className="flex min-h-[144px] flex-1 flex-col justify-between gap-[clamp(0.75rem,1.3vh,1.2rem)] p-[clamp(1.05rem,1.65vw,1.7rem)]"
        >
          <span className="text-[clamp(12.5px,0.95vw,14.5px)] font-normal text-[var(--km-text-primary)]">
            Resumen de energía y sesión
          </span>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2 text-[clamp(10.5px,0.8vw,12px)]">
              <span className="text-[var(--km-text-muted)]">
                Margen seguro de temperatura
              </span>
              <span className="font-mono-num text-[var(--km-text-primary)]">
                {thermalMarginC}°C libres
              </span>
            </div>
            <MatteProgressBar
              value={thermalMarginC}
              warm={tempC >= 82}
              size="sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-[clamp(0.6rem,0.95vw,0.95rem)]">
            <div className="flex flex-col gap-0.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300">
              <span className="text-[clamp(9.5px,0.72vw,11px)] text-[var(--km-text-muted)]">
                Tiempo encendido
              </span>
              <span className="font-mono-num truncate text-[clamp(12px,0.92vw,14px)] text-[var(--km-text-primary)]">
                {uptimeLabel}
              </span>
            </div>

            <div
              title="Referencia de energía térmica habitual del procesador en vatios"
              className="flex flex-col gap-0.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300"
            >
              <span className="text-[clamp(9.5px,0.72vw,11px)] text-[var(--km-text-muted)]">
                Referencia energía
              </span>
              <span className="font-mono-num truncate text-[clamp(12px,0.92vw,14px)] text-[var(--km-text-primary)]">
                {thermalRefWatts} W
              </span>
            </div>
          </div>
        </SurfaceCard>
      </div>

      {/* Columna derecha: gráfica interactiva + matriz de núcleos sin aplastamiento + Top 4 apps */}
      <div className="col-span-7 flex flex-col gap-[clamp(0.8rem,1.45vh,1.4rem)]">
        {/* Tarjeta superior: gráfica en vivo + matriz de núcleos con min-height segura */}
        <SurfaceCard
          interactive
          staggerIndex={1}
          className="flex flex-1 flex-col gap-[clamp(0.8rem,1.35vh,1.2rem)] p-[clamp(1.05rem,1.65vw,1.7rem)]"
        >
          {/* Gráfica interactiva + 3 métricas de sesión */}
          <div className="grid shrink-0 grid-cols-12 gap-[clamp(0.7rem,1.1vw,1.1rem)]">
            <div className="col-span-8 flex flex-col gap-1.5 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300">
              <div className="flex items-center justify-between gap-2 text-[clamp(10px,0.76vw,11.5px)]">
                <div className="flex items-center gap-2 truncate">
                  <span className="text-[var(--km-text-muted)]">
                    {chartMetric === "temp" ? "Temperatura" : "Carga global"}
                  </span>
                  <span className="font-mono-num text-[var(--km-text-faint)]">
                    {formatLiveWindowLabel(
                      activeSeries.length,
                      telemetryIntervalMs,
                    )}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--km-surface)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setChartMetric("temp")}
                    className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[10.5px] transition-colors ${
                      chartMetric === "temp"
                        ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                        : "text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                    }`}
                  >
                    Temp °C
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMetric("usage")}
                    className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[10.5px] transition-colors ${
                      chartMetric === "usage"
                        ? "bg-[var(--km-accent)] font-medium text-[var(--km-accent-fg)]"
                        : "text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                    }`}
                  >
                    Uso %
                  </button>
                </div>
              </div>
              <div className="h-[clamp(86px,10.5vh,112px)] w-full overflow-hidden">
                <SparklineChart
                  data={activeSeries}
                  min={chartMetric === "temp" ? 30 : 0}
                  max={chartMetric === "temp" ? 90 : 100}
                  unit={chartMetric === "temp" ? "°C" : "%"}
                  sessionPeak={chartMetric === "temp" ? peakSessionTemp : null}
                  sampleIntervalMs={telemetryIntervalMs}
                  ariaLabel={
                    chartMetric === "temp"
                      ? "Temperatura CPU en tiempo real"
                      : "Carga CPU en tiempo real"
                  }
                />
              </div>
            </div>

            <div className="col-span-4 flex flex-col justify-between gap-2">
              <div className="flex flex-1 items-center justify-between rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300">
                <span className="text-[clamp(10px,0.74vw,11.5px)] text-[var(--km-text-muted)]">
                  Pico temp
                </span>
                <span className="font-mono-num text-[clamp(12px,0.9vw,14px)] text-[var(--km-text-primary)]">
                  {peakSessionTemp}°C
                </span>
              </div>

              <div className="flex flex-1 items-center justify-between rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300">
                <span className="text-[clamp(10px,0.74vw,11.5px)] text-[var(--km-text-muted)]">
                  Pico velocidad
                </span>
                <span className="font-mono-num text-[clamp(12px,0.9vw,14px)] text-[var(--km-text-primary)]">
                  {peakSessionFreq.toFixed(2)} GHz
                </span>
              </div>

              <div className="flex flex-1 items-center justify-between rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300">
                <span className="text-[clamp(10px,0.74vw,11.5px)] text-[var(--km-text-muted)]">
                  Media uso
                </span>
                <span className="font-mono-num text-[clamp(12px,0.9vw,14px)] text-[var(--km-text-primary)]">
                  {avgSessionUsage}%
                </span>
              </div>
            </div>
          </div>

          {/* Cabecera Actividad por núcleo */}
          <div
            style={{ borderTop: "1px solid var(--km-divider)" }}
            className="flex shrink-0 items-center justify-between pt-2"
          >
            <span className="text-[clamp(12px,0.92vw,14px)] font-normal text-[var(--km-text-strong)]">
              Actividad por núcleo
            </span>
            <span className="font-mono-num text-[clamp(10px,0.76vw,11.5px)] text-[var(--km-text-muted)]">
              {showHybridGroups
                ? `${pCores.length} potentes · ${eCores.length} de ahorro`
                : `${cpu.cores.length} hilos · % y GHz`}
            </span>
          </div>

          {/* Cuadrícula de núcleos con min-height garantizada en cada celda (nunca aplastadas) */}
          <div className="flex flex-1 flex-col gap-3">
            {showHybridGroups ? (
              <>
                <div
                  style={{ flexGrow: pRows }}
                  className="flex flex-col gap-1.5"
                >
                  <div className="flex shrink-0 items-center justify-between text-[clamp(10px,0.74vw,11px)] text-[var(--km-text-muted)]">
                    <span title="Se encargan de las tareas pesadas, juegos y respuesta inmediata">
                      Núcleos potentes
                    </span>
                    <span className="font-mono-num text-[var(--km-text-faint)]">
                      {pCores.length} hilos
                    </span>
                  </div>
                  <div
                    className={`grid flex-1 auto-rows-[minmax(58px,1fr)] gap-[clamp(6px,0.7vw,10px)] ${getMatrixGridCols(pCores.length)}`}
                  >
                    {pCores.map((core) => (
                      <CoreCell key={core.index} core={core} />
                    ))}
                  </div>
                </div>

                <div
                  style={{ flexGrow: eRows }}
                  className="flex flex-col gap-1.5"
                >
                  <div className="flex shrink-0 items-center justify-between text-[clamp(10px,0.74vw,11px)] text-[var(--km-text-muted)]">
                    <span title="Gestionan tareas ligeras en segundo plano gastando muy poca energía">
                      Núcleos de ahorro
                    </span>
                    <span className="font-mono-num text-[var(--km-text-faint)]">
                      {eCores.length} hilos
                    </span>
                  </div>
                  <div
                    className={`grid flex-1 auto-rows-[minmax(58px,1fr)] gap-[clamp(6px,0.7vw,10px)] ${getMatrixGridCols(eCores.length)}`}
                  >
                    {eCores.map((core) => (
                      <CoreCell key={core.index} core={core} />
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div
                className={`grid flex-1 auto-rows-[minmax(58px,1fr)] gap-[clamp(6px,0.7vw,10px)] ${getMatrixGridCols(cpu.cores.length)}`}
              >
                {cpu.cores.map((core) => (
                  <CoreCell key={core.index} core={core} />
                ))}
              </div>
            )}
          </div>
        </SurfaceCard>

        {/* Tarjeta inferior compacta: Actividad principal (Top 4 procesos reales) */}
        <SurfaceCard
          interactive
          staggerIndex={3}
          className="flex shrink-0 flex-col gap-2.5 px-[clamp(1.05rem,1.65vw,1.7rem)] py-[clamp(0.9rem,1.4vh,1.3rem)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[clamp(12px,0.92vw,14px)] font-normal text-[var(--km-text-strong)]">
              Aplicaciones con más actividad
            </span>
            <span className="font-mono-num text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-faint)]">
              Top 4 · CPU y memoria
            </span>
          </div>

          {topProcesses.length > 0 ? (
            <div className="grid grid-cols-2 gap-x-[clamp(1rem,1.6vw,1.65rem)] gap-y-2">
              {topProcesses.slice(0, 4).map((proc) => {
                const barWidth = Math.min(
                  100,
                  (proc.cpuPct / topProcessPeak) * 100,
                );
                return (
                  <div
                    key={proc.pid}
                    title={`${proc.name} (PID ${proc.pid}) · CPU ${proc.cpuPct.toFixed(1)}% · Memoria ${formatProcessMemory(proc.memMb)}`}
                    className="flex flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate text-[clamp(11px,0.82vw,12.5px)] font-normal text-[var(--km-text-primary)]">
                        {proc.name}
                      </span>
                      <div className="font-mono-num flex shrink-0 items-baseline gap-2 text-[clamp(10px,0.76vw,11.5px)]">
                        <span className="text-[var(--km-text-strong)]">
                          {proc.cpuPct.toFixed(1)}%
                        </span>
                        <span className="text-[var(--km-text-muted)]">
                          {formatProcessMemory(proc.memMb)}
                        </span>
                      </div>
                    </div>
                    <MatteProgressBar value={barWidth} size="sm" />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 text-[clamp(11px,0.82vw,12.25px)] text-[var(--km-text-muted)]">
              Buscando las aplicaciones con mayor actividad…
            </div>
          )}
        </SurfaceCard>
      </div>
    </ScrollableView>
  );
}
