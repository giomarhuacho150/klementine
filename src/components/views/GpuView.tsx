import { useEffect, useState } from "react";
import type {
    DedicatedGpuTelemetry,
    IntegratedGpuTelemetry,
    MetricsHistory,
    SystemMetrics,
    TelemetryIntervalMs,
} from "../../types/system";
import { getHumanTempLabel } from "../../utils/temperatures";
import { MatteProgressBar } from "../ui/MatteProgressBar";
import { ScrollableView } from "../ui/ScrollableView";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";
import { SparklineChart, formatLiveWindowLabel } from "../ui/SparklineChart";
import { PillCapsule, SurfaceCard } from "../ui/SurfaceCard";

interface GpuViewProps {
    metrics: SystemMetrics;
    history: MetricsHistory;
    telemetryIntervalMs: TelemetryIntervalMs;
}

type GpuSelection = "dedicated" | "integrated";
type GpuChartMetric = "temp" | "usage";

function shortGpuName(name: string, vendor: string): string {
    let shortName = name
        .replace(/\(R\)|\(TM\)/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    const vendorPrefix = vendor.trim();
    if (vendorPrefix && shortName.toLowerCase().startsWith(`${vendorPrefix.toLowerCase()} `)) {
        shortName = shortName.slice(vendorPrefix.length).trim();
    }
    return (
        shortName
            .replace(/^GeForce\s+/i, "")
            .replace(/\s+Graphics$/i, "")
            .trim() || name
    );
}

function formatVramMb(mb: number): string {
    if (!Number.isFinite(mb) || mb <= 0) return "Sin lectura";
    if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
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
    const dashOffset = circumference * (1 - clamped / 100);

    return (
        <div className="relative flex h-[68px] w-[68px] shrink-0 items-center justify-center">
            <svg viewBox={`0 0 ${size} ${size}`} className="h-full w-full -rotate-90" aria-hidden="true">
                <circle cx={center} cy={center} r={radius} fill="none" stroke="var(--km-track)" strokeWidth="3.5" />
                <circle
                    cx={center}
                    cy={center}
                    r={radius}
                    fill="none"
                    stroke="var(--km-accent)"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeDasharray={circumference.toFixed(2)}
                    strokeDashoffset={dashOffset.toFixed(2)}
                    style={{ transition: "stroke-dashoffset 280ms cubic-bezier(0.22, 1, 0.36, 1)" }}
                />
            </svg>
            <span className="font-mono-num pointer-events-none absolute text-[13px] font-medium text-[var(--km-text-primary)]">
                {rounded}%
            </span>
        </div>
    );
}

function GpuStatus({ label, live = false }: { label: string; live?: boolean }) {
    return (
        <PillCapsule
            elevated
            className="flex shrink-0 items-center gap-2 px-3 py-1 text-[12.5px] text-[var(--km-text-secondary)]"
        >
            {live ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--km-accent)]" aria-hidden="true" /> : null}
            {label}
        </PillCapsule>
    );
}

function GpuDetail({ gpu, label }: { gpu: DedicatedGpuTelemetry | IntegratedGpuTelemetry; label: string }) {
    return (
        <SurfaceCard interactive className="flex shrink-0 flex-col gap-3.5 p-[clamp(1.05rem,1.55vw,1.55rem)]">
            <div className="flex items-center justify-between gap-3">
                <span className="text-[15px] font-medium text-[var(--km-text-primary)]">Datos de la gráfica</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
                <div className="flex min-w-0 flex-col gap-1 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                    <span className="text-[12.5px] text-[var(--km-text-muted)]">Fabricante</span>
                    <span className="truncate text-[14px] font-medium text-[var(--km-text-primary)]" title={gpu.vendor}>
                        {gpu.vendor}
                    </span>
                </div>
                <div className="flex min-w-0 flex-col gap-1 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                    <span className="text-[12.5px] text-[var(--km-text-muted)]">Controlador</span>
                    <span
                        className="font-mono-num truncate text-[14px] font-medium text-[var(--km-text-primary)]"
                        title={gpu.driver}
                    >
                        {gpu.driver}
                    </span>
                </div>
            </div>
            <span className="truncate text-[12.5px] text-[var(--km-text-faint)]" title={gpu.name}>
                {label}
            </span>
        </SurfaceCard>
    );
}

