import { useCallback, useEffect, useRef, useState } from "react";
import { hydrateUiState, patchUiState } from "../utils/uiStateStore";

export type PortadaWidgetId =
  | "cpu"
  | "gpu"
  | "fans"
  | "system"
  | "clock"
  | "music"
  | "apps"
  | "audio";

export const MIN_WIDGET_SCALE = 0.85;
export const MAX_WIDGET_SCALE = 1.25;
export const WIDGET_SCALE_STEP = 0.05;

export const COMPACT_VIEWPORT_WIDTH = 1320;
export const COMPACT_VIEWPORT_HEIGHT = 860;
export const NARROW_VIEWPORT_WIDTH = 1140;

export const WIDGET_FALLBACK_DIMENSIONS: Record<
  PortadaWidgetId,
  { width: number; height: number }
> = {
  cpu: { width: 372, height: 96 },
  gpu: { width: 372, height: 96 },
  fans: { width: 372, height: 158 },
  system: { width: 372, height: 184 },
  clock: { width: 256, height: 112 },
  music: { width: 324, height: 116 },
  apps: { width: 340, height: 224 },
  audio: { width: 324, height: 132 },
};

export const WIDGET_COMPACT_FALLBACK_DIMENSIONS: Record<
  PortadaWidgetId,
  { width: number; height: number }
> = {
  cpu: { width: 312, height: 78 },
  gpu: { width: 312, height: 78 },
  fans: { width: 312, height: 136 },
  system: { width: 312, height: 156 },
  clock: { width: 196, height: 84 },
  music: { width: 286, height: 104 },
  apps: { width: 296, height: 176 },
  audio: { width: 286, height: 118 },
};

export function getWidgetFallbackDimensions(
  id: PortadaWidgetId,
  compact: boolean,
): { width: number; height: number } {
  return compact
    ? WIDGET_COMPACT_FALLBACK_DIMENSIONS[id]
    : WIDGET_FALLBACK_DIMENSIONS[id];
}

export interface WidgetPlacement {
  visible: boolean;
  /** Coordenada horizontal normalizada (0..1 respecto al ancho del lienzo para el borde izquierdo, o 1 = pegado a la derecha) */
  xPct: number;
  /** Coordenada vertical normalizada (0..1 respecto al alto del lienzo para el borde superior) */
  yPct: number;
  /** Escala individual de la tarjeta (0.85..1.25, por defecto 1) */
  scale: number;
}

export interface PortadaLayoutState {
  customized: boolean;
  snapSoundEnabled: boolean;
  order: PortadaWidgetId[];
  widgets: Record<PortadaWidgetId, WidgetPlacement>;
}

const STORAGE_KEY = "klementine.portadaLayout.v2";
const LEGACY_STORAGE_KEY = "klementine.portadaLayout.v1";

export const WIDGET_CATALOG: { id: PortadaWidgetId; label: string }[] = [
  { id: "cpu", label: "CPU" },
  { id: "gpu", label: "GPU" },
  { id: "fans", label: "Ventiladores" },
  { id: "system", label: "Sistema" },
  { id: "clock", label: "Reloj" },
  { id: "music", label: "Música" },
  { id: "apps", label: "Apps abiertas" },
  { id: "audio", label: "Audio" },
];

export const DEFAULT_WIDGET_ORDER: PortadaWidgetId[] = [
  "cpu",
  "gpu",
  "fans",
  "system",
  "clock",
  "apps",
  "music",
  "audio",
];

export const DEFAULT_PORTADA_LAYOUT: PortadaLayoutState = {
  customized: false,
  snapSoundEnabled: true,
  order: DEFAULT_WIDGET_ORDER,
  widgets: {
    cpu: { visible: true, xPct: 1, yPct: 0.04, scale: 1 },
    gpu: { visible: true, xPct: 1, yPct: 0.19, scale: 1 },
    fans: { visible: true, xPct: 1, yPct: 0.34, scale: 1 },
    system: { visible: true, xPct: 1, yPct: 0.6, scale: 1 },
    clock: { visible: true, xPct: 0, yPct: 0.02, scale: 1 },
    apps: { visible: false, xPct: 0, yPct: 0.25, scale: 1 },
    music: { visible: false, xPct: 0, yPct: 0.6, scale: 1 },
    audio: { visible: false, xPct: 0, yPct: 0.78, scale: 1 },
  },
};

function cloneDefaultLayout(snapSoundEnabled = true): PortadaLayoutState {
  return {
    customized: false,
    snapSoundEnabled,
    order: [...DEFAULT_WIDGET_ORDER],
    widgets: {
      cpu: { ...DEFAULT_PORTADA_LAYOUT.widgets.cpu },
      gpu: { ...DEFAULT_PORTADA_LAYOUT.widgets.gpu },
      fans: { ...DEFAULT_PORTADA_LAYOUT.widgets.fans },
      system: { ...DEFAULT_PORTADA_LAYOUT.widgets.system },
      clock: { ...DEFAULT_PORTADA_LAYOUT.widgets.clock },
      apps: { ...DEFAULT_PORTADA_LAYOUT.widgets.apps },
      music: { ...DEFAULT_PORTADA_LAYOUT.widgets.music },
      audio: { ...DEFAULT_PORTADA_LAYOUT.widgets.audio },
    },
  };
}

