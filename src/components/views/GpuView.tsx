import { useState } from "react";
import type {
  MetricsHistory,
  SystemMetrics,
  SystemProfile,
  TelemetryIntervalMs,
} from "../../types/system";
import { getHumanTempLabel } from "../../utils/temperatures";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";
import { MatteProgressBar } from "../ui/MatteProgressBar";
import { ScrollableView } from "../ui/ScrollableView";
import { SparklineChart, formatLiveWindowLabel } from "../ui/SparklineChart";

interface GpuViewProps {
  metrics: SystemMetrics;
  history: MetricsHistory;
  profile: SystemProfile | null;
  telemetryIntervalMs: TelemetryIntervalMs;
}

type GpuChartMetric = "temp" | "usage";

function formatVramMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0 MB";
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

function formatGpuAppKind(kind: string): string {
  if (kind === "compute") return "Cómputo";
  if (kind === "both") return "3D + Cómputo";
  return "Gráficos";
}

function VramRing({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  const rounded = Math.round(clamped);
  const size = 68;
  const center = size / 2;
  const radius = 27;
  const circumference = 2 * Math.PI * radius;
  const visualPct = clamped > 0 ? Math.max(2.5, clamped) : 0;
  const dashOffset = circumference * (1 - visualPct / 100);

  return (
    <div className="relative flex h-[clamp(58px,5vw,70px)] w-[clamp(58px,5vw,70px)] shrink-0 items-center justify-center">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="h-full w-full -rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-track)"
          strokeWidth="4.5"
          style={{ transition: "stroke 350ms ease" }}
        />
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--km-accent)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={circumference.toFixed(2)}
          strokeDashoffset={dashOffset.toFixed(2)}
          style={{
            transition:
              "stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1), stroke 350ms ease",
            opacity: visualPct > 0 ? 1 : 0,
          }}
        />
      </svg>
      <span className="font-mono-num pointer-events-none absolute text-[clamp(11px,0.88vw,13px)] font-medium text-[var(--km-text-primary)]">
        {rounded}%
      </span>
    </div>
  );
}

