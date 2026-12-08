import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

interface SparklineChartProps {
    data: number[];
    min?: number;
    max?: number;
    unit?: string;
    sampleIntervalMs?: number;
    sessionPeak?: number | null;
    valueFormatter?: (value: number) => string;
    emptyText?: string;
    showGrid?: boolean;
    showAxes?: boolean;
    className?: string;
    ariaLabel?: string;
}

const DEFAULT_W = 260;
const DEFAULT_H = 74;
const PAD_X = 4;
const PAD_TOP = 6;
const PAD_BOTTOM = 6;
const HISTORY_WINDOW_SAMPLES = 45;
const TEMP_WARM_THRESHOLD_C = 82;

export function formatLiveWindowLabel(sampleCount: number, intervalMs = 2000): string {
    if (sampleCount <= 1) return "Iniciando lectura";
    const windowSec = Math.max(15, Math.round((HISTORY_WINDOW_SAMPLES * intervalMs) / 1000));
    return `En vivo · ~${windowSec}s`;
}

function formatRelativeAgo(stepsAgo: number, sampleIntervalMs: number): string {
    if (stepsAgo <= 0) return "ahora";
    const sec = Math.max(1, Math.round((stepsAgo * sampleIntervalMs) / 1000));
    if (sec < 60) return `hace ${sec}s`;
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem > 0 ? `hace ${mins}m ${rem}s` : `hace ${mins}m`;
}

function formatAxisTick(val: number, unit: string): string {
    const norm = unit.trim().toLowerCase();
    if (norm.includes("rpm")) {
        if (val <= 0) return "0";
        if (val >= 1000) {
            const k = val / 1000;
            const rounded = Math.round(k * 10) / 10;
            return Number.isInteger(rounded) ? `${rounded}k` : `${rounded.toFixed(1)}k`;
        }
        return `${Math.round(val)}`;
    }
    if (norm.includes("°")) {
        return `${Math.round(val)}°`;
    }
    if (norm.includes("%")) {
        return `${Math.round(val)}%`;
    }
    return `${Math.round(val)}${unit.trim()}`;
}

function formatCompactPeak(val: number, unit: string): string {
    const norm = unit.trim().toLowerCase();
    if (norm.includes("rpm")) {
        if (val >= 1000) {
            return `${(val / 1000).toFixed(1)}k`;
        }
        return `${Math.round(val)}`;
    }
    if (norm.includes("°")) {
        return `${Math.round(val)}°`;
    }
    if (norm.includes("%")) {
        return `${Math.round(val)}%`;
    }
    return `${Math.round(val)}${unit.trim()}`;
}

function buildSmoothPath(points: Array<[number, number]>, viewW: number): string {
    if (points.length === 0) return "";
    if (points.length === 1) {
        const [, y] = points[0];
        return `M ${PAD_X} ${y.toFixed(2)} L ${(viewW - PAD_X).toFixed(2)} ${y.toFixed(2)}`;
    }

    let d = `M ${points[0][0].toFixed(2)} ${points[0][1].toFixed(2)}`;
    for (let i = 1; i < points.length; i++) {
        const [x0, y0] = points[i - 1];
        const [x1, y1] = points[i];
        const cx = ((x0 + x1) / 2).toFixed(2);
        d += ` Q ${x0.toFixed(2)} ${y0.toFixed(2)}, ${cx} ${((y0 + y1) / 2).toFixed(2)}`;
    }
    const last = points[points.length - 1];
    d += ` L ${last[0].toFixed(2)} ${last[1].toFixed(2)}`;
    return d;
}

