import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type PointerEvent as ReactPointerEvent,
} from "react";
import {
    clampCurvePointsToMin,
    DEFAULT_FAN_CURVE_CONFIG,
    evaluateFanCurveTarget,
    FAN_CURVE_PRESETS,
} from "../../hooks/useFanArbiter";
import { useI18n } from "../../i18n";
import type {
    FanArbiterSnapshot,
    FanCurveConfig,
    FanCurveEvaluation,
    FanCurvePoint,
    FanCurvePresetId,
    FanModeId,
    SystemMetrics,
    SystemProfile,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";

interface FansSectionProps {
    metrics: SystemMetrics;
    profile: SystemProfile | null;
    arbiter: FanArbiterSnapshot | null;
    arbiterBusy: boolean;
    onSetFanArbiterMode: (mode: FanModeId, percent?: number, noticeLabel?: string) => Promise<void>;
    onSaveFanCurveConfig: (config: FanCurveConfig, activateCurve?: boolean) => Promise<void>;
    onPreviewFanSpeed: (percent: number, durationSecs?: number) => Promise<FanArbiterSnapshot>;
    onCancelFanPreview: () => Promise<FanArbiterSnapshot | null>;
    onOpenMyDevice: () => void;
    onHardwareNotice: (message: string | null) => void;
}

const CHART_W = 820;
const CHART_H = 356;
const PAD_L = 54;
const PAD_R = 24;
const PAD_T = 28;
const PAD_B = 40;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;

const MIN_TEMP = 30;
const MAX_TEMP = 100;
const MIN_PCT = 20;
const MAX_PCT = 100;

const X_TICKS = [30, 40, 50, 60, 70, 80, 90, 100];
const Y_TICKS = [20, 40, 60, 80, 100];
const MORPH_DURATION_MS = 240;

function prefersReducedMotionNow(): boolean {
    if (typeof window === "undefined") return true;
    if (document.documentElement.classList.contains("reduce-motion")) return true;
    if (document.documentElement.classList.contains("km-window-hidden")) {
        return true;
    }
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function resampleCurvePoints(fromPts: FanCurvePoint[], targetCount: number): FanCurvePoint[] {
    if (targetCount <= 0 || fromPts.length === 0) return [];
    if (fromPts.length === targetCount) {
        return fromPts.map(p => ({ tempC: p.tempC, fanPct: p.fanPct }));
    }
    if (targetCount === 1) {
        return [{ tempC: fromPts[0].tempC, fanPct: fromPts[0].fanPct }];
    }
    const out: FanCurvePoint[] = [];
    for (let i = 0; i < targetCount; i++) {
        const u = i / (targetCount - 1);
        const pos = u * (fromPts.length - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(fromPts.length - 1, Math.ceil(pos));
        const frac = pos - lo;
        out.push({
            tempC: fromPts[lo].tempC + (fromPts[hi].tempC - fromPts[lo].tempC) * frac,
            fanPct: fromPts[lo].fanPct + (fromPts[hi].fanPct - fromPts[lo].fanPct) * frac,
        });
    }
    return out;
}

function thermalColorForTemp(tempC: number): string {
    if (tempC >= 85) return "var(--km-thermal-hot)";
    if (tempC >= 70) return "var(--km-thermal-warm)";
    return "var(--km-accent)";
}

function computeUpdatedCurvePoints(
    prevPoints: FanCurvePoint[],
    index: number,
    rawTemp: number,
    rawPct: number,
    minPct: number,
): FanCurvePoint[] {
    const pts = prevPoints.map(p => ({ ...p }));
    if (index < 0 || index >= pts.length) return pts;

    const minT = index === 0 ? 32 : pts[index - 1].tempC + 4;
    const maxT = index === pts.length - 1 ? 96 : pts[index + 1].tempC - 4;
    const nextTemp = Math.max(minT, Math.min(maxT, Math.round(rawTemp)));
    const nextPct = Math.max(minPct, Math.min(MAX_PCT, Math.round(rawPct)));

    pts[index] = { tempC: nextTemp, fanPct: nextPct };

    for (let i = index - 1; i >= 0; i--) {
        if (pts[i].fanPct > pts[i + 1].fanPct) {
            pts[i].fanPct = pts[i + 1].fanPct;
        }
    }
    for (let i = index + 1; i < pts.length; i++) {
        if (pts[i].fanPct < pts[i - 1].fanPct) {
            pts[i].fanPct = pts[i - 1].fanPct;
        }
    }
    return pts;
}

function tempToX(tempC: number): number {
    const clamped = Math.max(MIN_TEMP, Math.min(MAX_TEMP, tempC));
    return PAD_L + ((clamped - MIN_TEMP) / (MAX_TEMP - MIN_TEMP)) * PLOT_W;
}

function pctToY(pct: number): number {
    const clamped = Math.max(MIN_PCT, Math.min(MAX_PCT, pct));
    return PAD_T + ((MAX_PCT - clamped) / (MAX_PCT - MIN_PCT)) * PLOT_H;
}

function xToTemp(x: number): number {
    const ratio = Math.max(0, Math.min(1, (x - PAD_L) / PLOT_W));
    return Math.round(MIN_TEMP + ratio * (MAX_TEMP - MIN_TEMP));
}

function yToPct(y: number): number {
    const ratio = Math.max(0, Math.min(1, (y - PAD_T) / PLOT_H));
    return Math.round(MAX_PCT - ratio * (MAX_PCT - MIN_PCT));
}

function cloneCurve(cfg: FanCurveConfig): FanCurveConfig {
    return {
        preset: cfg.preset,
        points: cfg.points.map(p => ({ tempC: p.tempC, fanPct: p.fanPct })),
        hysteresisC: cfg.hysteresisC,
        smoothingSecs: cfg.smoothingSecs,
    };
}

function curvesEqual(a: FanCurveConfig, b: FanCurveConfig): boolean {
    if (a.preset !== b.preset || a.points.length !== b.points.length) {
        return false;
    }
    for (let i = 0; i < a.points.length; i++) {
        if (a.points[i].tempC !== b.points[i].tempC || a.points[i].fanPct !== b.points[i].fanPct) {
            return false;
        }
    }
    return true;
}

function formatRpm(rpm: number, locale: string): string {
    if (!Number.isFinite(rpm) || rpm <= 0) return "—";
    return `${Math.round(rpm).toLocaleString(locale)} RPM`;
}

export function FansSection({
    metrics,
    profile,
    arbiter,
    arbiterBusy,
    onSetFanArbiterMode,
    onSaveFanCurveConfig,
    onPreviewFanSpeed,
    onCancelFanPreview,
    onOpenMyDevice,
    onHardwareNotice,
}: FansSectionProps) {
    const { lang, locale, t } = useI18n();
    const hw = metrics.hardware;

    const curvePresetOptions: SegmentedOption<Exclude<FanCurvePresetId, "personalizada">>[] = [
        {
            id: "silenciosa",
            label: t("fansSettings.presetQuiet"),
            title: t("fansSettings.presetQuietTip"),
        },
        {
            id: "equilibrada",
            label: t("fansSettings.presetBalanced"),
            title: t("fansSettings.presetBalancedTip"),
        },
        {
            id: "gaming",
            label: t("fansSettings.presetGaming"),
            title: t("fansSettings.presetGamingTip"),
        },
    ];

    const yIntensityBands = [
        {
            id: "silent",
            label: t("fansSettings.bandSilent"),
            fromPct: 20,
            toPct: 40,
            fill: "var(--km-accent)",
            fillOpacity: 0.025,
            labelColor: "var(--km-text-muted)",
        },
        {
            id: "normal",
            label: t("fansSettings.bandNormal"),
            fromPct: 40,
            toPct: 68,
            fill: "var(--km-accent)",
            fillOpacity: 0.05,
            labelColor: "var(--km-text-muted)",
        },
        {
            id: "strong",
            label: t("fansSettings.bandStrong"),
            fromPct: 68,
            toPct: 88,
            fill: "var(--km-thermal-warm)",
            fillOpacity: 0.055,
            labelColor: "var(--km-thermal-warm)",
        },
        {
            id: "max",
            label: t("fansSettings.bandMax"),
            fromPct: 88,
            toPct: 100,
            fill: "var(--km-thermal-hot)",
            fillOpacity: 0.065,
            labelColor: "var(--km-thermal-hot)",
        },
    ];
    const canControlFans =
        arbiter?.writable ??
        hw.fanControlWritable ??
        ((profile?.capabilities.fanControl ?? hw.nitroSenseAvailable) && hw.helperInstalled);

    const effectiveMinPct = Math.max(MIN_PCT, arbiter?.minFanPct ?? hw.minFanPct ?? MIN_PCT);
    const savedCurve = useMemo<FanCurveConfig>(() => {
        const raw = arbiter?.curve ?? DEFAULT_FAN_CURVE_CONFIG;
        return {
            ...raw,
            points: clampCurvePointsToMin(raw.points, effectiveMinPct),
        };
    }, [arbiter?.curve, effectiveMinPct]);
    const [draftCurve, setDraftCurve] = useState<FanCurveConfig>(() => cloneCurve(savedCurve));
    const draftCurveRef = useRef<FanCurveConfig>(draftCurve);
    draftCurveRef.current = draftCurve;
    const [renderedPoints, setRenderedPoints] = useState<FanCurvePoint[]>(() =>
        savedCurve.points.map(p => ({ tempC: p.tempC, fanPct: p.fanPct })),
    );
    const renderedPointsRef = useRef<FanCurvePoint[]>(renderedPoints);
    renderedPointsRef.current = renderedPoints;
    const morphRafRef = useRef<number | null>(null);
    const [dirty, setDirty] = useState(false);
    const [applyingCurve, setApplyingCurve] = useState(false);
    const [optimisticCurveActive, setOptimisticCurveActive] = useState<boolean | null>(null);
    const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
    const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
    const [selectedIdx, setSelectedIdx] = useState<number>(1);
    const [guideOpen, setGuideOpen] = useState(false);

    // Estado de audición «Probar 5 s»
    const [previewSecsLeft, setPreviewSecsLeft] = useState<number>(0);
    const [previewBusy, setPreviewBusy] = useState(false);
    const previewActiveRef = useRef(false);
    previewActiveRef.current = previewSecsLeft > 0;
    const previewTimerRef = useRef<number | null>(null);
    const svgRef = useRef<SVGSVGElement | null>(null);
    const guideWrapRef = useRef<HTMLDivElement | null>(null);
    const savingInFlightRef = useRef(false);

    const cancelCurveMorph = useCallback(() => {
        if (morphRafRef.current !== null) {
            window.cancelAnimationFrame(morphRafRef.current);
            morphRafRef.current = null;
        }
    }, []);

    const syncRenderedPointsImmediate = useCallback(
        (pts: FanCurvePoint[]) => {
            cancelCurveMorph();
            const copy = pts.map(p => ({ tempC: p.tempC, fanPct: p.fanPct }));
            renderedPointsRef.current = copy;
            setRenderedPoints(copy);
        },
        [cancelCurveMorph],
    );

    // Morfing de un solo disparo (~240ms, ease-out cúbico) al cambiar de preajuste o restablecer;
    // se detiene por completo al asentarse (0% CPU en reposo) y se cancela al arrastrar o desmontar.
    const morphRenderedPointsTo = useCallback(
        (targetPoints: FanCurvePoint[]) => {
            cancelCurveMorph();
            const targetCopy = targetPoints.map(p => ({
                tempC: p.tempC,
                fanPct: p.fanPct,
            }));
            if (targetCopy.length === 0 || prefersReducedMotionNow()) {
                renderedPointsRef.current = targetCopy;
                setRenderedPoints(targetCopy);
                return;
            }

            const startPoints = resampleCurvePoints(renderedPointsRef.current, targetCopy.length);
            if (startPoints.length !== targetCopy.length) {
                renderedPointsRef.current = targetCopy;
                setRenderedPoints(targetCopy);
                return;
            }

            const alreadySettled = startPoints.every(
                (p, i) =>
                    Math.abs(p.tempC - targetCopy[i].tempC) < 0.05 && Math.abs(p.fanPct - targetCopy[i].fanPct) < 0.05,
            );
            if (alreadySettled) {
                renderedPointsRef.current = targetCopy;
                setRenderedPoints(targetCopy);
                return;
            }

            const startedAt = performance.now();
            const step = (now: number) => {
                const progress = Math.min(1, (now - startedAt) / MORPH_DURATION_MS);
                const eased = 1 - Math.pow(1 - progress, 3);
                if (progress >= 1) {
                    morphRafRef.current = null;
                    renderedPointsRef.current = targetCopy;
                    setRenderedPoints(targetCopy);
                    return;
                }
                const framePoints = startPoints.map((from, i) => ({
                    tempC: from.tempC + (targetCopy[i].tempC - from.tempC) * eased,
                    fanPct: from.fanPct + (targetCopy[i].fanPct - from.fanPct) * eased,
                }));
                renderedPointsRef.current = framePoints;
                setRenderedPoints(framePoints);
                morphRafRef.current = window.requestAnimationFrame(step);
            };

            morphRafRef.current = window.requestAnimationFrame(step);
        },
        [cancelCurveMorph],
    );

    useEffect(() => {
        if (
            !dirty &&
            !savingInFlightRef.current &&
            !curvesEqual(draftCurveRef.current, savedCurve)
        ) {
            const cloned = cloneCurve(savedCurve);
            setDraftCurve(cloned);
            syncRenderedPointsImmediate(cloned.points);
        }
    }, [savedCurve, dirty, syncRenderedPointsImmediate]);

    // Cierra el popover flotante «¿Cómo funciona?» al pulsar fuera o Esc
    useEffect(() => {
        if (!guideOpen) return;
        const handleOutside = (e: globalThis.MouseEvent) => {
            if (guideWrapRef.current && !guideWrapRef.current.contains(e.target as Node)) {
                setGuideOpen(false);
            }
        };
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                setGuideOpen(false);
            }
        };
        window.addEventListener("mousedown", handleOutside);
        window.addEventListener("keydown", handleEsc, true);
        return () => {
            window.removeEventListener("mousedown", handleOutside);
            window.removeEventListener("keydown", handleEsc, true);
        };
    }, [guideOpen]);

    // Al cambiar de pestaña o desmontar, cancela cualquier prueba de 5 s y rAF de morfing activos
    useEffect(() => {
        return () => {
            cancelCurveMorph();
            if (previewTimerRef.current !== null) {
                window.clearInterval(previewTimerRef.current);
                previewTimerRef.current = null;
            }
            if (previewActiveRef.current) {
                void onCancelFanPreview();
            }
        };
    }, [cancelCurveMorph, onCancelFanPreview]);

    const backendCurveActive = (arbiter?.mode ?? hw.fanMode) === "curve" && !hw.maxFan;
    const isCurveActive = optimisticCurveActive !== null ? optimisticCurveActive : backendCurveActive;

    const hasUnsavedChanges = useMemo(() => !curvesEqual(draftCurve, savedCurve), [draftCurve, savedCurve]);

    // Telemetría viva
    const dgpu = metrics.gpuDetail.dedicated;
    const dgpuActive = Boolean(dgpu && !metrics.dgpuSuspended && dgpu.powerState !== "suspended");
    const cpuTemp = Math.round(metrics.cpuTempC);
    const gpuTemp = dgpuActive ? Math.round(metrics.gpuTempC) : 0;
    const effectiveTempC = Math.max(cpuTemp, gpuTemp);
    const maxRpm = metrics.fansRpm.length > 0 ? Math.round(Math.max(...metrics.fansRpm)) : 0;

    // Evaluación única autoritativa del backend (cero matemática duplicada en el frontend)
    const [backendDraftEval, setBackendDraftEval] = useState<FanCurveEvaluation | null>(null);
    const useLiveArbiterTarget =
        isCurveActive &&
        !hasUnsavedChanges &&
        !arbiter?.previewActive &&
        typeof arbiter?.targetPct === "number" &&
        arbiter.targetPct > 0;

    useEffect(() => {
        if (useLiveArbiterTarget) return;
        let cancelled = false;
        void evaluateFanCurveTarget(draftCurve.points, effectiveTempC || 50).then(res => {
            if (!cancelled && res) {
                setBackendDraftEval(res);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [draftCurve.points, effectiveTempC, useLiveArbiterTarget]);

    const curveAskPct = useLiveArbiterTarget
        ? arbiter.targetPct
        : (backendDraftEval?.targetPct ??
          (arbiter?.targetPct && arbiter.targetPct > 0 ? arbiter.targetPct : effectiveMinPct));

    const safeSelectedIdx = Math.max(0, Math.min(draftCurve.points.length - 1, selectedIdx));
    const selectedPoint = draftCurve.points[safeSelectedIdx] ?? {
        tempC: 62,
        fanPct: Math.max(32, effectiveMinPct),
    };

    const selectedMinTemp = safeSelectedIdx === 0 ? 32 : draftCurve.points[safeSelectedIdx - 1].tempC + 4;
    const selectedMaxTemp =
        safeSelectedIdx === draftCurve.points.length - 1 ? 96 : draftCurve.points[safeSelectedIdx + 1].tempC - 4;

    const updatePointAt = useCallback(
        (index: number, rawTemp: number, rawPct: number) => {
            const nextPts = computeUpdatedCurvePoints(
                draftCurveRef.current.points,
                index,
                rawTemp,
                rawPct,
                effectiveMinPct,
            );
            syncRenderedPointsImmediate(nextPts);
            setDraftCurve(prev => ({
                ...prev,
                preset: "personalizada",
                points: nextPts,
            }));
            setDirty(true);
        },
        [effectiveMinPct, syncRenderedPointsImmediate],
    );

    const clientToSvgCoords = useCallback((clientX: number, clientY: number) => {
        const svg = svgRef.current;
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const x = ((clientX - rect.left) / rect.width) * CHART_W;
        const y = ((clientY - rect.top) / rect.height) * CHART_H;
        return { x, y };
    }, []);

    const handleNodePointerDown = (idx: number, e: ReactPointerEvent<SVGCircleElement>) => {
        if (!canControlFans || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        syncRenderedPointsImmediate(draftCurveRef.current.points);
        e.currentTarget.setPointerCapture(e.pointerId);
        setSelectedIdx(idx);
        setDraggingIdx(idx);
        setHoveredIdx(idx);
    };

    const handleNodePointerMove = (idx: number, e: ReactPointerEvent<SVGCircleElement>) => {
        if (draggingIdx !== idx) return;
        const coords = clientToSvgCoords(e.clientX, e.clientY);
        if (!coords) return;
        updatePointAt(idx, xToTemp(coords.x), yToPct(coords.y));
    };

    const handleNodePointerUp = (idx: number, e: ReactPointerEvent<SVGCircleElement>) => {
        if (draggingIdx !== idx) return;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        setDraggingIdx(null);
    };

    const handleNodeKeyDown = (idx: number, e: ReactKeyboardEvent<SVGCircleElement>) => {
        if (!canControlFans) return;
        const pt = draftCurve.points[idx];
        if (!pt) return;
        setSelectedIdx(idx);
        if (e.key === "ArrowUp") {
            e.preventDefault();
            updatePointAt(idx, pt.tempC, pt.fanPct + 2);
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            updatePointAt(idx, pt.tempC, pt.fanPct - 2);
        } else if (e.key === "ArrowRight") {
            e.preventDefault();
            updatePointAt(idx, pt.tempC + 1, pt.fanPct);
        } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            updatePointAt(idx, pt.tempC - 1, pt.fanPct);
        }
    };

    const stopPreviewCountdown = useCallback(() => {
        if (previewTimerRef.current !== null) {
            window.clearInterval(previewTimerRef.current);
            previewTimerRef.current = null;
        }
        setPreviewSecsLeft(0);
    }, []);

    // Si la curva está activa, cambiar a Silenciosa/Equilibrada/Gaming aplica de forma atómica sin soltar el interruptor
    const handleSelectCurvePreset = async (preset: Exclude<FanCurvePresetId, "personalizada">) => {
        if (applyingCurve || savingInFlightRef.current) return;
        const nextCurve: FanCurveConfig = {
            preset,
            points: clampCurvePointsToMin(FAN_CURVE_PRESETS[preset], effectiveMinPct),
            hysteresisC: 5,
            smoothingSecs: 7,
        };
        setDraftCurve(nextCurve);
        morphRenderedPointsTo(nextCurve.points);
        setSelectedIdx(curr => Math.min(curr, nextCurve.points.length - 1));

        if (canControlFans && isCurveActive) {
            stopPreviewCountdown();
            savingInFlightRef.current = true;
            setApplyingCurve(true);
            setOptimisticCurveActive(true);
            setDirty(true);
            try {
                await onSaveFanCurveConfig(nextCurve, true);
                setDirty(false);
            } finally {
                savingInFlightRef.current = false;
                setApplyingCurve(false);
                setOptimisticCurveActive(null);
            }
            return;
        }

        setDirty(true);
    };

    const handleResetCurve = async () => {
        if (applyingCurve || savingInFlightRef.current) return;
        const defaultCopy: FanCurveConfig = {
            ...cloneCurve(DEFAULT_FAN_CURVE_CONFIG),
            points: clampCurvePointsToMin(DEFAULT_FAN_CURVE_CONFIG.points, effectiveMinPct),
        };
        setDraftCurve(defaultCopy);
        morphRenderedPointsTo(defaultCopy.points);
        setSelectedIdx(curr => Math.min(curr, defaultCopy.points.length - 1));

        if (canControlFans && isCurveActive) {
            stopPreviewCountdown();
            savingInFlightRef.current = true;
            setApplyingCurve(true);
            setOptimisticCurveActive(true);
            setDirty(true);
            try {
                await onSaveFanCurveConfig(defaultCopy, true);
                setDirty(false);
            } finally {
                savingInFlightRef.current = false;
                setApplyingCurve(false);
                setOptimisticCurveActive(null);
            }
            return;
        }

        setDirty(true);
    };

    const handleToggleUseCurve = async () => {
        if (!canControlFans || arbiterBusy || applyingCurve || savingInFlightRef.current) {
            return;
        }
        stopPreviewCountdown();
        savingInFlightRef.current = true;
        setApplyingCurve(true);
        const nextActive = !isCurveActive;
        setOptimisticCurveActive(nextActive);
        try {
            if (!nextActive) {
                await onSetFanArbiterMode("auto", undefined, t("fansSettings.fansAutoNotice"));
            } else {
                await onSaveFanCurveConfig({ ...draftCurve, hysteresisC: 5, smoothingSecs: 7 }, true);
                setDirty(false);
            }
        } finally {
            savingInFlightRef.current = false;
            setApplyingCurve(false);
            setOptimisticCurveActive(null);
        }
    };

    const handleApplyCurveChanges = async () => {
        if (!canControlFans || arbiterBusy || applyingCurve || savingInFlightRef.current) {
            return;
        }
        stopPreviewCountdown();
        savingInFlightRef.current = true;
        setApplyingCurve(true);
        setOptimisticCurveActive(true);
        try {
            await onSaveFanCurveConfig({ ...draftCurve, hysteresisC: 5, smoothingSecs: 7 }, true);
            setDirty(false);
        } finally {
            savingInFlightRef.current = false;
            setApplyingCurve(false);
            setOptimisticCurveActive(null);
        }
    };

    const handleTogglePreview5s = async () => {
        if (!canControlFans || previewBusy) return;
        if (previewSecsLeft > 0) {
            stopPreviewCountdown();
            setPreviewBusy(true);
            try {
                await onCancelFanPreview();
            } finally {
                setPreviewBusy(false);
            }
            return;
        }

        setPreviewBusy(true);
        try {
            await onPreviewFanSpeed(selectedPoint.fanPct, 5);
            setPreviewSecsLeft(5);
            if (previewTimerRef.current !== null) {
                window.clearInterval(previewTimerRef.current);
            }
            previewTimerRef.current = window.setInterval(() => {
                setPreviewSecsLeft(prev => {
                    if (prev <= 1) {
                        if (previewTimerRef.current !== null) {
                            window.clearInterval(previewTimerRef.current);
                            previewTimerRef.current = null;
                        }
                        return 0;
                    }
                    return prev - 1;
                });
            }, 1000);
        } catch (err) {
            stopPreviewCountdown();
            onHardwareNotice(formatInvokeError(err, lang));
        } finally {
            setPreviewBusy(false);
        }
    };

    const { linePath, areaPath } = useMemo(() => {
        const pts = renderedPoints;
        if (pts.length === 0) return { linePath: "", areaPath: "" };
        const first = pts[0];
        const last = pts[pts.length - 1];
        const coords: [number, number][] = [
            [tempToX(MIN_TEMP), pctToY(first.fanPct)],
            ...pts.map((p): [number, number] => [tempToX(p.tempC), pctToY(p.fanPct)]),
            [tempToX(MAX_TEMP), pctToY(last.fanPct)],
        ];

        const line = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");

        const baseY = pctToY(MIN_PCT);
        const area = `${line} L ${tempToX(MAX_TEMP).toFixed(1)} ${baseY.toFixed(1)} L ${tempToX(MIN_TEMP).toFixed(1)} ${baseY.toFixed(1)} Z`;

        return { linePath: line, areaPath: area };
    }, [renderedPoints]);

    const activeTooltipIdx = draggingIdx ?? hoveredIdx;
    const activeTooltipPt = activeTooltipIdx !== null ? draftCurve.points[activeTooltipIdx] : null;
    const activeTooltipRenderPt =
        activeTooltipIdx !== null ? (renderedPoints[activeTooltipIdx] ?? activeTooltipPt) : null;

    const liveDisplayTemp = effectiveTempC > 0 ? effectiveTempC : 0;
    const liveCurvePct = curveAskPct;
    const liveX = tempToX(liveDisplayTemp > 0 ? liveDisplayTemp : 45);
    const liveY = pctToY(liveCurvePct);
    const hardwareMinY = pctToY(effectiveMinPct);
    const liveThermalColor = thermalColorForTemp(liveDisplayTemp || 45);
    const livePillW = 92;
    const livePillH = 24;
    const livePillCx = Math.max(PAD_L + livePillW / 2 + 4, Math.min(CHART_W - PAD_R - livePillW / 2 - 4, liveX));
    const livePillRawY = liveY > PAD_T + livePillH + 18 ? liveY - livePillH - 12 : liveY + 14;
    const livePillTop = Math.max(PAD_T + 4, Math.min(CHART_H - PAD_B - livePillH - 4, livePillRawY));
    const safetyZoneX = tempToX(85);
    const safetyZoneW = tempToX(MAX_TEMP) - safetyZoneX;

    const needsHelperInstall = hw.nitroSenseAvailable && !hw.helperInstalled;

    return (
        <div className="flex flex-col gap-4">
            {!canControlFans ? (
                <div className="km-glass-card flex flex-wrap items-center justify-between gap-3 p-4.5">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-[14.5px] font-semibold text-[var(--km-text-heading)]">
                            {needsHelperInstall ? t("fansSettings.helperTitle") : t("fansSettings.readOnlyTitle")}
                        </span>
                        <span className="text-[13px] text-[var(--km-text-secondary)]">
                            {needsHelperInstall ? t("fansSettings.helperDesc") : t("fansSettings.readOnlyDesc")}
                        </span>
                    </div>
                    {needsHelperInstall ? (
                        <button
                            type="button"
                            onClick={onOpenMyDevice}
                            className="km-active-pill matte-press-sm shrink-0 cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-semibold whitespace-nowrap"
                        >
                            {t("fansSettings.goToMyDevice")}
                        </button>
                    ) : null}
                </div>
            ) : null}

            {/* Composición vertical protagonista de ancho completo */}
            <div className="km-glass-card relative flex min-w-0 flex-col gap-3.5 p-5">
                {/* Barra superior: interruptor Usar mi curva + preajustes en línea + botón flotante ¿Cómo funciona? */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                        <button
                            type="button"
                            role="switch"
                            aria-checked={isCurveActive}
                            disabled={!canControlFans || arbiterBusy || applyingCurve}
                            title={t("fansSettings.useCurveTip")}
                            onClick={() => void handleToggleUseCurve()}
                            className="km-switch-row matte-press-sm flex h-9.5 cursor-pointer items-center gap-3 rounded-full px-3.5 text-[13.5px] font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45"
                        >
                            <span>{t("fansSettings.useCurve")}</span>
                            <span
                                className={`relative inline-flex h-[19px] w-[34px] shrink-0 items-center rounded-full p-[2px] transition-colors ${
                                    isCurveActive ? "bg-[var(--km-accent)]" : "bg-[var(--km-track)]"
                                }`}
                            >
                                <span
                                    className={`h-[15px] w-[15px] rounded-full shadow-xs transition-transform duration-180 ${
                                        isCurveActive
                                            ? "translate-x-[15px] bg-[var(--km-accent-fg)]"
                                            : "translate-x-0 bg-[var(--km-switch-knob-off)]"
                                    }`}
                                />
                            </span>
                        </button>

                        <SegmentedControl
                            size="sm"
                            ariaLabel={t("fansSettings.presetAria")}
                            disabled={!canControlFans || applyingCurve}
                            options={curvePresetOptions}
                            value={draftCurve.preset === "personalizada" ? null : draftCurve.preset}
                            onChange={preset => void handleSelectCurvePreset(preset)}
                            className="min-w-[270px]"
                        />
                    </div>

                    <div ref={guideWrapRef} className="relative flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setGuideOpen(prev => !prev)}
                            aria-expanded={guideOpen}
                            aria-haspopup="dialog"
                            className={`matte-press-sm shrink-0 cursor-pointer rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                                guideOpen
                                    ? "km-active-pill"
                                    : "km-chip border-[var(--km-border-soft)] text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                            }`}
                        >
                            {t("fansSettings.howItWorks")}
                        </button>

                        {/* Hoja flotante sobre el panel: jamás empuja ni encoge la gráfica */}
                        {guideOpen ? (
                            <div
                                role="dialog"
                                aria-label={t("fansSettings.guideAria")}
                                className="km-floating-menu animate-overlay-in absolute top-[calc(100%+10px)] right-0 z-30 flex w-[min(370px,calc(100vw-80px))] flex-col gap-2.5 rounded-[18px] p-4 text-[12.5px] leading-relaxed text-[var(--km-text-secondary)]"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                                        {t("fansSettings.guideTitle")}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setGuideOpen(false)}
                                        aria-label={t("fansSettings.closeGuide")}
                                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                                    >
                                        ×
                                    </button>
                                </div>
                                <p className="m-0">
                                    <strong className="font-semibold text-[var(--km-text-heading)]">
                                        {t("fansSettings.guideRaiseBold")}
                                    </strong>{" "}
                                    {t("fansSettings.guideRaiseRest")}{" "}
                                    <strong className="font-semibold text-[var(--km-text-heading)]">
                                        {t("fansSettings.guideLowerBold")}
                                    </strong>{" "}
                                    {t("fansSettings.guideLowerRest")}
                                </p>
                                <p className="m-0">
                                    <strong className="font-semibold text-[var(--km-text-heading)]">
                                        {t("fansSettings.guideExampleBold")}
                                    </strong>{" "}
                                    {t("fansSettings.guideExampleRest")}
                                </p>
                                <p className="m-0 border-t border-[var(--km-divider)] pt-2 text-[12px] text-[var(--km-text-muted)]">
                                    {t("fansSettings.guideSafety")}
                                </p>
                            </div>
                        ) : null}
                    </div>
                </div>

                {/* Lienzo SVG protagonista de ancho completo */}
                <div
                    className={`km-curve-surface relative w-full overflow-hidden rounded-[18px] border border-[var(--km-border-soft)] px-2.5 py-2 transition-opacity duration-180 ${
                        isCurveActive ? "opacity-100" : "opacity-85 hover:opacity-100"
                    }`}
                >
                    <svg
                        ref={svgRef}
                        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                        role="img"
                        aria-label={t("fansSettings.chartAria")}
                        className="block h-auto min-h-[296px] w-full touch-none select-none"
                    >
                        <defs>
                            {/* Gradiente térmico horizontal honesto: 30–60 °C acento → 70–82 °C ámbar → 85–100 °C coral */}
                            <linearGradient
                                id="kmCurveThermalGrad"
                                gradientUnits="userSpaceOnUse"
                                x1={PAD_L}
                                y1="0"
                                x2={CHART_W - PAD_R}
                                y2="0"
                            >
                                <stop offset="0%" stopColor="var(--km-accent)" />
                                <stop offset="43%" stopColor="var(--km-accent)" />
                                <stop offset="59%" stopColor="var(--km-thermal-warm)" />
                                <stop offset="74%" stopColor="var(--km-thermal-warm)" />
                                <stop offset="81%" stopColor="var(--km-thermal-hot)" />
                                <stop offset="100%" stopColor="var(--km-thermal-hot)" />
                            </linearGradient>

                            {/* Desvanecimiento vertical limpio del relleno bajo la curva */}
                            <linearGradient
                                id="kmCurveAreaFadeGrad"
                                gradientUnits="userSpaceOnUse"
                                x1="0"
                                y1={PAD_T}
                                x2="0"
                                y2={CHART_H - PAD_B}
                            >
                                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.44" />
                                <stop offset="52%" stopColor="#ffffff" stopOpacity="0.2" />
                                <stop offset="100%" stopColor="#ffffff" stopOpacity="0.015" />
                            </linearGradient>

                            <mask id="kmCurveAreaMask">
                                <rect
                                    x={PAD_L}
                                    y={PAD_T}
                                    width={PLOT_W}
                                    height={PLOT_H}
                                    fill="url(#kmCurveAreaFadeGrad)"
                                />
                            </mask>

                            {/* Banda suave coral para Protección >= 85 °C */}
                            <linearGradient id="kmSafetyZoneGrad" x1="0" y1="0" x2="1" y2="0.35">
                                <stop offset="0%" stopColor="var(--km-thermal-hot)" stopOpacity="0.05" />
                                <stop offset="55%" stopColor="var(--km-thermal-hot)" stopOpacity="0.12" />
                                <stop offset="100%" stopColor="var(--km-thermal-hot)" stopOpacity="0.21" />
                            </linearGradient>
                        </defs>

                        {yIntensityBands.map(band => {
                            const yTop = pctToY(band.toPct);
                            const yBottom = pctToY(band.fromPct);
                            const bandH = Math.max(0, yBottom - yTop);
                            const labelY = yTop + bandH / 2 + 4;
                            return (
                                <g key={band.id} pointerEvents="none">
                                    <rect
                                        x={PAD_L}
                                        y={yTop}
                                        width={PLOT_W}
                                        height={bandH}
                                        fill={band.fill}
                                        fillOpacity={band.fillOpacity}
                                    />
                                    <text
                                        x={PAD_L + 10}
                                        y={labelY}
                                        textAnchor="start"
                                        fontSize="11"
                                        fontWeight="600"
                                        fill={band.labelColor}
                                        opacity="0.72"
                                    >
                                        {band.label}
                                    </text>
                                </g>
                            );
                        })}

                        {/* Banda explícita del mínimo de hardware cuando el EC exige piso > 20% (ej. nitro_v4: 25%) */}
                        {effectiveMinPct > MIN_PCT ? (
                            <g pointerEvents="none">
                                <rect
                                    x={PAD_L}
                                    y={hardwareMinY}
                                    width={PLOT_W}
                                    height={Math.max(0, pctToY(MIN_PCT) - hardwareMinY)}
                                    fill="var(--km-text-muted)"
                                    fillOpacity="0.08"
                                />
                                <line
                                    x1={PAD_L}
                                    y1={hardwareMinY}
                                    x2={CHART_W - PAD_R}
                                    y2={hardwareMinY}
                                    stroke="var(--km-text-muted)"
                                    strokeOpacity="0.45"
                                    strokeWidth="1"
                                    strokeDasharray="4 4"
                                />
                                <text
                                    x={PAD_L + 10}
                                    y={hardwareMinY - 5}
                                    textAnchor="start"
                                    fontSize="10.5"
                                    fontWeight="600"
                                    fill="var(--km-text-muted)"
                                    opacity="0.88"
                                >
                                    {t("fansSettings.hardwareMinFloor", { pct: effectiveMinPct })}
                                </text>
                            </g>
                        ) : null}

                        {/* Zona de protección automática >= 85 °C */}
                        <rect
                            x={safetyZoneX}
                            y={PAD_T}
                            width={safetyZoneW}
                            height={PLOT_H}
                            rx="6"
                            fill="url(#kmSafetyZoneGrad)"
                        />
                        <line
                            x1={safetyZoneX}
                            y1={PAD_T}
                            x2={safetyZoneX}
                            y2={CHART_H - PAD_B}
                            stroke="var(--km-thermal-hot)"
                            strokeOpacity="0.3"
                            strokeWidth="1"
                            strokeDasharray="3 4"
                            pointerEvents="none"
                        />
                        <text
                            x={tempToX(MAX_TEMP) - 10}
                            y={pctToY(24)}
                            textAnchor="end"
                            fontSize="11.5"
                            fontWeight="600"
                            fill="var(--km-thermal-hot)"
                            opacity="0.92"
                            pointerEvents="none"
                        >
                            {t("fansSettings.protectionZone")}
                        </text>

                        {Y_TICKS.map(pct => {
                            const y = pctToY(pct);
                            return (
                                <g key={`y-${pct}`}>
                                    <line
                                        x1={PAD_L}
                                        y1={y}
                                        x2={CHART_W - PAD_R}
                                        y2={y}
                                        stroke="var(--km-divider)"
                                        strokeWidth="1"
                                        strokeDasharray={pct === 20 ? undefined : "3 4"}
                                    />
                                    <text
                                        x={PAD_L - 12}
                                        y={y + 4}
                                        textAnchor="end"
                                        fontSize="12"
                                        className="km-tabular"
                                        fill="var(--km-text-muted)"
                                    >
                                        {pct}%
                                    </text>
                                </g>
                            );
                        })}

                        {X_TICKS.map(t => {
                            const x = tempToX(t);
                            return (
                                <g key={`x-${t}`}>
                                    <line
                                        x1={x}
                                        y1={PAD_T}
                                        x2={x}
                                        y2={CHART_H - PAD_B}
                                        stroke="var(--km-divider)"
                                        strokeWidth="1"
                                        strokeDasharray={t === 30 ? undefined : "3 4"}
                                    />
                                    <text
                                        x={x}
                                        y={CHART_H - PAD_B + 22}
                                        textAnchor="middle"
                                        fontSize="12"
                                        className="km-tabular"
                                        fill="var(--km-text-muted)"
                                    >
                                        {t}°C
                                    </text>
                                </g>
                            );
                        })}

                        <path d={areaPath} fill="url(#kmCurveThermalGrad)" mask="url(#kmCurveAreaMask)" />

                        {/* Halo luminoso estático sobre el trazo térmico (0% CPU, sin filtro blur) */}
                        <path
                            d={linePath}
                            fill="none"
                            stroke="url(#kmCurveThermalGrad)"
                            strokeOpacity="0.2"
                            strokeWidth="8.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            pointerEvents="none"
                        />

                        <path
                            d={linePath}
                            fill="none"
                            stroke="url(#kmCurveThermalGrad)"
                            strokeWidth="3.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />

                        {/* Punto operativo vivo: guía vertical + halo luminoso + píldora flotante */}
                        {liveDisplayTemp > 0 ? (
                            <g pointerEvents="none">
                                <g
                                    className="km-curve-live-guide"
                                    style={{ transform: `translateX(${liveX.toFixed(1)}px)` }}
                                >
                                    <line
                                        x1={0}
                                        y1={PAD_T}
                                        x2={0}
                                        y2={CHART_H - PAD_B}
                                        stroke={liveThermalColor}
                                        strokeOpacity="0.34"
                                        strokeWidth="1.4"
                                        strokeDasharray="4 4"
                                    />
                                </g>

                                <g
                                    className="km-curve-live-dot"
                                    style={{
                                        transform: `translate(${liveX.toFixed(1)}px, ${liveY.toFixed(1)}px)`,
                                    }}
                                >
                                    <circle cx={0} cy={0} r="13" fill={liveThermalColor} fillOpacity="0.16" />
                                    <circle cx={0} cy={0} r="8" fill={liveThermalColor} fillOpacity="0.28" />
                                    <circle
                                        cx={0}
                                        cy={0}
                                        r="4.8"
                                        fill={liveThermalColor}
                                        stroke="var(--km-slider-thumb-bg)"
                                        strokeWidth="2"
                                    />
                                </g>

                                <g
                                    className="km-curve-live-pill"
                                    style={{
                                        transform: `translate(${livePillCx.toFixed(1)}px, ${livePillTop.toFixed(1)}px)`,
                                        opacity: activeTooltipPt ? 0.18 : 1,
                                    }}
                                >
                                    <rect
                                        x={-livePillW / 2}
                                        y={0}
                                        width={livePillW}
                                        height={livePillH}
                                        rx="12"
                                        fill="var(--km-surface-solid)"
                                        stroke={liveThermalColor}
                                        strokeOpacity="0.58"
                                        strokeWidth="1.2"
                                    />
                                    <text
                                        x={0}
                                        y={16}
                                        textAnchor="middle"
                                        fontSize="11.5"
                                        fontWeight="600"
                                        className="km-tabular"
                                        fill="var(--km-text-heading)"
                                    >
                                        {liveDisplayTemp}°C → {liveCurvePct}%
                                    </text>
                                </g>
                            </g>
                        ) : null}

                        {/* Puntos interactivos grandes y fáciles de agarrar */}
                        {draftCurve.points.map((pt, idx) => {
                            const renderPt = renderedPoints[idx] ?? pt;
                            const cx = tempToX(renderPt.tempC);
                            const cy = pctToY(renderPt.fanPct);
                            const nodeColor = thermalColorForTemp(renderPt.tempC);
                            const isSelected = safeSelectedIdx === idx;
                            const isActive = draggingIdx === idx || hoveredIdx === idx || isSelected;
                            return (
                                <g key={idx}>
                                    {isActive ? (
                                        <circle
                                            cx={cx}
                                            cy={cy}
                                            r={draggingIdx === idx ? 18 : 15}
                                            fill={nodeColor}
                                            fillOpacity={isSelected ? 0.24 : 0.16}
                                            pointerEvents="none"
                                        />
                                    ) : null}
                                    <circle
                                        cx={cx}
                                        cy={cy}
                                        r={isActive ? 9 : 7.5}
                                        fill="var(--km-slider-thumb-bg)"
                                        stroke={nodeColor}
                                        strokeWidth={isActive ? 3.2 : 2.6}
                                        pointerEvents="none"
                                    />
                                    <circle
                                        cx={cx}
                                        cy={cy}
                                        r="24"
                                        fill="transparent"
                                        tabIndex={canControlFans ? 0 : -1}
                                        role="slider"
                                        aria-label={t("fansSettings.pointAria", {
                                            idx: idx + 1,
                                            temp: pt.tempC,
                                            pct: pt.fanPct,
                                        })}
                                        aria-valuemin={effectiveMinPct}
                                        aria-valuemax={MAX_PCT}
                                        aria-valuenow={pt.fanPct}
                                        onFocus={() => setSelectedIdx(idx)}
                                        onPointerEnter={() => setHoveredIdx(idx)}
                                        onPointerLeave={() => setHoveredIdx(curr => (curr === idx ? null : curr))}
                                        onPointerDown={e => handleNodePointerDown(idx, e)}
                                        onPointerMove={e => handleNodePointerMove(idx, e)}
                                        onPointerUp={e => handleNodePointerUp(idx, e)}
                                        onPointerCancel={e => handleNodePointerUp(idx, e)}
                                        onKeyDown={e => handleNodeKeyDown(idx, e)}
                                        style={{
                                            cursor: canControlFans
                                                ? draggingIdx === idx
                                                    ? "grabbing"
                                                    : "grab"
                                                : "default",
                                        }}
                                    />
                                </g>
                            );
                        })}

                        {/* Etiqueta flotante sobre el punto activo al pasar o arrastrar */}
                        {activeTooltipPt && activeTooltipRenderPt
                            ? (() => {
                                  const rawCx = tempToX(activeTooltipRenderPt.tempC);
                                  const rawCy = pctToY(activeTooltipRenderPt.fanPct);
                                  const pillW = 98;
                                  const pillH = 26;
                                  const clampedX = Math.max(
                                      PAD_L + pillW / 2,
                                      Math.min(CHART_W - PAD_R - pillW / 2, rawCx),
                                  );
                                  const placeBelow = rawCy < PAD_T + 42;
                                  const pillY = placeBelow ? rawCy + 18 : rawCy - 42;
                                  return (
                                      <g pointerEvents="none">
                                          <rect
                                              x={clampedX - pillW / 2}
                                              y={pillY}
                                              width={pillW}
                                              height={pillH}
                                              rx="13"
                                              fill="var(--km-surface-solid)"
                                              stroke={thermalColorForTemp(activeTooltipPt.tempC)}
                                              strokeOpacity="0.72"
                                              strokeWidth="1.25"
                                          />
                                          <text
                                              x={clampedX}
                                              y={pillY + 17}
                                              textAnchor="middle"
                                              fontSize="12"
                                              fontWeight="600"
                                              className="km-tabular"
                                              fill="var(--km-text-heading)"
                                          >
                                              {activeTooltipPt.tempC}°C → {activeTooltipPt.fanPct}%
                                          </text>
                                      </g>
                                  );
                              })()
                            : null}
                    </svg>
                </div>

                {/* Barra inferior compacta en una sola fila estable (jamás salta a 2 líneas al aparecer Aplicar curva) */}
                <div className="km-subcard flex flex-nowrap items-center justify-between gap-2 overflow-hidden rounded-[16px] px-3 py-2">
                    {/* Ajuste fino del punto seleccionado (°C y %) */}
                    <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
                        <span className="text-[12px] font-medium whitespace-nowrap text-[var(--km-text-muted)]">
                            P{safeSelectedIdx + 1}
                        </span>

                        <div className="km-chip flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--km-border-soft)] px-1 py-0.5">
                            <button
                                type="button"
                                disabled={!canControlFans || selectedPoint.tempC <= selectedMinTemp}
                                onClick={() =>
                                    updatePointAt(safeSelectedIdx, selectedPoint.tempC - 1, selectedPoint.fanPct)
                                }
                                aria-label={t("fansSettings.tempDownAria")}
                                className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full text-[13px] font-semibold text-[var(--km-text-secondary)] hover:bg-white/10 hover:text-[var(--km-text-heading)] disabled:cursor-not-allowed disabled:opacity-35"
                            >
                                −
                            </button>
                            <span className="km-tabular min-w-[40px] text-center text-[12.5px] font-semibold whitespace-nowrap text-[var(--km-text-heading)]">
                                {selectedPoint.tempC} °C
                            </span>
                            <button
                                type="button"
                                disabled={!canControlFans || selectedPoint.tempC >= selectedMaxTemp}
                                onClick={() =>
                                    updatePointAt(safeSelectedIdx, selectedPoint.tempC + 1, selectedPoint.fanPct)
                                }
                                aria-label={t("fansSettings.tempUpAria")}
                                className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full text-[13px] font-semibold text-[var(--km-text-secondary)] hover:bg-white/10 hover:text-[var(--km-text-heading)] disabled:cursor-not-allowed disabled:opacity-35"
                            >
                                +
                            </button>
                        </div>

                        <div className="km-chip flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--km-border-soft)] px-1 py-0.5">
                            <button
                                type="button"
                                disabled={!canControlFans || selectedPoint.fanPct <= effectiveMinPct}
                                onClick={() =>
                                    updatePointAt(safeSelectedIdx, selectedPoint.tempC, selectedPoint.fanPct - 2)
                                }
                                aria-label={t("fansSettings.speedDownAria")}
                                className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full text-[13px] font-semibold text-[var(--km-text-secondary)] hover:bg-white/10 hover:text-[var(--km-text-heading)] disabled:cursor-not-allowed disabled:opacity-35"
                            >
                                −
                            </button>
                            <span className="km-tabular min-w-[34px] text-center text-[12.5px] font-semibold whitespace-nowrap text-[var(--km-text-heading)]">
                                {selectedPoint.fanPct}%
                            </span>
                            <button
                                type="button"
                                disabled={!canControlFans || selectedPoint.fanPct >= MAX_PCT}
                                onClick={() =>
                                    updatePointAt(safeSelectedIdx, selectedPoint.tempC, selectedPoint.fanPct + 2)
                                }
                                aria-label={t("fansSettings.speedUpAria")}
                                className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full text-[13px] font-semibold text-[var(--km-text-secondary)] hover:bg-white/10 hover:text-[var(--km-text-heading)] disabled:cursor-not-allowed disabled:opacity-35"
                            >
                                +
                            </button>
                        </div>
                    </div>

                    {/* Lectura comparativa única compacta */}
                    <span
                        title={
                            activeTooltipPt
                                ? t("fansSettings.tooltipAt", {
                                      temp: activeTooltipPt.tempC,
                                      pct: activeTooltipPt.fanPct,
                                      rpm: formatRpm(maxRpm, locale),
                                  })
                                : t("fansSettings.tooltipCurve", {
                                      pct: curveAskPct,
                                      rpm: formatRpm(maxRpm, locale),
                                  })
                        }
                        className="km-tabular min-w-0 flex-1 truncate text-center text-[12px] font-medium whitespace-nowrap text-[var(--km-text-secondary)]"
                    >
                        {activeTooltipPt
                            ? `${activeTooltipPt.tempC} °C → ${activeTooltipPt.fanPct}% · ${formatRpm(maxRpm, locale)}`
                            : t("fansSettings.curveReadout", {
                                  pct: curveAskPct,
                                  rpm: formatRpm(maxRpm, locale),
                              })}
                    </span>

                    {/* Acciones compactas: Probar 5 s + Aplicar curva + Restablecer */}
                    <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
                        <button
                            type="button"
                            disabled={!canControlFans || previewBusy || arbiterBusy}
                            onClick={() => void handleTogglePreview5s()}
                            className={`matte-press-sm flex h-8 cursor-pointer items-center justify-center rounded-full border px-2.5 text-[12px] font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                                previewSecsLeft > 0
                                    ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]"
                                    : "km-chip border-[var(--km-border-soft)] text-[var(--km-text-primary)] hover:border-[var(--km-border-hover)]"
                            }`}
                        >
                            {previewSecsLeft > 0 ? (
                                <span className="km-tabular">{previewSecsLeft} s…</span>
                            ) : (
                                <span>{t("fansSettings.test5s")}</span>
                            )}
                        </button>

                        {hasUnsavedChanges || !isCurveActive ? (
                            <button
                                type="button"
                                disabled={!canControlFans || arbiterBusy || applyingCurve}
                                onClick={() => void handleApplyCurveChanges()}
                                className="km-active-pill matte-press-sm h-8 cursor-pointer rounded-full px-3 text-[12px] font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45"
                            >
                                {applyingCurve ? t("common.applying") : t("fansSettings.applyCurve")}
                            </button>
                        ) : null}

                        <button
                            type="button"
                            disabled={!canControlFans || arbiterBusy || applyingCurve}
                            onClick={() => void handleResetCurve()}
                            title={t("fansSettings.resetCurveTip")}
                            className="km-chip matte-press-sm h-8 cursor-pointer rounded-full border border-[var(--km-border-soft)] px-2.5 text-[12px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)] disabled:opacity-45"
                        >
                            {t("common.reset")}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
