import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
    FanArbiterSnapshot,
    FanCurveConfig,
    FanCurveEvaluation,
    FanCurvePoint,
    FanCurvePresetId,
    FanModeId,
    HardwareState,
} from "../types/system";

function isInTauri(): boolean {
    return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const FAN_CURVE_PRESETS: Record<Exclude<FanCurvePresetId, "personalizada">, FanCurvePoint[]> = {
    silenciosa: [
        { tempC: 45, fanPct: 20 },
        { tempC: 65, fanPct: 24 },
        { tempC: 75, fanPct: 38 },
        { tempC: 85, fanPct: 62 },
        { tempC: 92, fanPct: 88 },
    ],
    equilibrada: [
        { tempC: 45, fanPct: 25 },
        { tempC: 62, fanPct: 32 },
        { tempC: 75, fanPct: 50 },
        { tempC: 85, fanPct: 75 },
        { tempC: 92, fanPct: 95 },
    ],
    gaming: [
        { tempC: 45, fanPct: 35 },
        { tempC: 65, fanPct: 55 },
        { tempC: 78, fanPct: 80 },
        { tempC: 88, fanPct: 100 },
    ],
};

export const DEFAULT_FAN_CURVE_CONFIG: FanCurveConfig = {
    preset: "equilibrada",
    points: FAN_CURVE_PRESETS.equilibrada.map(p => ({ ...p })),
    hysteresisC: 5,
    smoothingSecs: 7,
};

export function clampCurvePointsToMin(points: FanCurvePoint[], minPct: number): FanCurvePoint[] {
    const floor = Math.max(20, Math.min(100, Math.round(minPct)));
    return points.map(p => ({
        tempC: p.tempC,
        fanPct: Math.max(floor, Math.min(100, Math.round(p.fanPct))),
    }));
}

export async function evaluateFanCurveTarget(
    points: FanCurvePoint[],
    tempC: number,
): Promise<FanCurveEvaluation | null> {
    if (!isInTauri()) return null;
    try {
        return await invoke<FanCurveEvaluation>("evaluate_fan_curve_target", {
            points,
            tempC,
        });
    } catch {
        return null;
    }
}

export function formatFanModeEs(mode: FanModeId, speedPct?: number, maxFan?: boolean): string {
    if (maxFan || mode === "max") return "Max Fan";
    if (mode === "auto") return "Auto";
    if (mode === "curve") return speedPct && speedPct > 0 ? `Curva ${speedPct}%` : "Curva";
    if (mode === "breeze") return "Brisa 55%";
    if (mode === "turbo") return "Turbo 85%";
    return speedPct && speedPct > 0 ? `Manual ${speedPct}%` : "Manual";
}

export function useFanArbiter(onSyncHardware: (hw: HardwareState) => void) {
    const [arbiter, setArbiter] = useState<FanArbiterSnapshot | null>(null);
    const [busy, setBusy] = useState(false);
    const latestRevisionRef = useRef<number>(0);

    const acceptSnapshot = useCallback(
        (snap: FanArbiterSnapshot) => {
            const rev = typeof snap.revision === "number" ? snap.revision : 0;
            if (rev > 0 && rev < latestRevisionRef.current) {
                return;
            }
            if (rev > 0) {
                latestRevisionRef.current = rev;
            }
            setArbiter(snap);
            onSyncHardware(snap.hardware);
        },
        [onSyncHardware],
    );

    const refreshArbiter = useCallback(async () => {
        if (!isInTauri()) return null;
        try {
            const snap = await invoke<FanArbiterSnapshot>("get_fan_arbiter_state");
            acceptSnapshot(snap);
            return snap;
        } catch {
            return null;
        }
    }, [acceptSnapshot]);

    useEffect(() => {
        let active = true;
        let unlisten: UnlistenFn | null = null;

        void refreshArbiter();

        if (isInTauri()) {
            void listen<FanArbiterSnapshot>("klementine://fan-arbiter-changed", event => {
                if (!active) return;
                acceptSnapshot(event.payload);
            })
                .then(fn => {
                    if (active) unlisten = fn;
                    else fn();
                })
                .catch(() => {});
        }

        return () => {
            active = false;
            unlisten?.();
        };
    }, [acceptSnapshot, refreshArbiter]);

    const setFanArbiterMode = useCallback(
        async (mode: FanModeId, percent?: number): Promise<FanArbiterSnapshot> => {
            setBusy(true);
            try {
                const snap = await invoke<FanArbiterSnapshot>("set_fan_arbiter_mode", {
                    request: {
                        mode,
                        percent: typeof percent === "number" ? Math.round(percent) : null,
                    },
                });
                acceptSnapshot(snap);
                return snap;
            } finally {
                setBusy(false);
            }
        },
        [acceptSnapshot],
    );

    const saveFanCurveConfig = useCallback(
        async (config: FanCurveConfig, activateCurve = false): Promise<FanArbiterSnapshot> => {
            setBusy(true);
            try {
                const snap = await invoke<FanArbiterSnapshot>("save_fan_curve_config", {
                    config,
                    activateCurve,
                });
                acceptSnapshot(snap);
                return snap;
            } finally {
                setBusy(false);
            }
        },
        [acceptSnapshot],
    );

    const previewFanSpeed = useCallback(
        async (percent: number, durationSecs = 5): Promise<FanArbiterSnapshot> => {
            if (!isInTauri()) {
                throw new Error("Disponible únicamente en la aplicación de escritorio.");
            }
            const snap = await invoke<FanArbiterSnapshot>("preview_fan_speed", {
                percent: Math.round(percent),
                durationSecs,
            });
            acceptSnapshot(snap);
            return snap;
        },
        [acceptSnapshot],
    );

    const cancelFanPreview = useCallback(async (): Promise<FanArbiterSnapshot | null> => {
        if (!isInTauri()) return null;
        try {
            const snap = await invoke<FanArbiterSnapshot>("cancel_fan_preview");
            acceptSnapshot(snap);
            return snap;
        } catch {
            return null;
        }
    }, [acceptSnapshot]);

    return {
        arbiter,
        arbiterBusy: busy,
        refreshArbiter,
        setFanArbiterMode,
        saveFanCurveConfig,
        previewFanSpeed,
        cancelFanPreview,
    };
}