function OtherGpuCard({
    gpu,
    kind,
    onSelect,
}: {
    gpu: DedicatedGpuTelemetry | IntegratedGpuTelemetry;
    kind: GpuSelection;
    onSelect: () => void;
}) {
    const status = gpu.powerState === "suspended" ? "En reposo" : "Activa";
    return (
        <SurfaceCard className="flex shrink-0 items-center justify-between gap-3 p-[clamp(1rem,1.45vw,1.4rem)]">
            <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[12.5px] text-[var(--km-text-muted)]">
                    Otra gráfica · {kind === "dedicated" ? "Dedicada" : "Integrada"}
                </span>
                <span className="truncate text-[14px] font-medium text-[var(--km-text-primary)]" title={gpu.name}>
                    {shortGpuName(gpu.name, gpu.vendor)}
                </span>
                <span className="text-[12.5px] text-[var(--km-text-secondary)]">
                    {status}
                    {gpu.powerState === "suspended" && kind === "dedicated" ? " · D3cold respetado" : ""}
                </span>
            </div>
            <button
                type="button"
                onClick={onSelect}
                className="matte-surface matte-surface-interactive matte-press shrink-0 cursor-pointer rounded-full bg-[var(--km-surface-elevated)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--km-text-primary)] hover:bg-[var(--km-surface-hover)]"
            >
                Ver gráfica
            </button>
        </SurfaceCard>
    );
}

