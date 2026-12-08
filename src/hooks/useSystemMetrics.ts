import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HardwareState, MetricsHistory, SessionMetricsStats, SystemMetrics } from "../types/system";

const HISTORY_CAPACITY = 45;

const INITIAL_METRICS: SystemMetrics = {
    productName: "Equipo Linux",
    boardName: "",
    cpuUsage: 0,
    cpuTempC: 0,
    cpuFreqGhz: 0,
    gpuUsage: 0,
    gpuTempC: 0,
    gpuPowerW: 0,
    totalPowerW: 0,
    dgpuSuspended: false,
    ramUsedGb: 0,
    ramTotalGb: 0,
    ssdUsagePercent: 0,
    batteryPercent: 0,
    batteryHealthPct: null,
    batteryCycles: null,
    batteryStatus: null,
    batteryPowerW: null,
    uptimeSecs: null,
    fansRpm: [0, 0],
    hardware: {
        batteryLimiter: false,
        maxFan: false,
        fanMode: "auto",
        fanSpeedPct: [0, 0],
        powerMode: "balanced",
        cpuEpp: "balance_performance",
        cpuMaxPerfPct: 90,
        cpuLimitMode: "gaming",
        nitroSenseAvailable: false,
        helperInstalled: false,
    },
    cpuDetail: {
        modelName: "",
        physicalCores: 1,
        logicalThreads: 1,
        isHybrid: false,
        globalUsage: 0,
        tempC: 0,
        currentFreqGhz: 0,
        maxFreqGhz: 0,
        packagePowerW: null,
        epp: "balance_performance",
        governor: "powersave",
        turboEnabled: true,
        maxPerfPct: 90,
        cpuLimitMode: "gaming",
        cores: [],
        topProcesses: [],
    },
    gpuDetail: {
        dedicated: null,
        integrated: null,
    },
};

const EMPTY_HISTORY: MetricsHistory = {
    cpuTempC: [],
    cpuUsage: [],
    cpuFreqGhz: [],
    fanCpuRpm: [],
    fanGpuRpm: [],
    gpuUsage: [],
    gpuTempC: [],
};

const EMPTY_SESSION_STATS: SessionMetricsStats = {
    cpuTempPeak: 0,
    cpuFreqPeak: 0,
    cpuUsageAvg: 0,
    fanCpuMin: null,
    fanCpuMax: null,
    fanGpuMin: null,
    fanGpuMax: null,
};

function pushBounded(prev: number[], next: number): number[] {
    const safe = Number.isFinite(next) ? next : 0;
    if (prev.length >= HISTORY_CAPACITY) {
        return [...prev.slice(prev.length - (HISTORY_CAPACITY - 1)), safe];
    }
    return [...prev, safe];
}

export function useSystemMetrics(pollIntervalMs = 2000, paused = false) {
    const [metrics, setMetrics] = useState<SystemMetrics>(INITIAL_METRICS);
    const [history, setHistory] = useState<MetricsHistory>(EMPTY_HISTORY);
    const [sessionStats, setSessionStats] = useState<SessionMetricsStats>(EMPTY_SESSION_STATS);
    const [loaded, setLoaded] = useState(false);

    const inFlightRef = useRef(false);
    const mountedRef = useRef(true);
    const usageAccumulatorRef = useRef({ sum: 0, count: 0 });

    const recordSample = useCallback((data: SystemMetrics) => {
        const cpuFreq = data.cpuFreqGhz > 0 ? data.cpuFreqGhz : data.cpuDetail.currentFreqGhz;
        const fanCpu = data.fansRpm[0] ?? 0;
        const fanGpu = data.fansRpm[1] ?? 0;
        const gpuUsage = data.dgpuSuspended ? 0 : data.gpuUsage;
        const gpuTemp = data.dgpuSuspended ? 0 : data.gpuTempC;

        setHistory(prev => ({
            cpuTempC: pushBounded(prev.cpuTempC, data.cpuTempC),
            cpuUsage: pushBounded(prev.cpuUsage, data.cpuUsage),
            cpuFreqGhz: pushBounded(prev.cpuFreqGhz, cpuFreq),
            fanCpuRpm: pushBounded(prev.fanCpuRpm, fanCpu),
            fanGpuRpm: pushBounded(prev.fanGpuRpm, fanGpu),
            gpuUsage: pushBounded(prev.gpuUsage, gpuUsage),
            gpuTempC: pushBounded(prev.gpuTempC, gpuTemp),
        }));

        usageAccumulatorRef.current.sum += Math.max(0, Math.min(100, data.cpuUsage));
        usageAccumulatorRef.current.count += 1;
        const avgUsage = usageAccumulatorRef.current.sum / usageAccumulatorRef.current.count;

        setSessionStats(prev => ({
            cpuTempPeak: Math.max(prev.cpuTempPeak, data.cpuTempC),
            cpuFreqPeak: Math.max(prev.cpuFreqPeak, cpuFreq),
            cpuUsageAvg: avgUsage,
            fanCpuMin: prev.fanCpuMin === null ? fanCpu : Math.min(prev.fanCpuMin, fanCpu),
            fanCpuMax: prev.fanCpuMax === null ? fanCpu : Math.max(prev.fanCpuMax, fanCpu),
            fanGpuMin: prev.fanGpuMin === null ? fanGpu : Math.min(prev.fanGpuMin, fanGpu),
            fanGpuMax: prev.fanGpuMax === null ? fanGpu : Math.max(prev.fanGpuMax, fanGpu),
        }));
    }, []);

    const refresh = useCallback(async () => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        try {
            const data = await invoke<SystemMetrics>("get_system_metrics");
            if (mountedRef.current) {
                setMetrics(data);
                recordSample(data);
                setLoaded(true);
            }
        } catch (err) {
            if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
                if (mountedRef.current) setLoaded(true);
            } else {
                console.error("Error leyendo métricas del sistema:", err);
            }
        } finally {
            inFlightRef.current = false;
        }
    }, [recordSample]);

    const syncHardwareState = useCallback((hw: HardwareState) => {
        setMetrics(prev => ({
            ...prev,
            hardware: hw,
            cpuDetail: {
                ...prev.cpuDetail,
                epp: hw.cpuEpp,
                maxPerfPct: hw.cpuMaxPerfPct,
                cpuLimitMode: hw.cpuLimitMode,
                turboEnabled: hw.cpuLimitMode !== "eco",
            },
        }));
    }, []);

    useEffect(() => {
        mountedRef.current = true;

        if (paused) {
            return () => {
                mountedRef.current = false;
            };
        }

        // Dispara lectura inmediata al montar o al reanudar desde pausa
        void refresh();
        const timer = window.setInterval(() => {
            void refresh();
        }, pollIntervalMs);

        return () => {
            mountedRef.current = false;
            window.clearInterval(timer);
        };
    }, [paused, pollIntervalMs, refresh]);

    return { metrics, history, sessionStats, loaded, refresh, syncHardwareState };
}
