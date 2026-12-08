import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  CpuLimitMode,
  FanModeId,
  HardwareState,
  UserPreset,
} from "../types/system";

const PRESETS_STORAGE_KEY = "klementine.userPresets.v1";
export const MAX_USER_PRESETS = 3;

export const DEFAULT_USER_PRESETS: UserPreset[] = [
  {
    id: "preset-night",
    name: "Noche silenciosa",
    cpuMode: "eco",
    fanMode: "auto",
    fanSpeedPct: [0, 0],
  },
  {
    id: "preset-gaming",
    name: "Sesión juego",
    cpuMode: "gaming",
    fanMode: "breeze",
    fanSpeedPct: [50, 50],
  },
];

function isValidCpuMode(val: unknown): val is CpuLimitMode {
  return val === "eco" || val === "gaming" || val === "turbo" || val === "custom";
}

function isValidFanMode(val: unknown): val is FanModeId {
  return val === "auto" || val === "breeze" || val === "turbo" || val === "manual";
}

function sanitizeFanSpeeds(raw: unknown, fanMode: FanModeId): [number, number] {
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    typeof raw[0] === "number" &&
    typeof raw[1] === "number"
  ) {
    return [
      Math.max(0, Math.min(100, Math.round(raw[0]))),
      Math.max(0, Math.min(100, Math.round(raw[1]))),
    ];
  }
  if (fanMode === "breeze") return [50, 50];
  if (fanMode === "turbo") return [100, 100];
  return [0, 0];
}

function loadUserPresets(): UserPreset[] {
  try {
    const raw = window.localStorage.getItem(PRESETS_STORAGE_KEY);
    if (!raw) return DEFAULT_USER_PRESETS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_USER_PRESETS;

    const valid: UserPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<UserPreset>;
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!name || !isValidCpuMode(obj.cpuMode) || !isValidFanMode(obj.fanMode)) {
        continue;
      }
      const id =
        typeof obj.id === "string" && obj.id.trim().length > 0
          ? obj.id.trim()
          : `preset-${valid.length + 1}`;
      const cpuCustomPct =
        obj.cpuMode === "custom"
          ? Math.max(50, Math.min(100, Math.round(obj.cpuCustomPct ?? 85)))
          : undefined;
      valid.push({
        id,
        name: name.slice(0, 28),
        cpuMode: obj.cpuMode,
        cpuCustomPct,
        fanMode: obj.fanMode,
        fanSpeedPct: sanitizeFanSpeeds(obj.fanSpeedPct, obj.fanMode),
      });
      if (valid.length >= MAX_USER_PRESETS) break;
    }

    return valid.length > 0 ? valid : DEFAULT_USER_PRESETS;
  } catch {
    return DEFAULT_USER_PRESETS;
  }
}

export function formatPresetSummary(preset: UserPreset): string {
  const cpuLabel =
    preset.cpuMode === "eco"
      ? "Eco"
      : preset.cpuMode === "gaming"
        ? "Gaming 90%"
        : preset.cpuMode === "turbo"
          ? "Turbo 100%"
          : `CPU ${preset.cpuCustomPct ?? 85}%`;

  const fanLabel =
    preset.fanMode === "auto"
      ? "Auto"
      : preset.fanMode === "breeze"
        ? "Brisa 50%"
        : preset.fanMode === "turbo"
          ? "Turbo 100%"
          : preset.fanSpeedPct[0] === preset.fanSpeedPct[1]
            ? `Ventiladores ${preset.fanSpeedPct[0]}%`
            : `Ventiladores ${preset.fanSpeedPct[0]}%/${preset.fanSpeedPct[1]}%`;

  return `${cpuLabel} · ${fanLabel}`;
}

export function isPresetActive(
  preset: UserPreset,
  hardware: HardwareState,
): boolean {
  const cpuMatches =
    preset.cpuMode === "custom"
      ? hardware.cpuLimitMode === "custom" &&
        hardware.cpuMaxPerfPct === (preset.cpuCustomPct ?? 85)
      : hardware.cpuLimitMode === preset.cpuMode;

  if (!cpuMatches) return false;

  if (!hardware.nitroSenseAvailable) {
    return true;
  }

  return (
    hardware.fanMode === preset.fanMode &&
    hardware.fanSpeedPct[0] === preset.fanSpeedPct[0] &&
    hardware.fanSpeedPct[1] === preset.fanSpeedPct[1]
  );
}