export function GpuView({ metrics, history, telemetryIntervalMs }: GpuViewProps) {
    const dedicated = metrics.gpuDetail.dedicated;
    const integrated = metrics.gpuDetail.integrated;
    const hasDedicated = Boolean(dedicated);
    const hasIntegrated = Boolean(integrated);
    const isDualGpu = hasDedicated && hasIntegrated;
    const [selectedGpu, setSelectedGpu] = useState<GpuSelection>(() => (dedicated ? "dedicated" : "integrated"));
    const [chartMetric, setChartMetric] = useState<GpuChartMetric>("temp");
    const [integratedFreqHistory, setIntegratedFreqHistory] = useState<number[]>([]);

    useEffect(() => {
        if (selectedGpu === "dedicated" && !dedicated && integrated) {
            setSelectedGpu("integrated");
        } else if (selectedGpu === "integrated" && !integrated && dedicated) {
            setSelectedGpu("dedicated");
        }
    }, [dedicated, integrated, selectedGpu]);

    useEffect(() => {
        const frequency = integrated?.currentFreqMhz;
        if (
            integrated?.powerState === "suspended" ||
            frequency === null ||
            frequency === undefined ||
            !Number.isFinite(frequency)
        )
            return;
        setIntegratedFreqHistory(previous => [...previous.slice(-44), frequency]);
    }, [integrated?.currentFreqMhz, metrics]);

    const activeDedicated = selectedGpu === "dedicated" ? dedicated : null;
    const activeIntegrated = selectedGpu === "integrated" ? integrated : null;
    const activeName = activeDedicated
        ? shortGpuName(activeDedicated.name, activeDedicated.vendor)
        : activeIntegrated
          ? shortGpuName(activeIntegrated.name, activeIntegrated.vendor)
          : "No se detectó una gráfica";
    const dedicatedSuspended = activeDedicated?.powerState === "suspended";
    const dedicatedActiveApps = activeDedicated && !dedicatedSuspended ? (activeDedicated.activeApps ?? []) : [];
    const dedicatedVramPercent =
        activeDedicated && !dedicatedSuspended && activeDedicated.vramTotalMb > 0
            ? Math.min(100, (activeDedicated.vramUsedMb / activeDedicated.vramTotalMb) * 100)
            : 0;
    const chartSeries = chartMetric === "temp" ? history.gpuTempC : history.gpuUsage;
    const chartPeak = chartSeries.length > 0 ? Math.round(Math.max(...chartSeries)) : 0;
    const integratedFrequency = activeIntegrated?.currentFreqMhz;
    const integratedMaxFrequency = activeIntegrated?.maxFreqMhz;
    const integratedFrequencyPercent =
        integratedFrequency !== null &&
        integratedFrequency !== undefined &&
        integratedMaxFrequency !== null &&
        integratedMaxFrequency !== undefined &&
        integratedMaxFrequency > 0
            ? Math.min(100, (integratedFrequency / integratedMaxFrequency) * 100)
            : null;

    const gpuOptions: SegmentedOption<GpuSelection>[] = [];
    if (dedicated) {
        gpuOptions.push({
            id: "dedicated",
            label: shortGpuName(dedicated.name, dedicated.vendor),
            title: dedicated.name,
        });
    }
    if (integrated) {
        gpuOptions.push({
            id: "integrated",
            label: shortGpuName(integrated.name, integrated.vendor),
            title: integrated.name,
        });
    }

    const selectedStatus = activeDedicated
        ? dedicatedSuspended
            ? "Reposo D3cold"
            : "Activa"
        : activeIntegrated?.powerState === "suspended"
          ? "Suspendida"
          : "Escritorio activo";

    return (
        <ScrollableView className="flex h-full flex-col gap-[clamp(1rem,1.8vh,1.5rem)]">
            <header className="flex shrink-0 items-center justify-between gap-5">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="text-[clamp(2rem,2.7vw,2.95rem)] leading-none font-light text-[var(--km-text-heading)]">
                        GPU
                    </h1>
                    <p
                        className="truncate text-[clamp(13.5px,0.95vw,15px)] text-[var(--km-text-secondary)]"
                        title={activeDedicated?.name ?? activeIntegrated?.name ?? undefined}
                    >
                        {activeName}
                    </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                    {isDualGpu ? (
                        <SegmentedControl
                            options={gpuOptions}
                            value={selectedGpu}
                            onChange={setSelectedGpu}
                            ariaLabel="Seleccionar gráfica"
                            className="w-[clamp(260px,28vw,440px)]"
                        />
                    ) : (
                        <GpuStatus label="Gráfica única" />
                    )}
                    <GpuStatus
                        label={selectedStatus}
                        live={selectedStatus === "Activa" || selectedStatus === "Escritorio activo"}
                    />
                </div>
            </header>

            {!activeDedicated && !activeIntegrated ? (
                <SurfaceCard className="flex flex-1 items-center justify-center p-8 text-center text-[14px] text-[var(--km-text-secondary)]">
                    No se detectó información de una gráfica en este equipo.
                </SurfaceCard>
            ) : (
                <div className="grid flex-1 grid-cols-12 items-stretch gap-[clamp(1rem,1.8vw,1.75rem)]">
                    <section className="col-span-7 flex min-w-0 flex-col gap-4">
                        {activeIntegrated ? (
                            <SurfaceCard
                                variant="control"
                                interactive
                                className="flex min-h-[420px] flex-1 flex-col gap-4 p-[clamp(1.15rem,1.7vw,1.7rem)]"
                            >
                                <div className="flex shrink-0 items-center justify-between gap-3">
                                    <div className="flex min-w-0 flex-col gap-1">
                                        <span className="text-[15px] font-medium text-[var(--km-text-primary)]">
                                            Frecuencia de la gráfica
                                        </span>
                                        <span className="text-[12.5px] text-[var(--km-text-muted)]">
                                            Lectura directa del controlador DRM
                                        </span>
                                    </div>
                                </div>

                                <div className="flex items-end justify-between gap-4 rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-4">
                                    <div className="flex flex-col gap-1">
                                        <span className="text-[13px] text-[var(--km-text-muted)]">
                                            Frecuencia actual
                                        </span>
                                        <span className="font-mono-num text-[clamp(1.8rem,2.4vw,2.7rem)] leading-none font-medium text-[var(--km-text-heading)]">
                                            {activeIntegrated.powerState === "suspended"
                                                ? "Suspendida"
                                                : integratedFrequency !== null && integratedFrequency !== undefined
                                                  ? `${integratedFrequency} MHz`
                                                  : "Sin lectura"}
                                        </span>
                                    </div>
                                    {integratedMaxFrequency !== null && integratedMaxFrequency !== undefined ? (
                                        <span className="font-mono-num text-[13px] text-[var(--km-text-secondary)]">
                                            Máx. {integratedMaxFrequency} MHz
                                        </span>
                                    ) : null}
                                </div>

                                {integratedFrequencyPercent !== null ? (
                                    <MatteProgressBar value={integratedFrequencyPercent} />
                                ) : null}

                                <div className="flex min-h-[clamp(190px,29vh,340px)] flex-1 flex-col gap-2 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3.5">
                                    <div className="flex shrink-0 items-center justify-between gap-3 text-[13px] text-[var(--km-text-secondary)]">
                                        <span>
                                            {activeIntegrated.powerState === "suspended"
                                                ? "Últimas lecturas"
                                                : formatLiveWindowLabel(
                                                      integratedFreqHistory.length,
                                                      telemetryIntervalMs,
                                                  )}
                                        </span>
                                        <span className="font-mono-num text-[var(--km-text-primary)]">
                                            {integratedFrequency !== null &&
                                            integratedFrequency !== undefined &&
                                            activeIntegrated.powerState !== "suspended"
                                                ? `${integratedFrequency} MHz`
                                                : "Sin lectura"}
                                        </span>
                                    </div>
                                    <div className="min-h-0 flex-1 overflow-hidden">
                                        <SparklineChart
                                            data={integratedFreqHistory}
                                            min={0}
                                            max={integratedMaxFrequency ?? undefined}
                                            unit=" MHz"
                                            sampleIntervalMs={telemetryIntervalMs}
                                            emptyText="El controlador no expone la frecuencia actual."
                                            ariaLabel="Frecuencia de la gráfica integrada en tiempo real"
                                        />
                                    </div>
                                </div>
                            </SurfaceCard>
                        ) : activeDedicated && dedicatedSuspended ? (
                            <SurfaceCard
                                interactive
                                className="flex min-h-[420px] flex-1 flex-col justify-center gap-4 p-[clamp(1.3rem,1.9vw,1.9rem)]"
                            >
                                <div className="flex flex-col gap-2">
                                    <span className="text-[clamp(16px,1.2vw,18px)] font-medium text-[var(--km-text-heading)]">
                                        Lecturas no disponibles
                                    </span>
                                    <p className="max-w-[62ch] text-[14px] leading-relaxed text-[var(--km-text-secondary)]">
                                        El controlador no expone telemetría mientras no hay actividad. No se realizan
                                        consultas que puedan despertar la gráfica dedicada.
                                    </p>
                                </div>
                                <div className="grid grid-cols-3 gap-3">
                                    <div className="rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                        <span className="text-[12.5px] text-[var(--km-text-muted)]">Controlador</span>
                                        <p className="font-mono-num mt-1 truncate text-[14px] font-medium text-[var(--km-text-primary)]">
                                            {activeDedicated.driver}
                                        </p>
                                    </div>
                                </div>
                            </SurfaceCard>
                        ) : activeDedicated ? (
                            <SurfaceCard
                                variant="control"
                                interactive
                                className="flex min-h-[420px] flex-1 flex-col gap-4 p-[clamp(1.15rem,1.7vw,1.7rem)]"
                            >
                                <div className="flex shrink-0 items-center justify-between gap-4">
                                    <div className="flex items-end gap-7">
                                        <div className="flex flex-col gap-1">
                                            <span className="text-[13px] text-[var(--km-text-secondary)]">Uso</span>
                                            <span className="font-mono-num text-[clamp(1.8rem,2.4vw,2.7rem)] leading-none font-medium text-[var(--km-text-heading)]">
                                                {Math.round(activeDedicated.usagePct)}%
                                            </span>
                                        </div>
                                        <div className="flex flex-col gap-1">
                                            <span className="text-[13px] text-[var(--km-text-secondary)]">
                                                Temperatura · {getHumanTempLabel(activeDedicated.tempC)}
                                            </span>
                                            <span className="font-mono-num text-[clamp(1.55rem,2vw,2.2rem)] leading-none font-medium text-[var(--km-text-primary)]">
                                                {Math.round(activeDedicated.tempC)}°C
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <MatteProgressBar value={activeDedicated.usagePct} />

                                <div className="flex min-h-[clamp(190px,29vh,340px)] flex-1 flex-col gap-2 overflow-hidden rounded-[18px] bg-[var(--km-surface-subtle)] px-4 py-3.5">
                                    <div className="flex shrink-0 items-center justify-between gap-3 text-[13px]">
                                        <span className="text-[var(--km-text-secondary)]">
                                            {formatLiveWindowLabel(chartSeries.length, telemetryIntervalMs)}
                                        </span>
                                        <span className="font-mono-num text-[var(--km-text-primary)]">
                                            Pico {chartPeak}
                                            {chartMetric === "temp" ? "°C" : "%"}
                                        </span>
                                        <div className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--km-surface)] p-0.5">
                                            <button
                                                type="button"
                                                onClick={() => setChartMetric("temp")}
                                                className={`rounded-full px-3 py-1 text-[12px] transition-colors ${chartMetric === "temp" ? "km-active-satin" : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"}`}
                                            >
                                                Temp °C
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setChartMetric("usage")}
                                                className={`rounded-full px-3 py-1 text-[12px] transition-colors ${chartMetric === "usage" ? "km-active-satin" : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"}`}
                                            >
                                                Uso %
                                            </button>
                                        </div>
                                    </div>
                                    <div className="min-h-0 flex-1 overflow-hidden">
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
                        ) : null}

                        {activeDedicated ? (
                            <SurfaceCard
                                interactive
                                className="grid shrink-0 grid-cols-12 items-center gap-4 p-[clamp(1.1rem,1.6vw,1.6rem)]"
                            >
                                <div className="col-span-6 flex items-center gap-3.5">
                                    {dedicatedSuspended ? (
                                        <div className="flex h-[68px] w-[68px] shrink-0 items-center justify-center rounded-full bg-[var(--km-surface-subtle)] text-[12px] text-[var(--km-text-muted)]">
                                            Reposo
                                        </div>
                                    ) : (
                                        <VramRing pct={dedicatedVramPercent} />
                                    )}
                                    <div className="flex min-w-0 flex-col gap-1">
                                        <span className="text-[12.5px] text-[var(--km-text-muted)]">
                                            Memoria gráfica
                                        </span>
                                        <span className="font-mono-num truncate text-[14.5px] font-medium text-[var(--km-text-primary)]">
                                            {dedicatedSuspended
                                                ? "No consultada"
                                                : `${formatVramMb(activeDedicated.vramUsedMb)} / ${formatVramMb(activeDedicated.vramTotalMb)}`}
                                        </span>
                                    </div>
                                </div>
                                <div className="col-span-6 grid grid-cols-2 gap-2.5 border-l border-[var(--km-divider)] pl-4">
                                    <div className="rounded-[15px] bg-[var(--km-surface-subtle)] px-3 py-2.5">
                                        <span className="text-[12px] text-[var(--km-text-muted)]">Reloj núcleo</span>
                                        <p className="font-mono-num mt-1 text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                            {dedicatedSuspended ? "En reposo" : `${activeDedicated.coreClockMhz} MHz`}
                                        </p>
                                    </div>
                                    <div className="rounded-[15px] bg-[var(--km-surface-subtle)] px-3 py-2.5">
                                        <span className="text-[12px] text-[var(--km-text-muted)]">Consumo</span>
                                        <p className="font-mono-num mt-1 text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                            {dedicatedSuspended
                                                ? "En reposo"
                                                : `${activeDedicated.powerW.toFixed(1)} W`}
                                        </p>
                                    </div>
                                </div>
                            </SurfaceCard>
                        ) : null}
                    </section>

                    <section className="col-span-5 flex min-w-0 flex-col gap-4">
                        {activeDedicated ? <GpuDetail gpu={activeDedicated} label={activeDedicated.name} /> : null}

                        {activeIntegrated ? (
                            <SurfaceCard
                                interactive
                                className="flex min-h-0 flex-1 flex-col justify-between gap-3.5 p-[clamp(1.05rem,1.55vw,1.55rem)]"
                            >
                                <div className="flex items-center justify-between gap-3">
                                    <span className="text-[15px] font-medium text-[var(--km-text-primary)]">
                                        Datos de la gráfica integrada
                                    </span>
                                </div>
                                <div className="grid grid-cols-2 gap-2.5">
                                    <div className="rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                        <span className="text-[12.5px] text-[var(--km-text-muted)]">Fabricante</span>
                                        <p className="font-mono-num mt-1 text-[14px] font-medium text-[var(--km-text-primary)]">
                                            {activeIntegrated.vendor}
                                        </p>
                                    </div>
                                    <div className="rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                        <span className="text-[12.5px] text-[var(--km-text-muted)]">Controlador</span>
                                        <p className="font-mono-num mt-1 text-[14px] font-medium text-[var(--km-text-primary)]">
                                            {activeIntegrated.driver}
                                        </p>
                                    </div>
                                    <div className="col-span-2 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3">
                                        <span className="text-[12.5px] text-[var(--km-text-muted)]">Topología</span>
                                        <p className="font-mono-num mt-1 text-[14px] font-medium text-[var(--km-text-primary)]">
                                            Integrada · PCI {activeIntegrated.pciAddress}
                                        </p>
                                    </div>
                                </div>
                                <p className="text-[13px] leading-relaxed text-[var(--km-text-secondary)]">
                                    Este controlador no expone aquí temperatura ni uso; la frecuencia y su historial se
                                    muestran en la tarjeta principal.
                                </p>
                            </SurfaceCard>
                        ) : null}

                        {activeDedicated ? (
                            <SurfaceCard
                                interactive
                                className="flex min-h-0 flex-1 flex-col gap-3.5 p-[clamp(1.05rem,1.55vw,1.55rem)]"
                            >
                                <div className="flex items-center justify-between gap-3">
                                    <span className="text-[15px] font-medium text-[var(--km-text-primary)]">
                                        Procesos gráficos
                                    </span>
                                    <GpuStatus
                                        label={
                                            dedicatedSuspended
                                                ? "No consultados"
                                                : `${dedicatedActiveApps.length} ${dedicatedActiveApps.length === 1 ? "proceso" : "procesos"}`
                                        }
                                        live={dedicatedActiveApps.length > 0}
                                    />
                                </div>
                                {dedicatedSuspended ? (
                                    <div className="flex flex-1 items-center rounded-[17px] bg-[var(--km-surface-subtle)] px-4 py-4 text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]">
                                        La telemetría y los procesos no se consultan mientras la gráfica está
                                        suspendida.
                                    </div>
                                ) : dedicatedActiveApps.length > 0 ? (
                                    <div className="matte-scroll flex max-h-[340px] min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
                                        {dedicatedActiveApps.map(app => (
                                            <div
                                                key={app.pid}
                                                title={`${app.name} (PID ${app.pid}) · ${formatGpuAppKind(app.kind)} · ${formatVramMb(app.vramMb)}`}
                                                className="flex items-center justify-between gap-3 rounded-[16px] bg-[var(--km-surface-subtle)] px-3.5 py-3"
                                            >
                                                <div className="flex min-w-0 flex-col gap-1">
                                                    <span className="truncate text-[13.5px] font-medium text-[var(--km-text-primary)]">
                                                        {app.name}
                                                    </span>
                                                    <span className="text-[12px] text-[var(--km-text-muted)]">
                                                        {formatGpuAppKind(app.kind)}
                                                    </span>
                                                </div>
                                                <span className="font-mono-num shrink-0 text-[13px] font-medium text-[var(--km-text-primary)]">
                                                    {app.vramMb > 0 ? formatVramMb(app.vramMb) : "Activa"}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="flex flex-1 items-center rounded-[17px] bg-[var(--km-surface-subtle)] px-4 py-4 text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]">
                                        No hay procesos que estén usando aceleración gráfica en este momento.
                                    </div>
                                )}
                            </SurfaceCard>
                        ) : null}

                        {isDualGpu && activeDedicated && integrated ? (
                            <OtherGpuCard
                                gpu={integrated}
                                kind="integrated"
                                onSelect={() => setSelectedGpu("integrated")}
                            />
                        ) : null}
                        {isDualGpu && activeIntegrated && dedicated ? (
                            <OtherGpuCard
                                gpu={dedicated}
                                kind="dedicated"
                                onSelect={() => setSelectedGpu("dedicated")}
                            />
                        ) : null}
                    </section>
                </div>
            )}
        </ScrollableView>
    );
}