const layoutSubscribers = new Set<(next: PortadaLayoutState) => void>();

function writeLayoutEverywhere(next: PortadaLayoutState, immediate: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignorar errores de cuota
  }
  patchUiState({ portadaLayout: next }, immediate);
}

/**
 * Restablece el diseño de portada de forma síncrona y atómica:
 * actualiza React vivo, localStorage y ui-state.json en disco al instante
 * para que entrar/salir de Modo Píldora conserve siempre el estado limpio.
 */
export function resetPortadaLayoutNow(): PortadaLayoutState {
  const current = loadLayoutFromLocalStorage();
  const next = cloneDefaultLayout(current.snapSoundEnabled);
  writeLayoutEverywhere(next, true);
  for (const listener of layoutSubscribers) {
    listener(next);
  }
  return next;
}

function clamp01(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function clampScale(value: unknown, fallback = 1): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const stepped = Math.round(value / WIDGET_SCALE_STEP) * WIDGET_SCALE_STEP;
  return Number(
    Math.max(MIN_WIDGET_SCALE, Math.min(MAX_WIDGET_SCALE, stepped)).toFixed(2),
  );
}

function sanitizeOrder(rawOrder: unknown): PortadaWidgetId[] {
  const validIds = new Set<PortadaWidgetId>(DEFAULT_WIDGET_ORDER);
  const seen = new Set<PortadaWidgetId>();
  const result: PortadaWidgetId[] = [];

  if (Array.isArray(rawOrder)) {
    for (const item of rawOrder) {
      if (
        typeof item === "string" &&
        validIds.has(item as PortadaWidgetId) &&
        !seen.has(item as PortadaWidgetId)
      ) {
        const id = item as PortadaWidgetId;
        seen.add(id);
        result.push(id);
      }
    }
  }

  for (const id of DEFAULT_WIDGET_ORDER) {
    if (!seen.has(id)) {
      result.push(id);
    }
  }

  return result;
}

export function sanitizePortadaLayout(
  parsed: Partial<PortadaLayoutState> | null | undefined,
): PortadaLayoutState {
  if (!parsed || typeof parsed !== "object") {
    return DEFAULT_PORTADA_LAYOUT;
  }

  const rawWidgets =
    (parsed.widgets as Record<string, Partial<WidgetPlacement>> | undefined) ??
    {};

  const widgets = { ...DEFAULT_PORTADA_LAYOUT.widgets };
  for (const { id } of WIDGET_CATALOG) {
    const def = DEFAULT_PORTADA_LAYOUT.widgets[id];
    const item = rawWidgets[id];
    if (item && typeof item === "object") {
      widgets[id] = {
        visible:
          typeof item.visible === "boolean" ? item.visible : def.visible,
        xPct: clamp01(item.xPct, def.xPct),
        yPct: clamp01(item.yPct, def.yPct),
        scale: clampScale(item.scale, def.scale),
      };
    }
  }

  return {
    customized: Boolean(parsed.customized),
    snapSoundEnabled:
      typeof parsed.snapSoundEnabled === "boolean"
        ? parsed.snapSoundEnabled
        : true,
    order: sanitizeOrder(parsed.order),
    widgets,
  };
}

export function loadLayoutFromLocalStorage(): PortadaLayoutState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      // Migración limpia desde v1: conserva preferencia de sonido y visibilidad de widgets válidos
      const legacyRaw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
      if (!legacyRaw) return DEFAULT_PORTADA_LAYOUT;
      const legacy = JSON.parse(legacyRaw) as {
        snapSoundEnabled?: unknown;
        widgets?: Record<string, Partial<WidgetPlacement>>;
      };
      const migratedWidgets = { ...DEFAULT_PORTADA_LAYOUT.widgets };
      for (const { id } of WIDGET_CATALOG) {
        const legacyItem = legacy.widgets?.[id];
        if (legacyItem && typeof legacyItem === "object") {
          migratedWidgets[id] = {
            ...migratedWidgets[id],
            visible:
              typeof legacyItem.visible === "boolean"
                ? legacyItem.visible
                : migratedWidgets[id].visible,
            scale: clampScale(legacyItem.scale, 1),
          };
        }
      }
      return {
        ...DEFAULT_PORTADA_LAYOUT,
        snapSoundEnabled:
          typeof legacy.snapSoundEnabled === "boolean"
            ? legacy.snapSoundEnabled
            : true,
        widgets: migratedWidgets,
      };
    }

    return sanitizePortadaLayout(
      JSON.parse(raw) as Partial<PortadaLayoutState>,
    );
  } catch {
    return DEFAULT_PORTADA_LAYOUT;
  }
}

