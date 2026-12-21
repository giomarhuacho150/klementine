import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppProfileRule,
  CpuLimitMode,
  FanArbiterSnapshot,
  FanModeId,
  HardwareState,
  UserPreset,
} from "../types/system";
import { hydrateUiState, patchUiState } from "../utils/uiStateStore";

const PRESETS_STORAGE_KEY = "klementine.userPresets.v1";
export const MAX_USER_PRESETS = 4;

export const DEFAULT_USER_PRESETS: UserPreset[] = [
  {
    id: "preset-gaming",
    name: "Modo Juego",
    cpuMode: "gaming",
    fanMode: "breeze",
    fanSpeedPct: [55, 55],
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
    val === "auto" ||
    val === "curve" ||
    val === "breeze" ||
    val === "turbo" ||
    val === "max" ||
    val === "manual"
  );
}

function sanitizeFanSpeeds(raw: unknown, fanMode: FanModeId): [number, number] {
  if (fanMode === "auto" || fanMode === "curve") return [0, 0];
  if (fanMode === "breeze") return [55, 55];
  if (fanMode === "turbo") return [85, 85];
  if (fanMode === "max") return [100, 100];

  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    typeof raw[0] === "number" &&
    typeof raw[1] === "number"
  ) {
    return [
      Math.max(20, Math.min(100, Math.round(raw[0]))),
      Math.max(20, Math.min(100, Math.round(raw[1]))),
    ];
  }
  return [55, 55];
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

      // Migración limpia de presets antiguos v1.2.5:
      // - legacy turbo [100, 100] -> max [100, 100]
      // - legacy breeze [50, 50] -> breeze [55, 55]
      let normalizedFanMode: FanModeId = obj.fanMode;
      const rawPair = Array.isArray(obj.fanSpeedPct) ? obj.fanSpeedPct : null;
      if (
        normalizedFanMode === "turbo" &&
        rawPair &&
        rawPair[0] === 100 &&
        rawPair[1] === 100
      ) {
        normalizedFanMode = "max";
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
        fanMode: normalizedFanMode,
        fanSpeedPct: sanitizeFanSpeeds(obj.fanSpeedPct, normalizedFanMode),
      });
      if (valid.length >= MAX_USER_PRESETS) break;
    }

    return valid.length > 0 ? valid : DEFAULT_USER_PRESETS;
  } catch {
    return DEFAULT_USER_PRESETS;
  }
}

export function formatPresetSummary(
  preset: UserPreset,
  lang: "es" | "en" = "es",
): string {
  const en = lang === "en";
  const cpuLabel =
    preset.cpuMode === "eco"
      ? en
        ? "Quiet"
        : "Silencio"
      : preset.cpuMode === "gaming"
        ? en
          ? "Balanced"
          : "Equilibrado"
        : preset.cpuMode === "turbo"
          ? "Turbo"
          : `CPU ${preset.cpuCustomPct ?? 85}%`;

  const fanLabel =
    preset.fanMode === "auto"
      ? "Auto"
      : preset.fanMode === "curve"
        ? en
          ? "Curve"
          : "Curva"
        : preset.fanMode === "breeze"
          ? en
            ? "Breeze 55%"
            : "Brisa 55%"
          : preset.fanMode === "turbo"
            ? "Turbo 85%"
            : preset.fanMode === "max"
              ? "Max Fan"
              : preset.fanSpeedPct[0] === preset.fanSpeedPct[1]
                ? `Manual ${preset.fanSpeedPct[0]}%`
                : `Manual ${preset.fanSpeedPct[0]}%/${preset.fanSpeedPct[1]}%`;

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

  const canControlFans =
    hardware.fanControlWritable ?? hardware.nitroSenseAvailable;
  if (!canControlFans) {
    return true;
  }

  if (preset.fanMode === "auto") {
    return hardware.fanMode === "auto" && !hardware.maxFan;
  }
  if (preset.fanMode === "curve") {
    return hardware.fanMode === "curve";
  }
  if (preset.fanMode === "breeze") {
    return hardware.fanMode === "breeze";
  }
  if (preset.fanMode === "turbo") {
    return hardware.fanMode === "turbo";
  }
  if (preset.fanMode === "max") {
    return hardware.maxFan || hardware.fanMode === "max";
  }

  return (
    hardware.fanMode === "manual" &&
    hardware.fanSpeedPct[0] === preset.fanSpeedPct[0] &&
    hardware.fanSpeedPct[1] === preset.fanSpeedPct[1]
  );
}

