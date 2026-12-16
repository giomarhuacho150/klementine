import { useCallback, useEffect, useState } from "react";

export type PortadaWidgetId =
  | "cpu"
  | "gpu"
  | "fans"
  | "system"
  | "cpuControl"
  | "clock";

export const MIN_WIDGET_SCALE = 0.85;
export const MAX_WIDGET_SCALE = 1.3;
export const WIDGET_SCALE_STEP = 0.05;

export interface WidgetPlacement {
  visible: boolean;
  /** Fracción 0..1 del recorrido horizontal seguro (canvasW - scaledW) */
  xPct: number;
  /** Fracción 0..1 del recorrido vertical seguro (canvasH - scaledH) */
  yPct: number;
  /** Escala individual de la tarjeta (0.85..1.30, por defecto 1) */
  scale: number;
}

export interface PortadaLayoutState {
  customized: boolean;
  snapSoundEnabled: boolean;
  widgets: Record<PortadaWidgetId, WidgetPlacement>;
}

const STORAGE_KEY = "klementine.portadaLayout.v1";

export const WIDGET_CATALOG: { id: PortadaWidgetId; label: string }[] = [
  { id: "cpu", label: "CPU" },
  { id: "gpu", label: "GPU" },
  { id: "fans", label: "Ventiladores" },
  { id: "system", label: "Sistema" },
  { id: "cpuControl", label: "Control CPU" },
  { id: "clock", label: "Reloj" },
];

export const DEFAULT_PORTADA_LAYOUT: PortadaLayoutState = {
  customized: false,
  snapSoundEnabled: true,
  widgets: {
    cpu: { visible: true, xPct: 1, yPct: 0.06, scale: 1 },
    gpu: { visible: true, xPct: 1, yPct: 0.28, scale: 1 },
    fans: { visible: true, xPct: 1, yPct: 0.52, scale: 1 },
    system: { visible: true, xPct: 1, yPct: 0.86, scale: 1 },
    cpuControl: { visible: false, xPct: 0, yPct: 0.34, scale: 1 },
    clock: { visible: false, xPct: 0, yPct: 0.06, scale: 1 },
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

function loadLayout(): PortadaLayoutState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PORTADA_LAYOUT;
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
    ) => {
      setLayout((prev) => {
        const nextWidgets = { ...prev.widgets };
        for (const [id, pos] of Object.entries(positions) as [
          PortadaWidgetId,
          { xPct: number; yPct: number },
        ][]) {
          if (!pos) continue;
          nextWidgets[id] = {
            ...nextWidgets[id],
            xPct: clamp01(pos.xPct, nextWidgets[id].xPct),
            yPct: clamp01(pos.yPct, nextWidgets[id].yPct),
          };
        }
        return {
          ...prev,
          customized: true,
          widgets: nextWidgets,
        };
      });
    },
    [],
  );

  const toggleWidget = useCallback((id: PortadaWidgetId) => {
    setLayout((prev) => ({
      ...prev,
      customized: true,
      widgets: {
        ...prev.widgets,
        [id]: {
          ...prev.widgets[id],
          visible: !prev.widgets[id].visible,
        },
      },
    }));
  }, []);

  const moveWidget = useCallback(
    (id: PortadaWidgetId, xPct: number, yPct: number) => {
      setLayout((prev) => ({
        ...prev,
        customized: true,
        widgets: {
          ...prev.widgets,
          [id]: {
            ...prev.widgets[id],
            xPct: clamp01(xPct, prev.widgets[id].xPct),
            yPct: clamp01(yPct, prev.widgets[id].yPct),
          },
        },
      }));
    },
    [],
  );

  const setWidgetScale = useCallback(
    (id: PortadaWidgetId, nextScale: number) => {
      setLayout((prev) => ({
        ...prev,
        customized: true,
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
    toggleWidget,
    moveWidget,
    setWidgetScale,
    toggleSnapSound,
    resetLayout,
  };
}