export async function applyUserPresetToHardware(
  preset: UserPreset,
  canControlFans: boolean,
): Promise<HardwareState> {
  let latest = await invoke<HardwareState>("set_cpu_limit", {
    mode: preset.cpuMode,
    customPct:
      preset.cpuMode === "custom" ? (preset.cpuCustomPct ?? 85) : null,
  });

  if (canControlFans) {
    latest = await invoke<HardwareState>("set_fan_speeds", {
      cpuPct: preset.fanSpeedPct[0],
      gpuPct: preset.fanSpeedPct[1],
    });
  }

  return latest;
}

export function useUserPresets() {
  const [presets, setPresets] = useState<UserPreset[]>(loadUserPresets);

  useEffect(() => {
    try {
      window.localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
    } catch (err) {
      console.error("No se pudieron guardar los presets de usuario:", err);
    }
  }, [presets]);

  const createPreset = useCallback(
    (input: {
      name: string;
      cpuMode: CpuLimitMode;
      cpuCustomPct?: number;
      fanMode: FanModeId;
      fanSpeedPct: [number, number];
    }): UserPreset | null => {
      const name = input.name.trim().slice(0, 28);
      if (!name) return null;

      const created: UserPreset = {
        id: `preset-${Date.now()}`,
        name,
        cpuMode: input.cpuMode,
        cpuCustomPct:
          input.cpuMode === "custom"
            ? Math.max(50, Math.min(100, Math.round(input.cpuCustomPct ?? 85)))
            : undefined,
        fanMode: input.fanMode,
        fanSpeedPct: sanitizeFanSpeeds(input.fanSpeedPct, input.fanMode),
      };

      let added = false;
      setPresets((prev) => {
        if (prev.length >= MAX_USER_PRESETS) return prev;
        added = true;
        return [...prev, created];
      });

      return added ? created : null;
    },
    [],
  );

  const saveCurrentAsPreset = useCallback(
    (rawName: string, hardware: HardwareState): UserPreset | null => {
      const name = rawName.trim().slice(0, 28);
      if (!name) return null;

      const created: UserPreset = {
        id: `preset-${Date.now()}`,
        name,
        cpuMode: hardware.cpuLimitMode,
        cpuCustomPct:
          hardware.cpuLimitMode === "custom"
            ? Math.max(50, Math.min(100, hardware.cpuMaxPerfPct))
            : undefined,
        fanMode: hardware.fanMode,
        fanSpeedPct: [hardware.fanSpeedPct[0], hardware.fanSpeedPct[1]],
      };

      let added = false;
      setPresets((prev) => {
        if (prev.length >= MAX_USER_PRESETS) return prev;
        added = true;
        return [...prev, created];
      });

      return added ? created : null;
    },
    [],
  );

  const overwritePresetWithCurrent = useCallback(
    (id: string, rawName: string, hardware: HardwareState) => {
      const trimmed = rawName.trim().slice(0, 28);
      setPresets((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                name: trimmed || p.name,
                cpuMode: hardware.cpuLimitMode,
                cpuCustomPct:
                  hardware.cpuLimitMode === "custom"
                    ? Math.max(50, Math.min(100, hardware.cpuMaxPerfPct))
                    : undefined,
                fanMode: hardware.fanMode,
                fanSpeedPct: [hardware.fanSpeedPct[0], hardware.fanSpeedPct[1]],
              }
            : p,
        ),
      );
    },
    [],
  );

  const renamePreset = useCallback((id: string, rawName: string) => {
    const trimmed = rawName.trim().slice(0, 28);
    if (!trimmed) return;
    setPresets((prev) =>
      prev.map((p) => (p.id === id ? { ...p, name: trimmed } : p)),
    );
  }, []);

  const deletePreset = useCallback((id: string) => {
    setPresets((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const resetPresets = useCallback(() => {
    setPresets(DEFAULT_USER_PRESETS);
  }, []);

  return {
    presets,
    canAddMore: presets.length < MAX_USER_PRESETS,
    createPreset,
    saveCurrentAsPreset,
    overwritePresetWithCurrent,
    renamePreset,
    deletePreset,
    resetPresets,
  };
}