export function GpuView({
  metrics,
  history,
  profile,
  telemetryIntervalMs,
}: GpuViewProps) {
  const [chartMetric, setChartMetric] = useState<GpuChartMetric>("temp");

  const dgpu = metrics.gpuDetail.dedicated;
  const igpu = metrics.gpuDetail.integrated;

  const dgpuSuspended = dgpu?.powerState === "suspended";
  const dgpuPowerPct =
    dgpu && !dgpuSuspended && dgpu.powerLimitW > 0
      ? Math.min(100, (dgpu.powerW / dgpu.powerLimitW) * 100)
      : 0;
  const dgpuVramPct =
    dgpu && !dgpuSuspended && dgpu.vramTotalMb > 0
      ? Math.min(100, (dgpu.vramUsedMb / dgpu.vramTotalMb) * 100)
      : 0;
  const dgpuCoreClockPct =
    dgpu && !dgpuSuspended
      ? dgpu.maxCoreClockMhz > 0
        ? Math.min(100, (dgpu.coreClockMhz / dgpu.maxCoreClockMhz) * 100)
        : Math.min(100, (dgpu.coreClockMhz / 2500) * 100)
      : 0;
  const dgpuMemClockPct =
    dgpu && !dgpuSuspended
      ? Math.min(100, (dgpu.memClockMhz / 9000) * 100)
      : 0;

  const igpuFreqPct =
    igpu && igpu.currentFreqMhz !== null && igpu.maxFreqMhz && igpu.maxFreqMhz > 0
      ? Math.min(100, (igpu.currentFreqMhz / igpu.maxFreqMhz) * 100)
      : null;

  const chartSeries =
    chartMetric === "temp" ? history.gpuTempC : history.gpuUsage;
  const chartPeak =
    chartSeries.length > 0 ? Math.round(Math.max(...chartSeries)) : 0;

  const activeApps = dgpu && !dgpuSuspended ? (dgpu.activeApps ?? []) : [];
  const totalVramMb = dgpu?.vramTotalMb ?? 0;
  const maxAppVram = Math.max(
    1,
    totalVramMb > 0
      ? totalVramMb
      : Math.max(...activeApps.map((a) => a.vramMb), 1),
  );

  const isHybrid = Boolean(dgpu && igpu) || (profile?.gpus.length ?? 0) > 1;
  const activeGpuHumanTemp = dgpu && !dgpuSuspended ? getHumanTempLabel(dgpu.tempC) : null;

  return (
    <ScrollableView className="grid grid-cols-12 items-stretch gap-[clamp(1.1rem,2vw,2.15rem)]">
      {/* Columna principal (izquierda): GPU dedicada + VRAM / arquitectura */}
      <div className="col-span-7 flex flex-col gap-[clamp(0.9rem,1.55vh,1.5rem)]">
        <div className="flex shrink-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-[clamp(2rem,2.7vw,2.95rem)] leading-none font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
              GPU
            </h1>
            {dgpu ? (
              <PillCapsule
                elevated
                className="flex shrink-0 items-center gap-2 px-3 py-1 text-[clamp(11px,0.84vw,13px)] text-[var(--km-text-strong)]"
              >
                <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
                  {!dgpuSuspended ? (
                    <span
                      aria-hidden="true"
                      className="km-status-pulse absolute inset-0 rounded-full bg-[var(--km-accent)]"
                    />
                  ) : null}
                  <span
                    className={`relative h-2 w-2 rounded-full ${
                      dgpuSuspended
                        ? "bg-[var(--km-dot-inactive)]"
                        : "bg-[var(--km-accent)]"
                    }`}
                  />
                </span>
                <span>
                  {dgpuSuspended ? "En reposo · Ahorro" : "Activa"}
                </span>
              </PillCapsule>
            ) : null}
          </div>
          <p className="truncate text-[clamp(12px,0.9vw,14px)] font-normal text-[var(--km-text-secondary)]">
            {dgpu
              ? dgpu.name
              : igpu
                ? igpu.name
                : "Unidad gráfica del sistema"}
          </p>
        </div>

        {!dgpu ? (
          <SurfaceCard
            interactive
            staggerIndex={0}
            className="flex min-h-0 flex-1 flex-col justify-between gap-6 p-[clamp(1.35rem,2vw,2rem)]"
          >
            <div className="flex flex-col gap-2">
              <span className="text-[clamp(14px,1.08vw,17px)] font-normal text-[var(--km-text-primary)]">
                Arquitectura de gráficos unificados
              </span>
              <p className="text-[clamp(12px,0.9vw,13.75px)] leading-relaxed text-[var(--km-text-muted)]">
                Este equipo funciona únicamente con gráficos integrados, sin GPU
                dedicada independiente. Todo el renderizado del escritorio y las
                aplicaciones se gestiona de forma eficiente sobre el mismo chip.
              </p>
            </div>

            <div className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3.5">
              <div className="flex items-center justify-between text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-muted)]">
                <span>
                  Temperatura ·{" "}
                  <span className="font-mono-num text-[var(--km-text-faint)]">
                    {formatLiveWindowLabel(
                      history.cpuTempC.length,
                      telemetryIntervalMs,
                    )}
                  </span>
                </span>
                <span className="font-mono-num text-[var(--km-text-strong)]">
                  {Math.round(metrics.cpuTempC)}°C ·{" "}
                  {getHumanTempLabel(metrics.cpuTempC)}
                </span>
              </div>
              <div className="min-h-[82px] flex-1 overflow-hidden">
                <SparklineChart
                  data={history.cpuTempC}
                  min={30}
                  max={90}
                  unit="°C"
                  sampleIntervalMs={telemetryIntervalMs}
                  ariaLabel="Temperatura térmica compartida"
                />
              </div>
            </div>
          </SurfaceCard>
        ) : dgpuSuspended ? (
          <SurfaceCard
            interactive
            staggerIndex={0}
            className="flex min-h-0 flex-1 flex-col gap-[clamp(1.1rem,1.85vh,1.7rem)] p-[clamp(1.35rem,2vw,2rem)]"
          >
            <div className="flex shrink-0 flex-col gap-2">
              <span className="text-[clamp(14px,1.08vw,17px)] font-normal text-[var(--km-text-primary)]">
                Ahorro energético profundo activo
              </span>
              <p className="text-[clamp(11.75px,0.88vw,13.5px)] leading-relaxed text-[var(--km-text-muted)]">
                La GPU dedicada está apagada eléctricamente (D3cold) para no
                consumir batería ni generar calor. Klementine evita despertar el
                chip mientras permanezca en reposo y reactiva la telemetría en
                cuanto abra un juego o aplicación 3D.
              </p>
            </div>

            {/* Gráfica interactiva de historial GPU */}
            <div className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3.5 transition-colors duration-300">
              <div className="flex shrink-0 items-center justify-between gap-2 text-[clamp(10.5px,0.78vw,11.75px)]">
                <span className="truncate text-[var(--km-text-muted)]">
                  {formatLiveWindowLabel(
                    chartSeries.length,
                    telemetryIntervalMs,
                  )}{" "}
                  ·{" "}
                  <span className="font-mono-num text-[var(--km-text-strong)]">
                    {chartMetric === "temp"
                      ? chartPeak > 0
                        ? `Pico ${chartPeak}°C`
                        : "En reposo"
                      : chartPeak > 0
                        ? `Pico ${chartPeak}%`
                        : "0% uso"}
                  </span>
                </span>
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
              <div className="min-h-[82px] w-full flex-1 overflow-hidden">
                <SparklineChart
                  data={chartSeries}
                  min={0}
                  max={chartMetric === "temp" ? 90 : 100}
                  unit={chartMetric === "temp" ? "°C" : "%"}
                  sessionPeak={chartPeak > 0 ? chartPeak : null}
                  sampleIntervalMs={telemetryIntervalMs}
                  ariaLabel="Historial reciente de GPU dedicada"
                />
              </div>
            </div>

            <div className="grid shrink-0 grid-cols-3 gap-[clamp(0.65rem,1vw,1.1rem)]">
              <div className="flex flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-[clamp(0.7rem,1.1vh,1rem)] transition-colors duration-300">
                <span className="text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-muted)]">
                  Estado PCI
                </span>
                <span className="font-mono-num text-[clamp(14px,1.15vw,17.5px)] text-[var(--km-text-primary)]">
                  D3cold
                </span>
              </div>
              <div className="flex flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-[clamp(0.7rem,1.1vh,1rem)] transition-colors duration-300">
                <span className="text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-muted)]">
                  Driver
                </span>
                <span className="font-mono-num text-[clamp(14px,1.15vw,17.5px)] text-[var(--km-text-primary)]">
                  {dgpu.driver}
                </span>
              </div>
              <div className="flex flex-col gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-[clamp(0.7rem,1.1vh,1rem)] transition-colors duration-300">
                <span className="text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-muted)]">
                  Topología
                </span>
                <span className="truncate text-[clamp(13.5px,1.05vw,16.5px)] text-[var(--km-text-primary)]">
                  {isHybrid ? "Híbrida" : "Dedicada"}
                </span>
              </div>
            </div>
          </SurfaceCard>
        ) : (
          <>
            {/* Carga, temperatura y gráfica interactiva de precisión en vivo */}
            <SurfaceCard
              interactive
              staggerIndex={0}
              className="flex min-h-0 flex-1 flex-col gap-[clamp(1rem,1.6vh,1.5rem)] p-[clamp(1.3rem,1.95vw,1.95rem)]"
            >
              <div className="flex shrink-0 flex-col gap-3">
                <div className="flex items-baseline justify-between">
                  <div className="flex flex-col gap-1">
                    <span className="text-[clamp(12px,0.9vw,14px)] text-[var(--km-text-secondary)]">
                      Utilización del núcleo
                    </span>
                    <span className="font-mono-num text-[clamp(1.75rem,2.3vw,2.6rem)] leading-none font-light text-[var(--km-text-heading)]">
                      {Math.round(dgpu.usagePct)}%
                    </span>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-[clamp(11.5px,0.84vw,13px)] text-[var(--km-text-muted)]">
                      Temperatura{" "}
                      {activeGpuHumanTemp ? `· ${activeGpuHumanTemp}` : ""}
                    </span>
                    <span className="font-mono-num text-[clamp(1.35rem,1.75vw,1.95rem)] leading-none font-normal text-[var(--km-text-primary)]">
                      {Math.round(dgpu.tempC)}°C
                    </span>
                  </div>
                </div>
                <MatteProgressBar value={dgpu.usagePct} />
              </div>

              <div className="flex min-h-[120px] flex-1 flex-col gap-2 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3.5 transition-colors duration-300">
                <div className="flex shrink-0 items-center justify-between gap-2 text-[clamp(10.5px,0.78vw,11.75px)]">
                  <span className="truncate text-[var(--km-text-muted)]">
                    {formatLiveWindowLabel(
                      chartSeries.length,
                      telemetryIntervalMs,
                    )}{" "}
                    ·{" "}
                    <span className="font-mono-num text-[var(--km-text-strong)]">
                      Pico {chartPeak}
                      {chartMetric === "temp" ? "°C" : "%"}
                    </span>
                  </span>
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
                <div className="min-h-[82px] w-full flex-1 overflow-hidden">
                  <SparklineChart
                    data={chartSeries}
                    min={chartMetric === "temp" ? 30 : 0}
                    max={chartMetric === "temp" ? 90 : 100}
                    unit={chartMetric === "temp" ? "°C" : "%"}
                    sessionPeak={chartPeak > 0 ? chartPeak : null}
                    sampleIntervalMs={telemetryIntervalMs}
                    ariaLabel={
                      chartMetric === "temp"
                        ? "Temperatura GPU en vivo"
                        : "Uso de GPU en vivo"
                    }
                  />
                </div>
              </div>
            </SurfaceCard>

            {/* Memoria VRAM con anillo SVG + resumen de arquitectura */}
            <SurfaceCard
              interactive
              staggerIndex={2}
              className="grid shrink-0 grid-cols-12 items-center gap-[clamp(1.05rem,1.65vw,1.65rem)] p-[clamp(1.2rem,1.8vw,1.8rem)]"
            >
              <div className="col-span-6 flex items-center gap-3.5">
                <VramRing pct={dgpuVramPct} />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-[clamp(11px,0.82vw,12.5px)] text-[var(--km-text-muted)]">
                    Memoria VRAM
                  </span>
                  <span className="font-mono-num truncate text-[clamp(13.5px,1.02vw,16px)] font-normal text-[var(--km-text-primary)]">
                    {formatVramMb(dgpu.vramUsedMb)}{" "}
                    <span className="text-[clamp(10.5px,0.78vw,12px)] text-[var(--km-text-muted)]">
                      / {formatVramMb(dgpu.vramTotalMb)}
                    </span>
                  </span>
                  <span className="font-mono-num truncate text-[clamp(10px,0.74vw,11.25px)] text-[var(--km-text-faint)]">
                    {dgpu.vramTotalMb > 0
                      ? `${formatVramMb(Math.max(0, dgpu.vramTotalMb - dgpu.vramUsedMb))} libre`
                      : "Sin lectura"}
                  </span>
                </div>
              </div>

              <div
                style={{ borderLeft: "1px solid var(--km-divider)" }}
                className="col-span-6 grid grid-cols-2 gap-2.5 pl-[clamp(0.9rem,1.4vw,1.4rem)]"
              >
                <div className="flex flex-col gap-0.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3 py-2 transition-colors duration-300">
                  <span className="text-[clamp(9.5px,0.72vw,11px)] text-[var(--km-text-muted)]">
                    Driver
                  </span>
                  <span className="font-mono-num truncate text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-primary)]">
                    {dgpu.driver}
                  </span>
                </div>

                <div className="flex flex-col gap-0.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3 py-2 transition-colors duration-300">
                  <span className="text-[clamp(9.5px,0.72vw,11px)] text-[var(--km-text-muted)]">
                    Topología
                  </span>
                  <span className="truncate text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-primary)]">
                    {isHybrid ? "Híbrida" : "Dedicada"}
                  </span>
                </div>
              </div>
            </SurfaceCard>
          </>
        )}
      </div>

      {/* Columna secundaria (derecha): equilibrio vertical entre Apps dGPU, Estado y frecuencias e iGPU */}
      <div className="col-span-5 flex flex-col gap-[clamp(0.85rem,1.5vh,1.45rem)]">
        {/* Tarjeta superior derecha: Aplicaciones en GPU dedicada (altura proporcionada sin hueco vacío) */}
        <SurfaceCard
          interactive
          staggerIndex={1}
          className="flex min-h-0 flex-[1.08] flex-col justify-between gap-[clamp(0.8rem,1.25vh,1.15rem)] p-[clamp(1.15rem,1.75vw,1.75rem)]"
        >
          <div className="flex shrink-0 items-center justify-between gap-2">
            <span className="text-[clamp(13px,0.98vw,15px)] font-normal text-[var(--km-text-primary)]">
              Aplicaciones en GPU dedicada
            </span>

            <PillCapsule
              elevated
              className="font-mono-num shrink-0 px-2.5 py-0.5 text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-secondary)]"
            >
              {!dgpu
                ? "Integrada"
                : activeApps.length > 0
                  ? `${activeApps.length} ${activeApps.length === 1 ? "activa" : "activas"}`
                  : dgpuSuspended
                    ? "En reposo"
                    : "Libre"}
            </PillCapsule>
          </div>

          {!dgpu ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-4 text-center">
              <span className="text-[clamp(12px,0.88vw,13.5px)] text-[var(--km-text-strong)]">
                Sin GPU dedicada independiente
              </span>
              <span className="text-[clamp(10.75px,0.78vw,12px)] leading-relaxed text-[var(--km-text-muted)]">
                Todas las aplicaciones comparten los gráficos integrados.
              </span>
            </div>
          ) : activeApps.length > 0 ? (
            <>
              <div className="matte-scroll flex min-h-0 flex-1 flex-col justify-center gap-2 overflow-y-auto pr-0.5">
                {activeApps.map((app) => {
                  const vramBarPct = Math.min(
                    100,
                    (app.vramMb / maxAppVram) * 100,
                  );
                  return (
                    <div
                      key={app.pid}
                      title={`${app.name} (PID ${app.pid}) · ${formatGpuAppKind(app.kind)} · ${formatVramMb(app.vramMb)} VRAM`}
                      className="flex shrink-0 flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[clamp(12px,0.88vw,13.5px)] font-normal text-[var(--km-text-primary)]">
                            {app.name}
                          </span>
                          <span className="shrink-0 rounded-full bg-[var(--km-surface)] px-2 py-0.5 text-[clamp(9.5px,0.7vw,10.5px)] text-[var(--km-text-muted)]">
                            {formatGpuAppKind(app.kind)}
                          </span>
                        </div>
                        <span className="font-mono-num shrink-0 text-[clamp(11.5px,0.84vw,13px)] text-[var(--km-text-strong)]">
                          {app.vramMb > 0 ? formatVramMb(app.vramMb) : "Activa"}
                        </span>
                      </div>
                      {app.vramMb > 0 ? (
                        <MatteProgressBar value={vramBarPct} size="sm" />
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div
                style={{ borderTop: "1px solid var(--km-divider)" }}
                className="flex shrink-0 items-center justify-between gap-2 pt-2 text-[clamp(10.25px,0.76vw,11.5px)] text-[var(--km-text-faint)]"
              >
                <span>VRAM asignada por procesos</span>
                <span className="font-mono-num text-[var(--km-text-secondary)]">
                  {formatVramMb(
                    activeApps.reduce((sum, app) => sum + app.vramMb, 0),
                  )}
                </span>
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-1 items-center gap-3.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-4 transition-colors duration-300">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--km-surface)] text-[var(--km-text-muted)]">
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[clamp(12px,0.88vw,13.5px)] font-normal text-[var(--km-text-strong)]">
                  Sin aplicaciones en GPU dedicada
                </span>
                <span className="text-[clamp(10.75px,0.78vw,12px)] leading-snug text-[var(--km-text-muted)]">
                  {dgpuSuspended
                    ? "Suspendida a 0.0 W mientras el escritorio usa la integrada."
                    : "Ningún proceso 3D ni de cómputo reclama VRAM ahora."}
                </span>
              </div>
            </div>
          )}
        </SurfaceCard>

        {/* Módulo curvo intermedio: Estado y frecuencias (proporcionado junto a la lista de apps) */}
        <SurfaceCard
          interactive
          staggerIndex={2}
          className="flex min-h-0 flex-[1.02] flex-col justify-between gap-[clamp(0.8rem,1.25vh,1.15rem)] p-[clamp(1.15rem,1.75vw,1.75rem)]"
        >
          <div className="flex shrink-0 items-center justify-between gap-2">
            <span className="text-[clamp(13px,0.98vw,15px)] font-normal text-[var(--km-text-primary)]">
              Estado y frecuencias
            </span>
            <PillCapsule
              elevated
              className="font-mono-num shrink-0 px-2.5 py-0.5 text-[clamp(10px,0.76vw,11.5px)] text-[var(--km-text-secondary)]"
            >
              {!dgpu
                ? "Unificada"
                : dgpuSuspended
                  ? "Reposo · 0 W"
                  : dgpu.powerMaxLimitW > 0
                    ? `Máx. ${Math.round(dgpu.powerMaxLimitW)} W`
                    : "En vivo"}
            </PillCapsule>
          </div>

          <div className="flex flex-1 flex-col justify-evenly gap-[clamp(0.55rem,0.95vh,0.85rem)]">
            {/* Reloj núcleo */}
            <div className="flex flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300">
              <div className="flex items-baseline justify-between gap-2 text-[clamp(10.75px,0.8vw,12px)]">
                <span className="text-[var(--km-text-muted)]">Reloj núcleo</span>
                <span className="font-mono-num text-[var(--km-text-primary)]">
                  {!dgpu
                    ? igpu?.currentFreqMhz !== null && igpu?.currentFreqMhz !== undefined
                      ? `${igpu.currentFreqMhz} MHz`
                      : "Dinámico"
                    : dgpuSuspended
                      ? "0 MHz · Reposo"
                      : `${dgpu.coreClockMhz} MHz${dgpu.maxCoreClockMhz > 0 ? ` / ${dgpu.maxCoreClockMhz}` : ""}`}
                </span>
              </div>
              <MatteProgressBar
                value={!dgpu ? (igpuFreqPct ?? 0) : dgpuCoreClockPct}
                size="sm"
              />
            </div>

            {/* Reloj VRAM */}
            <div className="flex flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300">
              <div className="flex items-baseline justify-between gap-2 text-[clamp(10.75px,0.8vw,12px)]">
                <span className="text-[var(--km-text-muted)]">Reloj VRAM</span>
                <span className="font-mono-num text-[var(--km-text-primary)]">
                  {!dgpu
                    ? "Memoria compartida"
                    : dgpuSuspended
                      ? "0 MHz · Reposo"
                      : `${dgpu.memClockMhz} MHz`}
                </span>
              </div>
              <MatteProgressBar value={dgpuMemClockPct} size="sm" />
            </div>

            {/* Consumo TDP */}
            <div className="flex flex-col gap-1.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2.5 transition-colors duration-300">
              <div className="flex items-baseline justify-between gap-2 text-[clamp(10.75px,0.8vw,12px)]">
                <span className="text-[var(--km-text-muted)]">Consumo TDP</span>
                <span className="font-mono-num text-[var(--km-text-primary)]">
                  {!dgpu
                    ? "Integrado en SoC"
                    : dgpuSuspended
                      ? "0.0 W · D3cold"
                      : `${dgpu.powerW.toFixed(1)} W${dgpu.powerLimitW > 0 ? ` / ${Math.round(dgpu.powerLimitW)} W` : ""}`}
                </span>
              </div>
              <MatteProgressBar value={dgpuPowerPct} size="sm" />
            </div>
          </div>
        </SurfaceCard>

        {/* Tarjeta inferior derecha: GPU integrada limpia */}
        <SurfaceCard
          interactive
          staggerIndex={3}
          className="flex shrink-0 flex-col gap-[clamp(0.85rem,1.35vh,1.25rem)] p-[clamp(1.15rem,1.75vw,1.75rem)]"
        >
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[clamp(13px,0.98vw,15px)] font-normal text-[var(--km-text-primary)]">
                GPU integrada
              </span>
              <PillCapsule
                elevated
                className="px-2.5 py-0.5 text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-secondary)]"
              >
                {igpu
                  ? igpu.powerState === "suspended"
                    ? "En suspensión"
                    : "Escritorio activo"
                  : "No detectada"}
              </PillCapsule>
            </div>

            {igpu ? (
              <p className="truncate text-[clamp(12.5px,0.98vw,14.5px)] leading-snug font-light text-[var(--km-text-heading)]">
                {igpu.name}
              </p>
            ) : (
              <p className="text-[clamp(11.5px,0.84vw,13px)] text-[var(--km-text-muted)]">
                No se detectó adaptador gráfico integrado secundario.
              </p>
            )}
          </div>

          {igpu ? (
            <div className="flex flex-col gap-2.5">
              <div className="grid grid-cols-2 gap-[clamp(0.6rem,0.9vw,0.9rem)]">
                <div className="flex flex-col gap-0.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300">
                  <span className="text-[clamp(9.5px,0.72vw,11px)] text-[var(--km-text-muted)]">
                    Fabricante
                  </span>
                  <span className="truncate text-[clamp(11.5px,0.86vw,13px)] text-[var(--km-text-primary)]">
                    {igpu.vendor}
                  </span>
                </div>

                <div className="flex flex-col gap-0.5 rounded-[18px] bg-[var(--km-surface-subtle)] px-3.5 py-2 transition-colors duration-300">
                  <span className="text-[clamp(9.5px,0.72vw,11px)] text-[var(--km-text-muted)]">
                    Driver
                  </span>
                  <span className="font-mono-num truncate text-[clamp(11.5px,0.86vw,13px)] text-[var(--km-text-primary)]">
                    {igpu.driver}
                  </span>
                </div>
              </div>

              {igpuFreqPct !== null && igpu.maxFreqMhz ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-muted)]">
                    <span>Frecuencia iGPU</span>
                    <span className="font-mono-num text-[var(--km-text-strong)]">
                      {igpu.currentFreqMhz} / {igpu.maxFreqMhz} MHz
                    </span>
                  </div>
                  <MatteProgressBar value={igpuFreqPct} size="sm" />
                </div>
              ) : null}
            </div>
          ) : null}
        </SurfaceCard>
      </div>
    </ScrollableView>
  );
}