export async function applyUserPresetToHardware(
  preset: UserPreset,
  canControlFans: boolean,
): Promise<HardwareState> {
  // 1. Aplica primero solo el límite de CPU (sin tocar ventiladores ni provocar picos)
  let latest = await invoke<HardwareState>("set_cpu_limit", {
    mode: preset.cpuMode,
    customPct:
      preset.cpuMode === "custom" ? (preset.cpuCustomPct ?? 85) : null,
  });

  // 2. Aplica el modo de ventilación a través del árbitro unificado para mantener sincronía exacta
  if (canControlFans) {
    const snap = await invoke<FanArbiterSnapshot>("set_fan_arbiter_mode", {
      request: {
        mode: preset.fanMode,
        percent:
          preset.fanMode === "manual" ? preset.fanSpeedPct[0] : null,
      },
    });
    latest = snap.hardware;
  }

  return latest;
}

export async function revertPresetToBalancedAuto(): Promise<HardwareState> {
  return invoke<HardwareState>("set_power_mode", { mode: "balanced" });
}

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function useUserPresets() {
  const [presets, setPresets] = useState<UserPreset[]>(loadUserPresets);
  const presetsRef = useRef<UserPreset[]>(presets);
  presetsRef.current = presets;
  const [appRules, setAppRules] = useState<AppProfileRule[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const hydratedRef = useRef(false);

  // Hidrata reglas por app y perfiles sincronizados desde ui-state.json
  useEffect(() => {
    let cancelled = false;
    void hydrateUiState().then((disk) => {
      if (cancelled) return;
      hydratedRef.current = true;
      setAppRules(disk.appProfileRules ?? []);
      if (disk.userPresets && disk.userPresets.length > 0) {
        setPresets(disk.userPresets.slice(0, MAX_USER_PRESETS));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
    } catch (err) {
      console.error("No se pudieron guardar los perfiles rápidos:", err);
    }
    if (hydratedRef.current) {
      patchUiState({ userPresets: presets, appProfileRules: appRules }, false);
      if (isInTauri()) {
        void invoke("sync_app_profile_rules", {
          rules: appRules,
          presets,
        }).catch(() => {});
      }
    }
  }, [appRules, presets]);

  const setRuleForPreset = useCallback(
    (
      presetId: string,
      binding: { appName: string; matchKey: string } | null,
    ) => {
      setAppRules((prev) => {
        const filtered = prev.filter((r) => r.presetId !== presetId);
        if (!binding) return filtered;
        const appName = binding.appName.trim().slice(0, 48);
        const matchKey = binding.matchKey.trim().slice(0, 64);
        if (!appName || !matchKey) return filtered;
        return [
          ...filtered,
          {
            id: `rule-${presetId}`,
            appName,
            matchKey,
            presetId,
            enabled: true,
          },
        ];
      });
    },
    [],
  );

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

      if (presetsRef.current.length >= MAX_USER_PRESETS) {
        return null;
      }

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

      setPresets((prev) =>
        prev.length >= MAX_USER_PRESETS ? prev : [...prev, created],
      );

      return created;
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
    setAppRules((prev) => prev.filter((r) => r.presetId !== id));
    setActivePresetId((curr) => (curr === id ? null : curr));
  }, []);

  const resetPresets = useCallback(() => {
    setPresets(DEFAULT_USER_PRESETS);
    setAppRules([]);
    setActivePresetId(null);
  }, []);

  return {
    presets,
    appRules,
    setRuleForPreset,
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
