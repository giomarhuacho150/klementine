import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HardwareState, SystemMetrics } from "../types/system";

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const INITIAL_METRICS: SystemMetrics = {
  productName: "Equipo Linux",
  boardName: "",
  cpuUsage: 0,
  cpuTempC: 0,
  cpuPeakTempC: null,
  cpuFreqGhz: 0,
  gpuUsage: 0,
  gpuTempC: 0,
  gpuPeakTempC: null,
  gpuPowerW: 0,
  totalPowerW: 0,
  dgpuSuspended: true,
  ramUsedGb: 0,
  ramTotalGb: 0,
  ramAvailableGb: 0,
  ramCachedGb: 0,
  ssdUsagePercent: 0,
  ssdUsedGb: 0,
  ssdTotalGb: 0,
  diskFreeGb: 0,
  diskTotalGb: 0,
  batteryPercent: 0,
  hasBattery: false,
  batteryLimitSupported: false,
  batteryHealthPct: null,
  batteryCycles: null,
  batteryStatus: null,
  batteryPowerW: null,
  uptimeSecs: null,
  fansRpm: [0, 0],
  hardware: {
    batteryLimiter: false,
    batteryLimitSupported: false,
    hasBattery: false,
    maxFan: false,
    fanMode: "auto",
    fanSpeedPct: [0, 0],
    fanBackend: "read-only",
    fanControlWritable: false,
    powerMode: "balanced",
    cpuEpp: "balance_performance",
    cpuMaxPerfPct: 90,
    cpuLimitMode: "gaming",
    cpuTurboEnabled: true,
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

function hardwareEqual(a: HardwareState, b: HardwareState): boolean {
  return (
    a.batteryLimiter === b.batteryLimiter &&
    a.batteryLimitSupported === b.batteryLimitSupported &&
    a.hasBattery === b.hasBattery &&
    a.maxFan === b.maxFan &&
    a.fanMode === b.fanMode &&
    a.fanSpeedPct[0] === b.fanSpeedPct[0] &&
    a.fanSpeedPct[1] === b.fanSpeedPct[1] &&
    a.minFanPct === b.minFanPct &&
    a.fanBackend === b.fanBackend &&
    a.fanControlWritable === b.fanControlWritable &&
    a.powerMode === b.powerMode &&
    a.cpuEpp === b.cpuEpp &&
    a.cpuMaxPerfPct === b.cpuMaxPerfPct &&
    a.cpuLimitMode === b.cpuLimitMode &&
    (a.cpuTurboEnabled ?? a.cpuLimitMode !== "eco") ===
      (b.cpuTurboEnabled ?? b.cpuLimitMode !== "eco") &&
    a.nitroSenseAvailable === b.nitroSenseAvailable &&
    a.helperInstalled === b.helperInstalled
  );
}

/**
 * Compara únicamente los campos visibles en la interfaz para evitar re-renders
 * cuando un tick de métricas no cambió ningún valor mostrado.
 */
function visibleMetricsEqual(a: SystemMetrics, b: SystemMetrics): boolean {
  if (
    Math.round(a.cpuUsage) !== Math.round(b.cpuUsage) ||
    Math.round(a.cpuTempC) !== Math.round(b.cpuTempC) ||
    Math.round(a.cpuPeakTempC ?? -1) !== Math.round(b.cpuPeakTempC ?? -1) ||
    a.cpuFreqGhz.toFixed(2) !== b.cpuFreqGhz.toFixed(2) ||
    Math.round(a.gpuUsage) !== Math.round(b.gpuUsage) ||
    Math.round(a.gpuTempC) !== Math.round(b.gpuTempC) ||
    Math.round(a.gpuPeakTempC ?? -1) !== Math.round(b.gpuPeakTempC ?? -1) ||
    a.dgpuSuspended !== b.dgpuSuspended ||
    a.ramUsedGb.toFixed(1) !== b.ramUsedGb.toFixed(1) ||
    Math.round(a.ramTotalGb) !== Math.round(b.ramTotalGb) ||
    (a.ramAvailableGb ?? 0).toFixed(1) !== (b.ramAvailableGb ?? 0).toFixed(1) ||
    (a.ramCachedGb ?? 0).toFixed(1) !== (b.ramCachedGb ?? 0).toFixed(1) ||
    Math.round(a.ssdUsagePercent) !== Math.round(b.ssdUsagePercent) ||
    Math.round(a.ssdUsedGb ?? 0) !== Math.round(b.ssdUsedGb ?? 0) ||
    Math.round(a.ssdTotalGb ?? 0) !== Math.round(b.ssdTotalGb ?? 0) ||
    Math.round(a.diskFreeGb ?? 0) !== Math.round(b.diskFreeGb ?? 0) ||
    Math.round(a.diskTotalGb ?? 0) !== Math.round(b.diskTotalGb ?? 0) ||
    Math.round(a.batteryPercent) !== Math.round(b.batteryPercent) ||
    a.batteryHealthPct !== b.batteryHealthPct ||
    a.batteryCycles !== b.batteryCycles ||
    a.batteryStatus !== b.batteryStatus ||
    Math.floor((a.uptimeSecs ?? 0) / 60) !== Math.floor((b.uptimeSecs ?? 0) / 60) ||
    a.productName !== b.productName
  ) {
    return false;
  }

  if (
    Math.round(a.fansRpm[0] ?? 0) !== Math.round(b.fansRpm[0] ?? 0) ||
    Math.round(a.fansRpm[1] ?? 0) !== Math.round(b.fansRpm[1] ?? 0)
  ) {
    return false;
  }

  if (!hardwareEqual(a.hardware, b.hardware)) {
    return false;
  }

  const aPkgW =
    typeof a.cpuDetail.packagePowerW === "number"
      ? Math.round(a.cpuDetail.packagePowerW)
      : null;
  const bPkgW =
    typeof b.cpuDetail.packagePowerW === "number"
      ? Math.round(b.cpuDetail.packagePowerW)
      : null;
  if (aPkgW !== bPkgW || a.cpuDetail.physicalCores !== b.cpuDetail.physicalCores) {
    return false;
  }

  const ad = a.gpuDetail.dedicated;
  const bd = b.gpuDetail.dedicated;
  if (Boolean(ad) !== Boolean(bd)) return false;
  if (ad && bd) {
    if (
      ad.powerState !== bd.powerState ||
      ad.vramUsedMb !== bd.vramUsedMb ||
      ad.vramTotalMb !== bd.vramTotalMb ||
      Math.round(ad.powerW) !== Math.round(bd.powerW) ||
      ad.activeApps.length !== bd.activeApps.length
    ) {
      return false;
    }
  }

  const ai = a.gpuDetail.integrated;
  const bi = b.gpuDetail.integrated;
  if (Boolean(ai) !== Boolean(bi)) return false;
  if (ai && bi) {
    if (
      ai.powerState !== bi.powerState ||
      ai.currentFreqMhz !== bi.currentFreqMhz ||
      ai.maxFreqMhz !== bi.maxFreqMhz ||
      Math.round(ai.tempC ?? 0) !== Math.round(bi.tempC ?? 0) ||
      Math.round(ai.usagePct ?? 0) !== Math.round(bi.usagePct ?? 0)
    ) {
      return false;
    }
  }

  return true;
}

export function useSystemMetrics(pollIntervalMs = 2000, paused = false) {
  const [metrics, setMetrics] = useState<SystemMetrics>(INITIAL_METRICS);
  const [loaded, setLoaded] = useState(false);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const hwSyncEpochRef = useRef(0);

  const syncHardwareState = useCallback((hw: HardwareState) => {
    hwSyncEpochRef.current += 1;
    setMetrics((prev) => {
      if (hardwareEqual(prev.hardware, hw)) {
        return prev;
      }
      const turboOn = hw.cpuTurboEnabled ?? hw.cpuLimitMode !== "eco";
      return {
        ...prev,
        hardware: hw,
        cpuDetail: {
          ...prev.cpuDetail,
          epp: hw.cpuEpp,
          maxPerfPct: hw.cpuMaxPerfPct,
          cpuLimitMode: hw.cpuLimitMode,
          turboEnabled: turboOn,
        },
      };
    });
  }, []);

  const refreshHardwareState = useCallback(async () => {
    if (!isInTauri()) return null;
    const startEpoch = hwSyncEpochRef.current;
    try {
      const hw = await invoke<HardwareState>("get_hardware_state");
      if (mountedRef.current && hwSyncEpochRef.current === startEpoch) {
        syncHardwareState(hw);
      }
      return hw;
    } catch {
      return null;
    }
  }, [syncHardwareState]);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const startEpoch = hwSyncEpochRef.current;
    try {
      const data = await invoke<SystemMetrics>("get_system_metrics");
      if (mountedRef.current) {
        const hwChangedMidFlight = hwSyncEpochRef.current !== startEpoch;
        setMetrics((prev) => {
          const merged = hwChangedMidFlight
            ? {
                ...data,
                hardware: prev.hardware,
                cpuDetail: {
                  ...data.cpuDetail,
                  epp: prev.hardware.cpuEpp,
                  maxPerfPct: prev.hardware.cpuMaxPerfPct,
                  cpuLimitMode: prev.hardware.cpuLimitMode,
                  turboEnabled:
                    prev.hardware.cpuTurboEnabled ??
                    prev.hardware.cpuLimitMode !== "eco",
                },
              }
            : data;
          return visibleMetricsEqual(prev, merged) ? prev : merged;
        });
        setLoaded(true);
      }
    } catch (err) {
      if (!isInTauri()) {
        if (mountedRef.current) setLoaded(true);
      } else {
        console.error("Error leyendo métricas del sistema:", err);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Hidrata estado real de hardware solo cuando no está en pausa al montar
  useEffect(() => {
    if (paused) return;
    void refreshHardwareState();
  }, [paused, refreshHardwareState]);

  useEffect(() => {
    if (paused) {
      return;
    }

    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, pollIntervalMs);

    return () => {
      window.clearInterval(timer);
    };
  }, [paused, pollIntervalMs, refresh]);

  const resetTempPeaks = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      await invoke("reset_session_temp_peaks");
      setMetrics((prev) => ({
        ...prev,
        cpuPeakTempC: null,
        gpuPeakTempC: null,
      }));
      void refresh();
    } catch {
      // Ignorar fuera de escritorio
    }
  }, [refresh]);

  return {
    metrics,
    loaded,
    refresh,
    refreshHardwareState,
    syncHardwareState,
    resetTempPeaks,
  };
}
