import { useCallback, useEffect, useState } from "react";

export type PortadaWidgetId = "cpu" | "gpu" | "fans" | "system" | "clock";

export const MIN_WIDGET_SCALE = 0.85;
export const MAX_WIDGET_SCALE = 1.25;
export const WIDGET_SCALE_STEP = 0.05;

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
];

export const DEFAULT_WIDGET_ORDER: PortadaWidgetId[] = [
  "cpu",
  "gpu",
  "fans",
  "system",
  "clock",
];

export const DEFAULT_PORTADA_LAYOUT: PortadaLayoutState = {
  customized: false,
  snapSoundEnabled: true,
  order: DEFAULT_WIDGET_ORDER,
  widgets: {
    cpu: { visible: true, xPct: 1, yPct: 0.14, scale: 1 },
    gpu: { visible: true, xPct: 1, yPct: 0.27, scale: 1 },
    fans: { visible: true, xPct: 1, yPct: 0.4, scale: 1 },
    system: { visible: true, xPct: 1, yPct: 0.61, scale: 1 },
    clock: { visible: false, xPct: 0, yPct: 0.02, scale: 1 },
  },
};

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

function loadLayout(): PortadaLayoutState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      // Migración limpia desde v1: conserva preferencia de sonido y visibilidad de widgets válidos (ignorando cpuControl eliminado)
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

    const parsed = JSON.parse(raw) as Partial<PortadaLayoutState>;
    const rawWidgets =
      parsed.widgets ?? ({} as Record<string, Partial<WidgetPlacement>>);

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
  } catch {
    return DEFAULT_PORTADA_LAYOUT;
  }
}

export function usePortadaWidgets() {
  const [layout, setLayout] = useState<PortadaLayoutState>(loadLayout);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Ignorar errores de cuota
    }
  }, [layout]);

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
        return {
          ...prev,
          customized: prev.customized || markCustomized,
          widgets: nextWidgets,
        };
      });
    },
    [],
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
        return {
          ...prev,
          customized: true,
          order: nextOrder ? sanitizeOrder(nextOrder) : prev.order,
          widgets: nextWidgets,
        };
      });
    },
    [],
  );

  const toggleWidget = useCallback(
    (
      id: PortadaWidgetId,
      placementOverride?: { xPct: number; yPct: number },
    ) => {
      setLayout((prev) => {
        const nextVisible = !prev.widgets[id].visible;
        const current = prev.widgets[id];
        return {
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
      });
    },
    [],
  );

  const setWidgetScale = useCallback(
    (id: PortadaWidgetId, nextScale: number) => {
      setLayout((prev) => ({
        ...prev,
        widgets: {
          ...prev.widgets,
          [id]: {
            ...prev.widgets[id],
            scale: clampScale(nextScale, prev.widgets[id].scale),
          },
        },
      }));
    },
    [],
  );

  const toggleSnapSound = useCallback(() => {
    setLayout((prev) => ({
      ...prev,
      snapSoundEnabled: !prev.snapSoundEnabled,
    }));
  }, []);

  const resetLayout = useCallback(() => {
    setLayout((prev) => ({
      ...DEFAULT_PORTADA_LAYOUT,
      snapSoundEnabled: prev.snapSoundEnabled,
    }));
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