export function usePortadaWidgets() {
  const [layout, setLayout] = useState<PortadaLayoutState>(
    loadLayoutFromLocalStorage,
  );
  const hydratedRef = useRef(false);

  useEffect(() => {
    layoutSubscribers.add(setLayout);
    let cancelled = false;
    void hydrateUiState().then((disk) => {
      if (cancelled) return;
      hydratedRef.current = true;
      setLayout(sanitizePortadaLayout(disk.portadaLayout));
    });
    return () => {
      cancelled = true;
      layoutSubscribers.delete(setLayout);
    };
  }, []);

  const persistLayout = useCallback(
    (next: PortadaLayoutState, immediate = false) => {
      if (immediate || hydratedRef.current) {
        writeLayoutEverywhere(next, immediate);
      } else {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignorar errores de cuota
        }
      }
    },
    [],
  );

  const snapshotPositions = useCallback(
    (
      positions: Partial<
        Record<PortadaWidgetId, { xPct: number; yPct: number }>
      >,
      markCustomized = false,
    ) => {
      setLayout((prev) => {
        const nextWidgets = { ...prev.widgets };
        for (const [id, pos] of Object.entries(positions) as [
          PortadaWidgetId,
          { xPct: number; yPct: number },
        ][]) {
          if (!pos || !(id in nextWidgets)) continue;
          nextWidgets[id] = {
            ...nextWidgets[id],
            xPct: clamp01(pos.xPct, nextWidgets[id].xPct),
            yPct: clamp01(pos.yPct, nextWidgets[id].yPct),
          };
        }
        const next: PortadaLayoutState = {
          ...prev,
          customized: prev.customized || markCustomized,
          widgets: nextWidgets,
        };
        persistLayout(next, false);
        return next;
      });
    },
    [persistLayout],
  );

  const commitCanvasDrop = useCallback(
    (
      positions: Partial<
        Record<PortadaWidgetId, { xPct: number; yPct: number }>
      >,
      nextOrder?: PortadaWidgetId[],
    ) => {
      setLayout((prev) => {
        const nextWidgets = { ...prev.widgets };
        for (const [id, pos] of Object.entries(positions) as [
          PortadaWidgetId,
          { xPct: number; yPct: number },
        ][]) {
          if (!pos || !(id in nextWidgets)) continue;
          nextWidgets[id] = {
            ...nextWidgets[id],
            xPct: clamp01(pos.xPct, nextWidgets[id].xPct),
            yPct: clamp01(pos.yPct, nextWidgets[id].yPct),
          };
        }
        const next: PortadaLayoutState = {
          ...prev,
          customized: true,
          order: nextOrder ? sanitizeOrder(nextOrder) : prev.order,
          widgets: nextWidgets,
        };
        persistLayout(next, true);
        return next;
      });
    },
    [persistLayout],
  );

  const toggleWidget = useCallback(
    (
      id: PortadaWidgetId,
      placementOverride?: { xPct: number; yPct: number },
    ) => {
      setLayout((prev) => {
        const nextVisible = !prev.widgets[id].visible;
        const current = prev.widgets[id];
        const next: PortadaLayoutState = {
          ...prev,
          widgets: {
            ...prev.widgets,
            [id]: {
              ...current,
              visible: nextVisible,
              xPct:
                nextVisible && placementOverride
                  ? clamp01(placementOverride.xPct, current.xPct)
                  : current.xPct,
              yPct:
                nextVisible && placementOverride
                  ? clamp01(placementOverride.yPct, current.yPct)
                  : current.yPct,
            },
          },
        };
        persistLayout(next, true);
        return next;
      });
    },
    [persistLayout],
  );

  const setWidgetScale = useCallback(
    (id: PortadaWidgetId, nextScale: number) => {
      setLayout((prev) => {
        const next: PortadaLayoutState = {
          ...prev,
          widgets: {
            ...prev.widgets,
            [id]: {
              ...prev.widgets[id],
              scale: clampScale(nextScale, prev.widgets[id].scale),
            },
          },
        };
        persistLayout(next, false);
        return next;
      });
    },
    [persistLayout],
  );

  const toggleSnapSound = useCallback(() => {
    setLayout((prev) => {
      const next: PortadaLayoutState = {
        ...prev,
        snapSoundEnabled: !prev.snapSoundEnabled,
      };
      persistLayout(next, true);
      return next;
    });
  }, [persistLayout]);

  const resetLayout = useCallback(() => {
    setLayout((prev) => {
      const next = cloneDefaultLayout(prev.snapSoundEnabled);
      writeLayoutEverywhere(next, true);
      return next;
    });
  }, []);

  return {
    layout,
    snapshotPositions,
    commitCanvasDrop,
    toggleWidget,
    setWidgetScale,
    toggleSnapSound,
    resetLayout,
  };
}