export function SparklineChart({
    data,
    min,
    max,
    unit = "",
    sampleIntervalMs = 2000,
    sessionPeak = null,
    valueFormatter,
    emptyText = "Recopilando muestras…",
    showGrid = true,
    showAxes = true,
    className = "",
    ariaLabel = "Gráfica en tiempo real",
}: SparklineChartProps) {
    const rawId = useId();
    const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
    const gradientId = `km-spark-grad-${safeId}`;
    const glowId = `km-spark-glow-${safeId}`;
    const plotRef = useRef<HTMLDivElement | null>(null);
    const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({
        w: DEFAULT_W,
        h: DEFAULT_H,
    });
    const [hoverIndex, setHoverIndex] = useState<number | null>(null);

    useLayoutEffect(() => {
        const el = plotRef.current;
        if (!el) return;

        const updateSize = (width: number, height: number) => {
            const nextW = Math.max(40, Math.round(width));
            const nextH = Math.max(24, Math.round(height));
            setBoxSize(prev => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));
        };

        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
            updateSize(rect.width, rect.height);
        }

        if (typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver(entries => {
            const entry = entries[0];
            if (!entry) return;
            const { width, height } = entry.contentRect;
            if (width > 0 && height > 0) {
                updateSize(width, height);
            }
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    const viewW = boxSize.w;
    const viewH = boxSize.h;

    const cleanData = data.filter(v => Number.isFinite(v));
    const hasData = cleanData.length > 0;

    const isTempMetric = unit.includes("°");
    const isRpmMetric = unit.toLowerCase().includes("rpm");

    const dataPeak = hasData ? Math.max(...cleanData) : 0;
    const effectivePeak =
        sessionPeak !== null && Number.isFinite(sessionPeak) ? Math.max(sessionPeak, dataPeak) : dataPeak;

    let domainMin = min ?? 0;
    let domainMax = max ?? 100;

    if (hasData) {
        const dataMin = Math.min(...cleanData);
        const topTarget = Math.max(dataPeak, effectivePeak);

        if (min === undefined && max === undefined) {
            const span = Math.max(topTarget - dataMin, 1);
            const pad = span * 0.18;
            domainMin = Math.max(0, dataMin - pad);
            domainMax = topTarget + pad;
        } else if (max === undefined) {
            const floor = min ?? 0;
            const top = Math.max(topTarget, floor + 1);
            domainMin = floor;
            domainMax = top + (top - floor) * 0.15;
        } else if (min === undefined) {
            const ceiling = max;
            const bottom = Math.min(dataMin, ceiling - 1);
            domainMin = Math.max(0, bottom - (ceiling - bottom) * 0.15);
            domainMax = ceiling;
        } else {
            domainMin = min;
            if (topTarget > max) {
                if (isRpmMetric) {
                    domainMax = Math.ceil(topTarget / 1000) * 1000;
                } else if (isTempMetric) {
                    domainMax = Math.ceil(topTarget / 10) * 10;
                } else {
                    domainMax = Math.max(max, topTarget, min + 1);
                }
            } else {
                domainMax = Math.max(max, min + 1);
            }
        }
    }

    const range = Math.max(domainMax - domainMin, 1e-4);
    const usableW = Math.max(1, viewW - PAD_X * 2);
    const usableH = Math.max(1, viewH - PAD_TOP - PAD_BOTTOM);
    const baselineY = viewH - PAD_BOTTOM;

    const valueToY = (val: number) => {
        const norm = Math.max(0, Math.min(1, (val - domainMin) / range));
        return PAD_TOP + (1 - norm) * usableH;
    };

    const points: Array<[number, number]> = cleanData.map((val, idx) => {
        const x = cleanData.length === 1 ? viewW - PAD_X : PAD_X + (idx / (cleanData.length - 1)) * usableW;
        return [x, valueToY(val)];
    });

    const linePath = hasData ? buildSmoothPath(points, viewW) : "";
    const areaPath = hasData
        ? cleanData.length === 1
            ? `${linePath} L ${(viewW - PAD_X).toFixed(2)} ${baselineY.toFixed(2)} L ${PAD_X} ${baselineY.toFixed(2)} Z`
            : `${linePath} L ${points[points.length - 1][0].toFixed(2)} ${baselineY.toFixed(2)} L ${points[0][0].toFixed(2)} ${baselineY.toFixed(2)} Z`
        : "";

    const lastPoint = hasData ? points[points.length - 1] : null;
    const latestVal = hasData ? cleanData[cleanData.length - 1] : null;

    // Tinte ámbar cálido controlado cuando una métrica de temperatura supera 82 °C
    const isWarmThermal =
        isTempMetric && ((latestVal !== null && latestVal > TEMP_WARM_THRESHOLD_C) || dataPeak > TEMP_WARM_THRESHOLD_C);
    const strokeColor = isWarmThermal ? "var(--km-thermal-warm)" : "var(--km-accent)";

    const showPeakReference = hasData && effectivePeak > domainMin && effectivePeak > 0;
    const peakY = showPeakReference ? valueToY(effectivePeak) : null;

    const safeHoverIndex =
        hoverIndex !== null && hasData ? Math.max(0, Math.min(cleanData.length - 1, hoverIndex)) : null;

    const hoveredPoint = safeHoverIndex !== null ? points[safeHoverIndex] : null;
    const hoveredVal = safeHoverIndex !== null ? cleanData[safeHoverIndex] : null;

    const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
        if (!hasData || !plotRef.current) return;
        const rect = plotRef.current.getBoundingClientRect();
        if (rect.width <= 0) return;

        const relX = e.clientX - rect.left;
        if (cleanData.length === 1) {
            setHoverIndex(0);
            return;
        }

        const ratio = Math.max(0, Math.min(1, (relX - PAD_X) / Math.max(1, rect.width - PAD_X * 2)));
        const idx = Math.round(ratio * (cleanData.length - 1));
        setHoverIndex(idx);
    };

    const handleMouseLeave = () => {
        setHoverIndex(null);
    };

    const formattedHoverVal =
        hoveredVal !== null ? (valueFormatter ? valueFormatter(hoveredVal) : `${Math.round(hoveredVal)}${unit}`) : "";

    const hoverTimeLabel =
        safeHoverIndex !== null ? formatRelativeAgo(cleanData.length - 1 - safeHoverIndex, sampleIntervalMs) : "";

    const hoverXPct = hoveredPoint !== null ? (hoveredPoint[0] / viewW) * 100 : 50;
    const hoverYPct = hoveredPoint !== null ? (hoveredPoint[1] / viewH) * 100 : 50;

    const tooltipTransformX = hoverXPct < 22 ? "0%" : hoverXPct > 78 ? "-100%" : "-50%";
    const tooltipLeftPct =
        hoverXPct < 22 ? Math.max(2, hoverXPct) : hoverXPct > 78 ? Math.min(98, hoverXPct) : hoverXPct;

    const windowSec = Math.max(15, Math.round((HISTORY_WINDOW_SAMPLES * sampleIntervalMs) / 1000));
    const midSec = Math.round(windowSec / 2);

    const yTopTick = formatAxisTick(domainMax, unit);
    const yMidTick = formatAxisTick((domainMin + domainMax) / 2, unit);
    const yBotTick = formatAxisTick(domainMin, unit);

    return (
        <div
            className={`flex h-full min-h-0 w-full flex-col overflow-hidden select-none ${className}`}
            role="img"
            aria-label={latestVal !== null ? `${ariaLabel}: ${Math.round(latestVal)}${unit}` : ariaLabel}
        >
            <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
                {/* Eje Y discreto a la izquierda con 3 marcas reales */}
                {showAxes ? (
                    <div
                        aria-hidden="true"
                        style={{
                            paddingTop: `${Math.max(0, PAD_TOP - 4)}px`,
                            paddingBottom: `${Math.max(0, PAD_BOTTOM - 4)}px`,
                        }}
                        className="font-mono-num flex w-[32px] shrink-0 flex-col items-end justify-between pr-1.5 text-[9px] leading-none text-[var(--km-text-faint)] opacity-85"
                    >
                        <span>{yTopTick}</span>
                        <span>{yMidTick}</span>
                        <span>{yBotTick}</span>
                    </div>
                ) : null}

                {/* Lienzo SVG + capa interactiva */}
                <div
                    ref={plotRef}
                    onMouseMove={handleMouseMove}
                    onMouseLeave={handleMouseLeave}
                    className={`relative min-h-[38px] min-w-0 flex-1 overflow-hidden ${
                        hasData ? "cursor-crosshair" : ""
                    }`}
                >
                    <svg
                        viewBox={`0 0 ${viewW} ${viewH}`}
                        preserveAspectRatio="none"
                        className="block h-full w-full overflow-hidden"
                        aria-hidden="true"
                    >
                        <defs>
                            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor={strokeColor} stopOpacity="0.2" />
                                <stop offset="68%" stopColor={strokeColor} stopOpacity="0.035" />
                                <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
                            </linearGradient>
                            <filter id={glowId} x="-10%" y="-30%" width="120%" height="160%">
                                <feGaussianBlur stdDeviation="1.4" result="blur" />
                            </filter>
                        </defs>

                        {showGrid ? (
                            <g stroke="var(--km-divider)" strokeWidth="1" opacity="0.55">
                                <line
                                    x1={PAD_X}
                                    y1={PAD_TOP}
                                    x2={viewW - PAD_X}
                                    y2={PAD_TOP}
                                    vectorEffect="non-scaling-stroke"
                                    strokeDasharray="2 4"
                                />
                                <line
                                    x1={PAD_X}
                                    y1={PAD_TOP + usableH * 0.5}
                                    x2={viewW - PAD_X}
                                    y2={PAD_TOP + usableH * 0.5}
                                    vectorEffect="non-scaling-stroke"
                                    strokeDasharray="2 4"
                                />
                                <line
                                    x1={PAD_X}
                                    y1={baselineY}
                                    x2={viewW - PAD_X}
                                    y2={baselineY}
                                    vectorEffect="non-scaling-stroke"
                                />
                            </g>
                        ) : null}

                        {/* Línea sutil de pico máximo de sesión */}
                        {peakY !== null ? (
                            <line
                                x1={PAD_X}
                                y1={peakY}
                                x2={viewW - PAD_X}
                                y2={peakY}
                                stroke={strokeColor}
                                strokeOpacity="0.28"
                                strokeWidth="1"
                                strokeDasharray="2 3"
                                vectorEffect="non-scaling-stroke"
                            />
                        ) : null}

                        {hasData ? (
                            <>
                                <path d={areaPath} fill={`url(#${gradientId})`} />
                                {/* Resplandor suave tras la línea principal */}
                                <path
                                    d={linePath}
                                    fill="none"
                                    stroke={strokeColor}
                                    strokeOpacity="0.12"
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    filter={`url(#${glowId})`}
                                    vectorEffect="non-scaling-stroke"
                                />
                                {/* Curva principal de precisión */}
                                <path
                                    d={linePath}
                                    fill="none"
                                    stroke={strokeColor}
                                    strokeWidth="1.8"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    vectorEffect="non-scaling-stroke"
                                    style={{ transition: "stroke 280ms cubic-bezier(0.22, 1, 0.36, 1)" }}
                                />
                            </>
                        ) : null}
                    </svg>

                    {/* Etiqueta discreta de pico máximo de sesión */}
                    {showPeakReference && peakY !== null && hoveredPoint === null ? (
                        <span
                            aria-hidden="true"
                            style={{
                                top: `${Math.max(1, Math.min(viewH - 16, peakY - 7))}px`,
                                color: strokeColor,
                            }}
                            className="font-mono-num pointer-events-none absolute right-1.5 rounded-full bg-[var(--km-surface)] px-1.5 py-[1px] text-[8.5px] leading-tight opacity-85"
                        >
                            Máx {formatCompactPeak(effectivePeak, unit)}
                        </span>
                    ) : null}

                    {/* Punto en vivo con pulso radial suave cuando no se está inspeccionando */}
                    {lastPoint && hoveredPoint === null ? (
                        <>
                            <span
                                aria-hidden="true"
                                style={{
                                    left: `${(lastPoint[0] / viewW) * 100}%`,
                                    top: `${(lastPoint[1] / viewH) * 100}%`,
                                    borderColor: strokeColor,
                                }}
                                className="km-live-pulse pointer-events-none absolute h-[8px] w-[8px] rounded-full border-[1.5px]"
                            />
                            <span
                                aria-hidden="true"
                                style={{
                                    left: `${(lastPoint[0] / viewW) * 100}%`,
                                    top: `${(lastPoint[1] / viewH) * 100}%`,
                                    backgroundColor: strokeColor,
                                    boxShadow: `0 0 8px color-mix(in srgb, ${strokeColor} 55%, transparent)`,
                                }}
                                className="pointer-events-none absolute h-[6px] w-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors duration-300"
                            />
                        </>
                    ) : null}

                    {/* Inspección interactiva al pasar el ratón */}
                    {hoveredPoint !== null ? (
                        <>
                            <span
                                aria-hidden="true"
                                style={{
                                    left: `${hoverXPct}%`,
                                    top: `${PAD_TOP}px`,
                                    bottom: `${PAD_BOTTOM}px`,
                                    backgroundColor: strokeColor,
                                    opacity: 0.34,
                                }}
                                className="pointer-events-none absolute w-px -translate-x-1/2"
                            />

                            <span
                                aria-hidden="true"
                                style={{
                                    left: `${hoverXPct}%`,
                                    top: `${hoverYPct}%`,
                                    backgroundColor: strokeColor,
                                    boxShadow: "0 0 0 2.5px var(--km-surface-subtle), 0 0 0 4px var(--km-border-hover)",
                                }}
                                className="pointer-events-none absolute z-10 h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full"
                            />

                            <div
                                aria-hidden="true"
                                style={{
                                    left: `${tooltipLeftPct}%`,
                                    top: hoverYPct < 38 ? undefined : "2px",
                                    bottom: hoverYPct < 38 ? "4px" : undefined,
                                    transform: `translateX(${tooltipTransformX})`,
                                    backgroundColor: "var(--km-overlay-card)",
                                    boxShadow: "var(--km-overlay-shadow)",
                                }}
                                className="matte-surface pointer-events-none absolute z-20 flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] whitespace-nowrap"
                            >
                                <span className="font-mono-num font-medium text-[var(--km-text-primary)]">
                                    {formattedHoverVal}
                                </span>
                                <span className="text-[var(--km-text-faint)]">·</span>
                                <span className="text-[var(--km-text-muted)]">{hoverTimeLabel}</span>
                            </div>
                        </>
                    ) : null}

                    {!hasData ? (
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                            <span className="text-[11px] text-[var(--km-text-faint)]">{emptyText}</span>
                        </div>
                    ) : null}
                </div>
            </div>

            {/* Eje X temporal reservado dentro de la caja de la gráfica */}
            {showAxes ? (
                <div
                    aria-hidden="true"
                    className="font-mono-num flex h-[14px] shrink-0 items-end justify-between pl-[34px] pr-1 text-[9px] leading-none text-[var(--km-text-faint)] opacity-80"
                >
                    <span>-{windowSec}s</span>
                    <span>-{midSec}s</span>
                    <span>Ahora</span>
                </div>
            ) : null}
        </div>
    );
}
