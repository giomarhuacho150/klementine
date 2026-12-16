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
  cpuFreqGhz: 0,
  gpuUsage: 0,
  gpuTempC: 0,
  gpuPowerW: 0,
  totalPowerW: 0,
  dgpuSuspended: true,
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

export function useSystemMetrics(pollIntervalMs = 2000, paused = false) {
  const [metrics, setMetrics] = useState<SystemMetrics>(INITIAL_METRICS);
  const [loaded, setLoaded] = useState(false);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  const syncHardwareState = useCallback((hw: HardwareState) => {
    setMetrics((prev) => ({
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

  const refreshHardwareState = useCallback(async () => {
    if (!isInTauri()) return null;
    try {
      const hw = await invoke<HardwareState>("get_hardware_state");
      if (mountedRef.current) {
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
    try {
      const data = await invoke<SystemMetrics>("get_system_metrics");
      if (mountedRef.current) {
        setMetrics(data);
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

  // Hidrata el estado real del hardware desde sysfs inmediatamente al montar
  useEffect(() => {
    mountedRef.current = true;
    void refreshHardwareState();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshHardwareState]);

  useEffect(() => {
    mountedRef.current = true;

    if (paused) {
      return () => {
        mountedRef.current = false;
      };
    }

    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, pollIntervalMs);

    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, [paused, pollIntervalMs, refresh]);

  return {
    metrics,
    loaded,
    refresh,
    refreshHardwareState,
    syncHardwareState,
  };
}
