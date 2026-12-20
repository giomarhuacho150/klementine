import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type {
  CpuLimitMode,
  FanModeId,
  HardwareState,
  UserPreset,
} from "../types/system";

const PRESETS_STORAGE_KEY = "klementine.userPresets.v1";
export const MAX_USER_PRESETS = 4;

export const DEFAULT_USER_PRESETS: UserPreset[] = [
  {
    id: "preset-gaming",
    name: "Modo Juego",
    cpuMode: "gaming",
    fanMode: "breeze",
    fanSpeedPct: [50, 50],
  },
  {
    id: "preset-night",
    name: "Noche silenciosa",
    cpuMode: "eco",
    fanMode: "auto",
    fanSpeedPct: [0, 0],
  },
];

function isValidCpuMode(val: unknown): val is CpuLimitMode {
  return (
    val === "eco" || val === "gaming" || val === "turbo" || val === "custom"
  );
}

function isValidFanMode(val: unknown): val is FanModeId {
  return (
    val === "auto" || val === "breeze" || val === "turbo" || val === "manual"
  );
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
      if (
        !name ||
        !isValidCpuMode(obj.cpuMode) ||
        !isValidFanMode(obj.fanMode)
      ) {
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
      ? "Silencio"
      : preset.cpuMode === "gaming"
        ? "Equilibrado"
        : preset.cpuMode === "turbo"
          ? "Turbo"
          : `CPU ${preset.cpuCustomPct ?? 85}%`;

  const fanLabel =
    preset.fanMode === "auto"
      ? "Auto"
      : preset.fanMode === "breeze"
        ? "Brisa 50%"
        : preset.fanMode === "turbo"
          ? "Max Fan"
          : preset.fanSpeedPct[0] === preset.fanSpeedPct[1]
            ? `Fan ${preset.fanSpeedPct[0]}%`
            : `Fan ${preset.fanSpeedPct[0]}%/${preset.fanSpeedPct[1]}%`;

  return `${cpuLabel} · ${fanLabel}`;
}

export function doesHardwareMatchPreset(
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

  if (preset.fanMode === "auto") {
    return hardware.fanMode === "auto";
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

export async function revertPresetToBalancedAuto(): Promise<HardwareState> {
  return invoke<HardwareState>("set_power_mode", { mode: "balanced" });
}

export function useUserPresets() {
  const [presets, setPresets] = useState<UserPreset[]>(loadUserPresets);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
    } catch (err) {
      console.error("No se pudieron guardar los perfiles rápidos:", err);
    }
  }, [presets]);

  const clearActivePreset = useCallback(() => {
    setActivePresetId(null);
  }, []);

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

  const updatePreset = useCallback(
    (
      id: string,
      input: {
        name: string;
        cpuMode: CpuLimitMode;
        cpuCustomPct?: number;
        fanMode: FanModeId;
        fanSpeedPct: [number, number];
      },
    ) => {
      const name = input.name.trim().slice(0, 28);
      if (!name) return;
      setPresets((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                name,
                cpuMode: input.cpuMode,
                cpuCustomPct:
                  input.cpuMode === "custom"
                    ? Math.max(
                        50,
                        Math.min(100, Math.round(input.cpuCustomPct ?? 85)),
                      )
                    : undefined,
                fanMode: input.fanMode,
                fanSpeedPct: sanitizeFanSpeeds(
                  input.fanSpeedPct,
                  input.fanMode,
                ),
              }
            : p,
        ),
      );
      setActivePresetId((curr) => (curr === id ? null : curr));
    },
    [],
  );

  const deletePreset = useCallback((id: string) => {
    setPresets((prev) => prev.filter((p) => p.id !== id));
    setActivePresetId((curr) => (curr === id ? null : curr));
  }, []);

  const resetPresets = useCallback(() => {
    setPresets(DEFAULT_USER_PRESETS);
    setActivePresetId(null);
  }, []);

  return {
    presets,
    activePresetId,
    setActivePresetId,
    clearActivePreset,
    canAddMore: presets.length < MAX_USER_PRESETS,
    createPreset,
    updatePreset,
    deletePreset,
    resetPresets,
  };
}
