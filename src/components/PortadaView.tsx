import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  MAX_WIDGET_SCALE,
  MIN_WIDGET_SCALE,
  usePortadaWidgets,
  WIDGET_CATALOG,
  WIDGET_SCALE_STEP,
  type PortadaWidgetId,
} from "../hooks/usePortadaWidgets";
import { formatRecordingDuration } from "../hooks/useScreenRecorder";
import {
  formatPresetSummary,
  MAX_USER_PRESETS,
} from "../hooks/useUserPresets";
import {
  computeMagneticSnap,
  playSnapTick,
  resolveReflowedWidgetRects,
  settleDroppedColumnLayout,
  WIDGET_STACK_GAP_PX,
  type SnapGuideLine,
  type WidgetRect,
} from "../utils/snapGuides";
import type {
  CpuLimitMode,
  FanModeId,
  PowerModeId,
  RecorderFinishedEvent,
  RecorderStatus,
  RecordingMode,
  SystemMetrics,
  SystemProfile,
  UserPreset,
  WallpaperSlide,
} from "../types/system";
import { getHumanTempLabel } from "../utils/temperatures";
import { FanBladeIcon } from "./ui/FanBladeIcon";

interface PortadaViewProps {
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  currentSlide: WallpaperSlide | null;
  totalSlides: number;
  folderName: string | null;
  presets: UserPreset[];
  activePresetId: string | null;
  busyPresetId: string | null;
  canAddPreset: boolean;
  editLayoutMode: boolean;
  onExitEditLayout: () => void;
  recorderStatus: RecorderStatus;
  liveElapsedSecs: number;
  recorderFinished: RecorderFinishedEvent | null;
  recorderMissingMsg: string | null;
  hardwareNotice: string | null;
  onPreviousWallpaper: () => void;
  onNextWallpaper: () => void;
  onSelectWallpaperFolder: () => void;
  onSelectPowerMode: (mode: PowerModeId) => Promise<void>;
  onSetCpuLimit: (mode: Exclude<CpuLimitMode, "custom">) => Promise<void>;
  onToggleCpuTurbo: () => Promise<void>;
  onSetFanSpeeds: (
    cpuPct: number,
    gpuPct: number,
    label: string,
  ) => Promise<void>;
  onToggleBatteryLimiter: () => Promise<void>;
  onToggleMaxFan: () => Promise<void>;
  onTogglePreset: (preset: UserPreset) => Promise<void>;
  onCreatePreset: (input: {
    name: string;
    cpuMode: CpuLimitMode;
    cpuCustomPct?: number;
    fanMode: FanModeId;
    fanSpeedPct: [number, number];
  }) => UserPreset | null;
  onUpdatePreset: (
    id: string,
    input: {
      name: string;
      cpuMode: CpuLimitMode;
      cpuCustomPct?: number;
      fanMode: FanModeId;
      fanSpeedPct: [number, number];
    },
  ) => void;
  onDeletePreset: (id: string) => void;
  onResetPresets: () => void;
  onStartRecording: (mode: RecordingMode) => Promise<void>;
  onTogglePauseRecording: () => Promise<void>;
  onStopRecording: () => Promise<void>;
  onLaunchSpectacle: () => Promise<void>;
  onOpenRecordingsFolder: () => Promise<void>;
  onOpenRecordingFile: (path: string) => Promise<void>;
  onDismissRecorderFinished: () => void;
  onDismissRecorderMissing: () => void;
  onOpenComponents: () => void;
  onEnterMiniPill: () => void;
}

const POWER_MODES: { id: PowerModeId; label: string; title: string }[] = [
  { id: "quiet", label: "Silencio", title: "Menor consumo y ruido" },
  { id: "balanced", label: "Equilibrado", title: "Uso diario y juegos" },
  { id: "turbo", label: "Turbo", title: "Máximo rendimiento" },
];

const CPU_INLINE_MODES: {
  id: Exclude<CpuLimitMode, "custom">;
  label: string;
  pctHint: string;
}[] = [
  { id: "eco", label: "Silencio", pctHint: "50%" },
  { id: "gaming", label: "Equilibrado", pctHint: "90%" },
  { id: "turbo", label: "Turbo", pctHint: "100%" },
];

const FAN_MODES: { id: FanModeId; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "breeze", label: "Brisa" },
  { id: "turbo", label: "Turbo" },
  { id: "manual", label: "Manual" },
];

type PresetCpuChoice = "eco" | "gaming" | "turbo";
type PresetFanChoice = "auto" | "breeze" | "cool75" | "turbo";

const PRESET_CPU_CHOICES: { id: PresetCpuChoice; label: string }[] = [
  { id: "eco", label: "Silencio" },
  { id: "gaming", label: "Equilibrado" },
  { id: "turbo", label: "Turbo" },
];

const PRESET_FAN_CHOICES: { id: PresetFanChoice; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "breeze", label: "Brisa" },
  { id: "cool75", label: "75%" },
  { id: "turbo", label: "Max" },
];

function fanChoiceToConfig(choice: PresetFanChoice): {
  fanMode: FanModeId;
  fanSpeedPct: [number, number];
} {
  if (choice === "auto") return { fanMode: "auto", fanSpeedPct: [0, 0] };
  if (choice === "breeze") return { fanMode: "breeze", fanSpeedPct: [50, 50] };
  if (choice === "cool75") return { fanMode: "manual", fanSpeedPct: [75, 75] };
  return { fanMode: "turbo", fanSpeedPct: [100, 100] };
}

function presetToFanChoice(preset: UserPreset): PresetFanChoice {
  if (preset.fanMode === "auto") return "auto";
  if (preset.fanMode === "turbo") return "turbo";
  if (preset.fanMode === "manual" && preset.fanSpeedPct[0] >= 65) {
    return "cool75";
  }
  return "breeze";
}

function shortenGpuName(raw: string): string {
  return raw
    .replace(/^NVIDIA\s+GeForce\s+/i, "")
    .replace(/^NVIDIA\s+/i, "")
    .replace(/\s+Laptop\s+GPU$/i, "")
    .replace(/\s+Max-Q\s*\/\s*Mobile$/i, "")
    .replace(/\s+Mobile$/i, "")
    .replace(/\s+Graphics$/i, "")
    .trim();
}

const RECORDING_OPTIONS: {
  mode: RecordingMode;
  label: string;
  hint: string;
}[] = [
  { mode: "video", label: "Grabar pantalla", hint: "Vídeo" },
  { mode: "sound", label: "Con sonido del equipo", hint: "Audio interno" },
  { mode: "mic", label: "Con micrófono", hint: "Voz" },
  { mode: "sound_mic", label: "Sonido y micrófono", hint: "Completo" },
  { mode: "gif", label: "Grabar GIF", hint: "Clip corto" },
];

function ThinBar({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--km-track)]">
      <div
        className="h-full rounded-full bg-[var(--km-accent)] transition-[width] duration-500 ease-out"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

function DockInlineSwitch({
  label,
  title,
  enabled,
  disabled = false,
  onToggle,
}: {
  label: string;
  title: string;
  enabled: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      className={`matte-press-sm flex h-9 cursor-pointer items-center gap-2 rounded-full bg-transparent px-3 text-[13.5px] font-medium whitespace-nowrap transition-colors hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-45 ${
        enabled
          ? "text-[var(--km-text-heading)]"
          : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
      }`}
    >
      <span>{label}</span>
      <span
        className={`relative inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full p-[2px] transition-colors ${
          enabled ? "bg-[var(--km-accent)]" : "bg-[var(--km-track)]"
        }`}
      >
        <span
          className={`h-[12px] w-[12px] rounded-full shadow-xs transition-transform duration-200 ${
            enabled
              ? "translate-x-[12px] bg-[var(--km-accent-fg)]"
              : "translate-x-0 bg-[var(--km-switch-knob-off)]"
          }`}
        />
      </span>
    </button>
  );
}

function ClockWidgetCard() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 5000);
    return () => window.clearInterval(id);
  }, []);

  const timeText = now.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const dateRaw = now.toLocaleDateString("es-ES", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const dateText = dateRaw.charAt(0).toUpperCase() + dateRaw.slice(1);

  return (
    <div className="km-glass flex w-[236px] flex-col gap-0.5 rounded-[20px] px-5 py-4">
      <span className="font-mono-num text-[34px] leading-none font-semibold tracking-[-0.03em] text-[var(--km-text-heading)]">
        {timeText}
      </span>
      <span className="mt-1 text-[12.5px] font-medium text-[var(--km-text-secondary)]">
        {dateText}
      </span>
    </div>
  );
}

export function PortadaView({
  metrics,
  profile,
  currentSlide,
  totalSlides,
  folderName,
  presets,
  activePresetId,
  busyPresetId,
  canAddPreset,
  editLayoutMode,
  onExitEditLayout,
  recorderStatus,
  liveElapsedSecs,
  recorderFinished,
  recorderMissingMsg,
  hardwareNotice,
  onPreviousWallpaper,
  onNextWallpaper,
  onSelectWallpaperFolder,
  onSelectPowerMode,
  onSetCpuLimit,
  onToggleCpuTurbo,
  onSetFanSpeeds,
  onToggleBatteryLimiter,
  onToggleMaxFan,
  onTogglePreset,
  onCreatePreset,
  onUpdatePreset,
  onDeletePreset,
  onResetPresets,
  onStartRecording,
  onTogglePauseRecording,
  onStopRecording,
  onLaunchSpectacle,
  onOpenRecordingsFolder,
  onOpenRecordingFile,
  onDismissRecorderFinished,
  onDismissRecorderMissing,
  onOpenComponents,
  onEnterMiniPill,
}: PortadaViewProps) {
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);
  const recordWrapRef = useRef<HTMLDivElement | null>(null);

  const [presetPopoverOpen, setPresetPopoverOpen] = useState(false);
  const presetWrapRef = useRef<HTMLDivElement | null>(null);
  const [presetFormOpen, setPresetFormOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftCpu, setDraftCpu] = useState<PresetCpuChoice>("gaming");
  const [draftFan, setDraftFan] = useState<PresetFanChoice>("breeze");

  // Tarjetas CPU y GPU desplegables con empuje dinámico real
  const [cpuExpanded, setCpuExpanded] = useState(false);
  const [gpuExpanded, setGpuExpanded] = useState(false);

  const hw = metrics.hardware;
  const canControlFans =
    (profile?.capabilities.fanControl ?? hw.nitroSenseAvailable) &&
    hw.helperInstalled;
  const canBatteryLimit =
    profile?.capabilities.batteryLimiter ?? hw.nitroSenseAvailable;

  const [fanManualSelected, setFanManualSelected] = useState(
    hw.fanMode === "manual",
  );
  const [fanSliderPct, setFanSliderPct] = useState<number>(hw.fanSpeedPct[0]);
  const [fanBusy, setFanBusy] = useState(false);

  useEffect(() => {
    if (!fanBusy) {
      setFanSliderPct(hw.fanSpeedPct[0]);
      setFanManualSelected(hw.fanMode === "manual");
    }
  }, [fanBusy, hw.fanMode, hw.fanSpeedPct]);

  const activeFanMode: FanModeId = fanManualSelected ? "manual" : hw.fanMode;
  const showFanSlider =
    canControlFans &&
    (activeFanMode === "manual" || activeFanMode === "breeze");

  const handleFanModeClick = async (mode: FanModeId) => {
    if (!canControlFans || fanBusy) return;
    if (mode === "manual") {
      setFanManualSelected(true);
      const targetPct = fanSliderPct > 0 ? fanSliderPct : 55;
      setFanSliderPct(targetPct);
      setFanBusy(true);
      try {
        await onSetFanSpeeds(
          targetPct,
          targetPct,
          `Ventiladores al ${targetPct}%`,
        );
      } finally {
        setFanBusy(false);
      }
      return;
    }

    setFanManualSelected(false);
    const pct = mode === "auto" ? 0 : mode === "breeze" ? 50 : 100;
    setFanSliderPct(pct);
    const label =
      mode === "auto"
        ? "Ventiladores en Auto"
        : mode === "breeze"
          ? "Ventiladores al 50% (Brisa)"
          : "Max Fan activado (100%)";
    setFanBusy(true);
    try {
      await onSetFanSpeeds(pct, pct, label);
    } finally {
      setFanBusy(false);
    }
  };

  const handleFanSliderCommit = async (pct: number) => {
    if (!canControlFans || fanBusy) return;
    setFanBusy(true);
    try {
      await onSetFanSpeeds(
        pct,
        pct,
        pct === 0 ? "Ventiladores en Auto" : `Ventiladores al ${pct}%`,
      );
    } finally {
      setFanBusy(false);
    }
  };

  const openNewPresetForm = () => {
    setEditingPresetId(null);
    setDraftName("");
    setDraftCpu("gaming");
    setDraftFan("breeze");
    setPresetFormOpen(true);
  };

  const openEditPresetForm = (preset: UserPreset) => {
    setEditingPresetId(preset.id);
    setDraftName(preset.name);
    setDraftCpu(
      preset.cpuMode === "eco"
        ? "eco"
        : preset.cpuMode === "turbo"
          ? "turbo"
          : "gaming",
    );
    setDraftFan(presetToFanChoice(preset));
    setPresetFormOpen(true);
  };

  const handleSavePreset = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    const { fanMode, fanSpeedPct } = fanChoiceToConfig(draftFan);
    if (editingPresetId) {
      onUpdatePreset(editingPresetId, {
        name: trimmed,
        cpuMode: draftCpu,
        fanMode,
        fanSpeedPct,
      });
    } else {
      onCreatePreset({
        name: trimmed,
        cpuMode: draftCpu,
        fanMode,
        fanSpeedPct,
      });
    }
    setPresetFormOpen(false);
    setEditingPresetId(null);
    setDraftName("");
  };

  // Sistema de widgets con escala individual, guías magnéticas y reflow dinámico sin solapamientos
  const {
    layout,
    snapshotPositions,
    commitCanvasDrop,
    toggleWidget,
    setWidgetScale,
    toggleSnapSound,
    resetLayout,
  } = usePortadaWidgets();

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const widgetRefs = useRef<
    Partial<Record<PortadaWidgetId, HTMLDivElement | null>>
  >({});
  const contentRefs = useRef<
    Partial<Record<PortadaWidgetId, HTMLDivElement | null>>
  >({});
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [naturalSizes, setNaturalSizes] = useState<
    Partial<Record<PortadaWidgetId, { width: number; height: number }>>
  >({});
  const [hoveredWidgetId, setHoveredWidgetId] =
    useState<PortadaWidgetId | null>(null);
  const [selectedWidgetId, setSelectedWidgetId] =
    useState<PortadaWidgetId | null>(null);
  const [activeGuides, setActiveGuides] = useState<SnapGuideLine[]>([]);
  const prevGuideKeysRef = useRef<Set<string>>(new Set());

  const [draggingState, setDraggingState] = useState<{
    id: PortadaWidgetId;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originLeft: number;
    originTop: number;
    liveLeft: number;
    liveTop: number;
    scaledWidth: number;
    scaledHeight: number;
  } | null>(null);

  useEffect(() => {
    if (!editLayoutMode) {
      setHoveredWidgetId(null);
      setSelectedWidgetId(null);
      setActiveGuides([]);
      prevGuideKeysRef.current = new Set();
    }
  }, [editLayoutMode]);

  const measureAll = useCallback(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const cRect = canvasEl.getBoundingClientRect();
    const nextW = Math.round(cRect.width);
    const nextH = Math.round(cRect.height);
    setCanvasSize((prev) =>
      prev.width === nextW && prev.height === nextH
        ? prev
        : { width: nextW, height: nextH },
    );

    const nextSizes: Partial<
      Record<PortadaWidgetId, { width: number; height: number }>
    > = {};
    for (const { id } of WIDGET_CATALOG) {
      const el = contentRefs.current[id];
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
        nextSizes[id] = {
          width: Math.round(el.offsetWidth),
          height: Math.round(el.offsetHeight),
        };
      }
    }
    setNaturalSizes((prev) => {
      let changed = false;
      for (const { id } of WIDGET_CATALOG) {
        const a = prev[id];
        const b = nextSizes[id];
        if ((a?.width ?? 0) !== (b?.width ?? 0) || (a?.height ?? 0) !== (b?.height ?? 0)) {
          changed = true;
          break;
        }
      }
      return changed ? nextSizes : prev;
    });
  }, []);

  useLayoutEffect(() => {
    measureAll();
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => measureAll())
        : null;
    if (ro) {
      if (canvasRef.current) ro.observe(canvasRef.current);
      for (const { id } of WIDGET_CATALOG) {
        const el = contentRefs.current[id];
        if (el) ro.observe(el);
      }
    }
    window.addEventListener("resize", measureAll);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measureAll);
    };
  }, [
    measureAll,
    layout.widgets,
    layout.customized,
    editLayoutMode,
    showFanSlider,
    cpuExpanded,
    gpuExpanded,
  ]);

  const prevEditModeRef = useRef(false);
  useLayoutEffect(() => {
    const enteringEdit = editLayoutMode && !prevEditModeRef.current;
    prevEditModeRef.current = editLayoutMode;

    if (enteringEdit && !layout.customized && canvasRef.current) {
      const cRect = canvasRef.current.getBoundingClientRect();
      if (cRect.width > 0 && cRect.height > 0) {
        const captured: Partial<
          Record<PortadaWidgetId, { xPct: number; yPct: number }>
        > = {};
        for (const { id } of WIDGET_CATALOG) {
          if (!layout.widgets[id].visible) continue;
          const el = widgetRefs.current[id];
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const maxX = Math.max(1, cRect.width - r.width);
          captured[id] = {
            xPct: Math.max(0, Math.min(1, (r.left - cRect.left) / maxX)),
            yPct: Math.max(0, Math.min(1, (r.top - cRect.top) / cRect.height)),
          };
        }
        // Captura posiciones reales de la pila sin forzar customized=true hasta que el usuario arrastre
        snapshotPositions(captured, false);
      }
    }
  }, [editLayoutMode, layout.customized, layout.widgets, snapshotPositions]);

  const getScaledSize = useCallback(
    (id: PortadaWidgetId): { width: number; height: number } => {
      const fallbackHeight =
        id === "fans" ? 136 : id === "system" ? 96 : id === "clock" ? 84 : 84;
      const base = naturalSizes[id] ?? {
        width: id === "clock" ? 236 : 336,
        height: fallbackHeight,
      };
      const scale = layout.widgets[id]?.scale ?? 1;
      return {
        width: Math.round(base.width * scale),
        height: Math.round(base.height * scale),
      };
    },
    [layout.widgets, naturalSizes],
  );

  const useFreeCanvas = layout.customized || editLayoutMode;

  // Calcula posiciones con empuje dinámico (reflow) para evitar cualquier solapamiento al expandir o escalar
  const reflowedCanvasRects = useMemo(() => {
    if (!useFreeCanvas || canvasSize.width <= 0 || canvasSize.height <= 0) {
      return {} as Partial<
        Record<
          PortadaWidgetId,
          { left: number; top: number; width: number; height: number }
        >
      >;
    }

    const items: {
      id: PortadaWidgetId;
      desiredLeft: number;
      desiredTop: number;
      width: number;
      height: number;
      orderIndex: number;
    }[] = [];

    layout.order.forEach((id, orderIndex) => {
      const placement = layout.widgets[id];
      if (!placement?.visible) return;
      if (draggingState?.id === id) return;

      const size = getScaledSize(id);
      const maxX = Math.max(0, canvasSize.width - size.width);
      const desiredLeft = Math.round(placement.xPct * maxX);
      const desiredTop = Math.round(placement.yPct * canvasSize.height);

      items.push({
        id,
        desiredLeft,
        desiredTop,
        width: size.width,
        height: size.height,
        orderIndex,
      });
    });

    return resolveReflowedWidgetRects({
      items,
      canvasWidth: canvasSize.width,
      canvasHeight: canvasSize.height,
      gap: WIDGET_STACK_GAP_PX,
    });
  }, [
    canvasSize.height,
    canvasSize.width,
    draggingState?.id,
    getScaledSize,
    layout.order,
    layout.widgets,
    useFreeCanvas,
  ]);

  const handleToggleCatalogWidget = useCallback(
    (id: PortadaWidgetId) => {
      const currentlyVisible = layout.widgets[id].visible;
      if (
        !currentlyVisible &&
        useFreeCanvas &&
        canvasSize.width > 0 &&
        canvasSize.height > 0
      ) {
        if (id === "clock") {
          toggleWidget(id, { xPct: 0, yPct: 0.02 });
          return;
        }
        // Coloca la nueva tarjeta justo debajo del último widget de la columna derecha sin pisar nada
        let maxRightBottom = 16;
        for (const otherId of layout.order) {
          if (otherId === id || !layout.widgets[otherId].visible) continue;
          const rect = reflowedCanvasRects[otherId];
          if (rect && rect.left >= canvasSize.width * 0.45) {
            maxRightBottom = Math.max(
              maxRightBottom,
              rect.top + rect.height + WIDGET_STACK_GAP_PX,
            );
          }
        }
        const size = getScaledSize(id);
        const safeTop = Math.min(
          Math.max(0, canvasSize.height - size.height),
          maxRightBottom,
        );
        toggleWidget(id, {
          xPct: 1,
          yPct: safeTop / Math.max(1, canvasSize.height),
        });
        return;
      }
      toggleWidget(id);
    },
    [
      canvasSize.height,
      canvasSize.width,
      getScaledSize,
      layout.order,
      layout.widgets,
      reflowedCanvasRects,
      toggleWidget,
      useFreeCanvas,
    ],
  );

  const handleWidgetPointerDown = (
    id: PortadaWidgetId,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!editLayoutMode || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-scale-controls='true']")) {
      return;
    }
    const canvasEl = canvasRef.current;
    const widgetEl = widgetRefs.current[id];
    if (!canvasEl || !widgetEl) return;

    e.preventDefault();
    e.stopPropagation();

    const cRect = canvasEl.getBoundingClientRect();
    const wRect = widgetEl.getBoundingClientRect();
    const originLeft = Math.round(wRect.left - cRect.left);
    const originTop = Math.round(wRect.top - cRect.top);

    setSelectedWidgetId(id);
    prevGuideKeysRef.current = new Set();
    setActiveGuides([]);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingState({
      id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originLeft,
      originTop,
      liveLeft: originLeft,
      liveTop: originTop,
      scaledWidth: Math.round(wRect.width),
      scaledHeight: Math.round(wRect.height),
    });
  };

  const handleWidgetPointerMove = (
    id: PortadaWidgetId,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (
      !draggingState ||
      draggingState.id !== id ||
      draggingState.pointerId !== e.pointerId
    ) {
      return;
    }
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;

    const cWidth = canvasEl.clientWidth;
    const cHeight = canvasEl.clientHeight;
    const rawLeft =
      draggingState.originLeft + (e.clientX - draggingState.startClientX);
    const rawTop =
      draggingState.originTop + (e.clientY - draggingState.startClientY);

    const others: WidgetRect[] = [];
    for (const otherId of layout.order) {
      if (otherId === id || !layout.widgets[otherId].visible) continue;
      const resolved = reflowedCanvasRects[otherId];
      if (resolved) {
        others.push({
          id: otherId,
          left: resolved.left,
          top: resolved.top,
          width: resolved.width,
          height: resolved.height,
        });
      }
    }

    const snap = computeMagneticSnap({
      rawLeft,
      rawTop,
      width: draggingState.scaledWidth,
      height: draggingState.scaledHeight,
      canvasWidth: cWidth,
      canvasHeight: cHeight,
      others,
    });

    const prevKeys = prevGuideKeysRef.current;
    const enteredNewGuide = snap.activeKeys.some((k) => !prevKeys.has(k));
    if (enteredNewGuide && layout.snapSoundEnabled) {
      playSnapTick();
    }
    prevGuideKeysRef.current = new Set(snap.activeKeys);
    setActiveGuides(snap.guides);

    setDraggingState((prev) =>
      prev ? { ...prev, liveLeft: snap.left, liveTop: snap.top } : null,
    );
  };

  const finishWidgetDrag = (
    id: PortadaWidgetId,
    e: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (
      !draggingState ||
      draggingState.id !== id ||
      draggingState.pointerId !== e.pointerId
    ) {
      return;
    }

    const movedPx =
      Math.abs(draggingState.liveLeft - draggingState.originLeft) +
      Math.abs(draggingState.liveTop - draggingState.originTop);

    const canvasEl = canvasRef.current;
    if (canvasEl && movedPx >= 2) {
      const cWidth = Math.max(1, canvasEl.clientWidth);
      const cHeight = Math.max(1, canvasEl.clientHeight);

      const rectsBeforeDrop: {
        id: PortadaWidgetId;
        left: number;
        top: number;
        width: number;
        height: number;
        orderIndex: number;
      }[] = [];

      layout.order.forEach((wid, idx) => {
        if (!layout.widgets[wid].visible) return;
        if (wid === id) {
          rectsBeforeDrop.push({
            id: wid,
            left: draggingState.originLeft,
            top: draggingState.originTop,
            width: draggingState.scaledWidth,
            height: draggingState.scaledHeight,
            orderIndex: idx,
          });
        } else {
          const r = reflowedCanvasRects[wid];
          const sz = getScaledSize(wid);
          rectsBeforeDrop.push({
            id: wid,
            left:
              r?.left ??
              Math.round(layout.widgets[wid].xPct * Math.max(0, cWidth - sz.width)),
            top: r?.top ?? Math.round(layout.widgets[wid].yPct * cHeight),
            width: r?.width ?? sz.width,
            height: r?.height ?? sz.height,
            orderIndex: idx,
          });
        }
      });

      const settled = settleDroppedColumnLayout({
        droppedId: id,
        droppedLeft: draggingState.liveLeft,
        droppedTop: draggingState.liveTop,
        rectsBeforeDrop,
        canvasWidth: cWidth,
        canvasHeight: cHeight,
        gap: WIDGET_STACK_GAP_PX,
      });

      const nextNormalized: Partial<
        Record<PortadaWidgetId, { xPct: number; yPct: number }>
      > = {};
      for (const item of rectsBeforeDrop) {
        const pos = settled.positions[item.id];
        if (!pos) continue;
        const maxX = Math.max(1, cWidth - item.width);
        nextNormalized[item.id] = {
          xPct: Math.max(0, Math.min(1, pos.left / maxX)),
          yPct: Math.max(0, Math.min(1, pos.top / cHeight)),
        };
      }

      // Preserva widgets ocultos al final del nuevo orden
      const hiddenIds = layout.order.filter((wid) => !layout.widgets[wid].visible);
      commitCanvasDrop(nextNormalized, [...settled.nextOrder, ...hiddenIds]);
    }

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setActiveGuides([]);
    prevGuideKeysRef.current = new Set();
    setDraggingState(null);
  };

  const isRecordingOrPaused =
    recorderStatus.phase === "recording" || recorderStatus.phase === "paused";
  const isBusyRecording =
    recorderStatus.phase === "selecting" ||
    recorderStatus.phase === "converting";

  useEffect(() => {
    if (recorderStatus.phase !== "idle") setRecordMenuOpen(false);
  }, [recorderStatus.phase]);

  useEffect(() => {
    if (!recordMenuOpen) return;
    const handleOutside = (e: globalThis.MouseEvent) => {
      if (
        recordWrapRef.current &&
        !recordWrapRef.current.contains(e.target as Node)
      ) {
        setRecordMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRecordMenuOpen(false);
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [recordMenuOpen]);

  useEffect(() => {
    if (!presetPopoverOpen) return;
    const handleOutside = (e: globalThis.MouseEvent) => {
      if (
        presetWrapRef.current &&
        !presetWrapRef.current.contains(e.target as Node)
      ) {
        setPresetPopoverOpen(false);
        setPresetFormOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPresetPopoverOpen(false);
        setPresetFormOpen(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [presetPopoverOpen]);

  // Métricas normalizadas
  const cpuUsage = Math.max(0, Math.min(100, Math.round(metrics.cpuUsage)));
  const cpuTemp = Math.round(metrics.cpuTempC);
  const cpuTempLabel = getHumanTempLabel(cpuTemp);
  const cpuIsHot = cpuTempLabel === "Alta";
  const cpuIsWarm = cpuTempLabel === "Tibia";
  const cpuFreqText =
    metrics.cpuFreqGhz > 0 ? `${metrics.cpuFreqGhz.toFixed(2)} GHz` : "—";
  const cpuPowerText =
    typeof metrics.cpuDetail.packagePowerW === "number" &&
    Number.isFinite(metrics.cpuDetail.packagePowerW) &&
    metrics.cpuDetail.packagePowerW > 0
      ? `${Math.round(metrics.cpuDetail.packagePowerW)} W`
      : metrics.cpuDetail.physicalCores > 0
        ? `${metrics.cpuDetail.physicalCores} núcleos`
        : null;

  const dedicatedGpu = metrics.gpuDetail.dedicated;
  const integratedGpu = metrics.gpuDetail.integrated;
  const hasDedicatedGpu = Boolean(dedicatedGpu);
  const dgpuSuspended =
    metrics.dgpuSuspended || dedicatedGpu?.powerState === "suspended";
  const gpuUsage =
    hasDedicatedGpu && !dgpuSuspended
      ? Math.max(0, Math.min(100, Math.round(metrics.gpuUsage)))
      : Math.round(integratedGpu?.usagePct ?? 0);
  const gpuTemp = Math.round(metrics.gpuTempC);
  const gpuTempLabel = getHumanTempLabel(gpuTemp);
  const gpuIsHot = hasDedicatedGpu && !dgpuSuspended && gpuTempLabel === "Alta";
  const gpuIsWarm =
    hasDedicatedGpu && !dgpuSuspended && gpuTempLabel === "Tibia";

  const igpuLiveMeta = (() => {
    if (!integratedGpu) return "";
    const parts: string[] = [];
    if (
      typeof integratedGpu.usagePct === "number" &&
      Number.isFinite(integratedGpu.usagePct)
    ) {
      parts.push(`${Math.round(integratedGpu.usagePct)}%`);
    }
    if (
      typeof integratedGpu.tempC === "number" &&
      Number.isFinite(integratedGpu.tempC) &&
      integratedGpu.tempC > 0
    ) {
      parts.push(`${Math.round(integratedGpu.tempC)}°C`);
    }
    if (
      typeof integratedGpu.currentFreqMhz === "number" &&
      integratedGpu.currentFreqMhz > 0
    ) {
      parts.push(`${integratedGpu.currentFreqMhz} MHz`);
    }
    if (parts.length > 0) return parts.join(" · ");
    return integratedGpu.powerState === "suspended" ? "Reposo" : "Activa";
  })();

  const fanCpuRpm = Math.round(metrics.fansRpm[0] ?? 0);
  const fanGpuRpm = Math.round(metrics.fansRpm[1] ?? 0);
  const hasFanSensors =
    (profile?.capabilities.fanSensors ?? false) ||
    fanCpuRpm > 0 ||
    fanGpuRpm > 0 ||
    hw.nitroSenseAvailable;

  const ramUsedLabel =
    metrics.ramTotalGb > 0 ? `${metrics.ramUsedGb.toFixed(1)} GB` : "—";
  const ramTotalLabel =
    metrics.ramTotalGb > 0 ? `${Math.round(metrics.ramTotalGb)} GB` : "";
  const ssdPct = Math.max(0, Math.min(100, Math.round(metrics.ssdUsagePercent)));
  const hasBattery =
    metrics.batteryPercent > 0 || metrics.batteryStatus !== null;
  const batterySubLabel = (() => {
    if (!hasBattery) return "Corriente";
    const st = (metrics.batteryStatus ?? "").trim().toLowerCase();
    if (st === "charging") return "Cargando";
    if (st === "discharging") return "Batería";
    return "Enchufado";
  })();

  const turboEnabled = hw.cpuLimitMode !== "eco";

  const dockPreset: UserPreset | null =
    presets.find((p) => p.id === activePresetId) ?? presets[0] ?? null;
  const dockPresetActive = Boolean(
    dockPreset && activePresetId === dockPreset.id,
  );

  // Renderizado unificado de los 5 widgets modulares (sin duplicados de CPU)
  const renderWidgetContent = (id: PortadaWidgetId): ReactNode => {
    switch (id) {
      case "cpu":
        return (
          <div className="km-glass flex w-[336px] flex-col gap-2.5 rounded-[20px] px-4.5 py-3.5">
            <button
              type="button"
              onClick={() => {
                if (!editLayoutMode) setCpuExpanded((prev) => !prev);
              }}
              aria-expanded={cpuExpanded}
              title={cpuExpanded ? "Ocultar controles" : "Controles de CPU"}
              className="flex w-full cursor-pointer flex-col gap-2.5 bg-transparent p-0 text-left"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                    CPU
                  </span>
                  <span className="font-mono-num text-[14.5px] font-semibold text-[var(--km-text-primary)]">
                    {cpuUsage}%
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-baseline gap-1.5">
                    <span
                      style={
                        cpuIsHot
                          ? { color: "var(--km-thermal-hot)" }
                          : cpuIsWarm
                            ? { color: "var(--km-thermal-warm)" }
                            : undefined
                      }
                      className="text-[12px] font-medium text-[var(--km-text-secondary)]"
                    >
                      {cpuTempLabel}
                    </span>
                    <span className="font-mono-num text-[15.5px] font-semibold text-[var(--km-text-heading)]">
                      {cpuTemp > 0 ? `${cpuTemp}°C` : "—"}
                    </span>
                  </div>
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className={`shrink-0 text-[var(--km-text-muted)] transition-transform duration-200 ${
                      cpuExpanded ? "rotate-180" : ""
                    }`}
                  >
                    <path
                      d="M4 6L8 10L12 6"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
              <ThinBar value={cpuUsage} />
            </button>

            {cpuExpanded ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-col gap-2 border-t border-[var(--km-divider)] pt-2.5"
              >
                <div className="font-mono-num flex items-center justify-between px-0.5 text-[11.5px] text-[var(--km-text-secondary)]">
                  <span>
                    {cpuFreqText}
                    {cpuPowerText ? ` · ${cpuPowerText}` : ""}
                  </span>
                  <span className="text-[var(--km-text-muted)]">
                    Techo {hw.cpuMaxPerfPct}%
                  </span>
                </div>

                <div
                  role="radiogroup"
                  aria-label="Modo de CPU"
                  className="grid grid-cols-3 gap-0.5 rounded-full border border-[var(--km-border-soft)] bg-black/20 p-0.5"
                >
                  {CPU_INLINE_MODES.map((m) => {
                    const selected = hw.cpuLimitMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        title={`${m.label} (${m.pctHint})`}
                        onClick={() => void onSetCpuLimit(m.id)}
                        className={`matte-press-sm h-7 cursor-pointer rounded-full px-1.5 text-[11.5px] whitespace-nowrap transition-all ${
                          selected
                            ? "km-active-pill font-semibold"
                            : "font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={turboEnabled}
                  onClick={() => void onToggleCpuTurbo()}
                  className="matte-press-sm flex h-8 cursor-pointer items-center justify-between rounded-[12px] border border-[var(--km-border-soft)] bg-black/15 px-3 text-[12px] font-medium text-[var(--km-text-primary)] transition-colors hover:bg-white/[0.08]"
                >
                  <span>Turbo Boost</span>
                  <span
                    className={`relative inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full p-[2px] transition-colors ${
                      turboEnabled
                        ? "bg-[var(--km-accent)]"
                        : "bg-[var(--km-track)]"
                    }`}
                  >
                    <span
                      className={`h-[12px] w-[12px] rounded-full shadow-xs transition-transform duration-200 ${
                        turboEnabled
                          ? "translate-x-[12px] bg-[var(--km-accent-fg)]"
                          : "translate-x-0 bg-[var(--km-switch-knob-off)]"
                      }`}
                    />
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        );

      case "gpu": {
        const formatVramPair = (usedMb: number, totalMb: number) => {
          if (totalMb <= 0) return "—";
          return `${(usedMb / 1024).toFixed(1)} / ${Math.round(totalMb / 1024)} GB`;
        };

        const igpuFreqText = (() => {
          if (!integratedGpu) return null;
          if (
            typeof integratedGpu.currentFreqMhz === "number" &&
            integratedGpu.currentFreqMhz > 0
          ) {
            if (
              typeof integratedGpu.maxFreqMhz === "number" &&
              integratedGpu.maxFreqMhz > 0
            ) {
              return `${integratedGpu.currentFreqMhz} / ${integratedGpu.maxFreqMhz} MHz`;
            }
            return `${integratedGpu.currentFreqMhz} MHz`;
          }
          return null;
        })();

        const igpuTemp =
          typeof integratedGpu?.tempC === "number" &&
          Number.isFinite(integratedGpu.tempC) &&
          integratedGpu.tempC > 0
            ? Math.round(integratedGpu.tempC)
            : null;

        const hasSingleIgpu = !hasDedicatedGpu && Boolean(integratedGpu);
        const collapsedTemp = hasDedicatedGpu
          ? !dgpuSuspended && gpuTemp > 0
            ? gpuTemp
            : null
          : igpuTemp;
        const collapsedTempLabel =
          collapsedTemp !== null ? getHumanTempLabel(collapsedTemp) : null;

        return (
          <div className="km-glass flex w-[336px] flex-col gap-2.5 rounded-[20px] px-4.5 py-3.5">
            <button
              type="button"
              onClick={() => {
                if (!editLayoutMode) setGpuExpanded((prev) => !prev);
              }}
              aria-expanded={gpuExpanded}
              title={gpuExpanded ? "Ocultar detalles" : "Detalles de GPU"}
              className="flex w-full cursor-pointer flex-col gap-2.5 bg-transparent p-0 text-left"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                    GPU
                  </span>
                  {(hasDedicatedGpu && !dgpuSuspended) ||
                  (hasSingleIgpu &&
                    typeof integratedGpu?.usagePct === "number") ? (
                    <span className="font-mono-num text-[14.5px] font-semibold text-[var(--km-text-primary)]">
                      {gpuUsage}%
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {hasDedicatedGpu ? (
                    dgpuSuspended ? (
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                          Reposo
                        </span>
                        <span className="font-mono-num text-[13px] font-semibold text-[var(--km-text-muted)]">
                          D3cold
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-baseline gap-1.5">
                        <span
                          style={
                            gpuIsHot
                              ? { color: "var(--km-thermal-hot)" }
                              : gpuIsWarm
                                ? { color: "var(--km-thermal-warm)" }
                                : undefined
                          }
                          className="text-[12px] font-medium text-[var(--km-text-secondary)]"
                        >
                          {gpuTempLabel}
                        </span>
                        <span className="font-mono-num text-[15.5px] font-semibold text-[var(--km-text-heading)]">
                          {gpuTemp > 0 ? `${gpuTemp}°C` : "—"}
                        </span>
                      </div>
                    )
                  ) : collapsedTemp !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                        {collapsedTempLabel}
                      </span>
                      <span className="font-mono-num text-[15.5px] font-semibold text-[var(--km-text-heading)]">
                        {collapsedTemp}°C
                      </span>
                    </div>
                  ) : (
                    <span className="font-mono-num text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                      {igpuLiveMeta || "Activa"}
                    </span>
                  )}

                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className={`shrink-0 text-[var(--km-text-muted)] transition-transform duration-200 ${
                      gpuExpanded ? "rotate-180" : ""
                    }`}
                  >
                    <path
                      d="M4 6L8 10L12 6"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
              <ThinBar value={gpuUsage} />
            </button>

            {gpuExpanded ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-col gap-2 border-t border-[var(--km-divider)] pt-2.5"
              >
                {dedicatedGpu ? (
                  <div className="flex flex-col gap-1.5 rounded-[13px] border border-[var(--km-border-soft)] bg-black/15 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                        {shortenGpuName(dedicatedGpu.name)}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                          dgpuSuspended
                            ? "bg-white/[0.06] text-[var(--km-text-muted)]"
                            : "km-active-pill"
                        }`}
                      >
                        {dgpuSuspended ? "D3cold" : "Activa"}
                      </span>
                    </div>

                    {dgpuSuspended ? (
                      <span className="text-[11.5px] text-[var(--km-text-muted)]">
                        En reposo (0 W)
                      </span>
                    ) : (
                      <div className="font-mono-num flex items-center justify-between gap-2 text-[11.5px] text-[var(--km-text-secondary)]">
                        <span>
                          VRAM{" "}
                          <strong className="font-semibold text-[var(--km-text-primary)]">
                            {formatVramPair(
                              dedicatedGpu.vramUsedMb,
                              dedicatedGpu.vramTotalMb,
                            )}
                          </strong>
                        </span>
                        <span>
                          {dedicatedGpu.powerW > 0
                            ? `${Math.round(dedicatedGpu.powerW)} W`
                            : "—"}
                        </span>
                      </div>
                    )}
                  </div>
                ) : null}

                {integratedGpu ? (
                  <div className="flex flex-col gap-1.5 rounded-[13px] border border-[var(--km-border-soft)] bg-black/15 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                        {shortenGpuName(integratedGpu.name)}
                      </span>
                      <span className="shrink-0 rounded-full bg-white/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-[var(--km-text-primary)]">
                        {integratedGpu.powerState === "suspended"
                          ? "Reposo"
                          : "Integrada"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--km-text-secondary)]">
                      <span>
                        {igpuTemp !== null ? `${igpuTemp}°C` : "Memoria compartida"}
                      </span>
                      <span className="font-mono-num text-[var(--km-text-primary)]">
                        {igpuFreqText ?? "Activa"}
                      </span>
                    </div>
                  </div>
                ) : null}

                {!dedicatedGpu && !integratedGpu ? (
                  <span className="text-[12px] text-[var(--km-text-muted)]">
                    Gráficos del sistema
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      }

      case "fans":
        return (
          <div className="km-glass flex w-[336px] flex-col gap-2.5 rounded-[20px] px-4.5 py-3.5">
            <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
              Ventiladores
            </span>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FanBladeIcon rpm={fanCpuRpm} size={14} />
                  <span className="text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                    CPU
                  </span>
                </div>
                <span className="font-mono-num text-[14px] font-semibold text-[var(--km-text-heading)]">
                  {hasFanSensors ? `${fanCpuRpm} RPM` : "—"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FanBladeIcon rpm={fanGpuRpm} size={14} />
                  <span className="text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                    GPU
                  </span>
                </div>
                <span className="font-mono-num text-[14px] font-semibold text-[var(--km-text-heading)]">
                  {hasFanSensors ? `${fanGpuRpm} RPM` : "—"}
                </span>
              </div>
            </div>

            {canControlFans ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-col gap-2 pt-0.5"
              >
                <div
                  role="radiogroup"
                  aria-label="Modo de ventiladores"
                  className="grid grid-cols-4 gap-0.5 rounded-full border border-[var(--km-border-soft)] bg-black/20 p-0.5"
                >
                  {FAN_MODES.map((m) => {
                    const selected = activeFanMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={fanBusy}
                        onClick={() => void handleFanModeClick(m.id)}
                        className={`matte-press-sm h-7 cursor-pointer rounded-full px-1.5 text-[11.5px] transition-all disabled:opacity-55 ${
                          selected
                            ? "km-active-pill font-semibold"
                            : "font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>

                {showFanSlider ? (
                  <div className="flex items-center gap-2.5 px-0.5 pt-0.5">
                    <div className="relative flex h-4 flex-1 items-center">
                      <div className="pointer-events-none absolute inset-x-0 h-1.5 overflow-hidden rounded-full bg-[var(--km-track)]">
                        <div
                          className="h-full rounded-full bg-[var(--km-accent)]"
                          style={{
                            width: `${Math.max(0, Math.min(100, fanSliderPct))}%`,
                          }}
                        />
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        step={5}
                        disabled={fanBusy}
                        value={Math.max(10, fanSliderPct)}
                        aria-label="Velocidad manual de ventiladores"
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setFanManualSelected(val !== 50 && val !== 100);
                          setFanSliderPct(val);
                        }}
                        onPointerUp={(e) =>
                          void handleFanSliderCommit(
                            Number((e.target as HTMLInputElement).value),
                          )
                        }
                        onKeyUp={(e) =>
                          void handleFanSliderCommit(
                            Number((e.target as HTMLInputElement).value),
                          )
                        }
                        className="matte-slider relative z-10 h-4 w-full"
                      />
                    </div>
                    <span className="font-mono-num w-9 shrink-0 text-right text-[11.5px] font-semibold text-[var(--km-text-heading)]">
                      {Math.max(10, fanSliderPct)}%
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );

      case "system":
        return (
          <div className="km-glass flex w-[336px] flex-col gap-2 rounded-[20px] px-4.5 py-3.5">
            <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
              Sistema
            </span>
            <div className="grid grid-cols-3 gap-2">
              <div className="flex flex-col gap-0.5 rounded-[13px] border border-[var(--km-border-soft)] bg-black/15 px-2.5 py-2">
                <span className="text-[10.5px] text-[var(--km-text-muted)]">
                  RAM
                </span>
                <span className="font-mono-num text-[14px] leading-tight font-semibold whitespace-nowrap text-[var(--km-text-heading)]">
                  {ramUsedLabel}
                </span>
                {ramTotalLabel ? (
                  <span className="font-mono-num text-[10.5px] text-[var(--km-text-muted)]">
                    {ramTotalLabel}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-col gap-0.5 rounded-[13px] border border-[var(--km-border-soft)] bg-black/15 px-2.5 py-2">
                <span className="text-[10.5px] text-[var(--km-text-muted)]">
                  Disco
                </span>
                <span className="font-mono-num text-[14px] leading-tight font-semibold text-[var(--km-text-heading)]">
                  {ssdPct}%
                </span>
                <span className="text-[10.5px] text-[var(--km-text-muted)]">
                  Usado
                </span>
              </div>

              <div className="flex flex-col gap-0.5 rounded-[13px] border border-[var(--km-border-soft)] bg-black/15 px-2.5 py-2">
                <span className="text-[10.5px] text-[var(--km-text-muted)]">
                  Batería
                </span>
                <span className="font-mono-num text-[14px] leading-tight font-semibold text-[var(--km-text-heading)]">
                  {hasBattery ? `${Math.round(metrics.batteryPercent)}%` : "CA"}
                </span>
                <span className="truncate text-[10.5px] text-[var(--km-text-muted)]">
                  {batterySubLabel}
                </span>
              </div>
            </div>
          </div>
        );

      case "clock":
        return <ClockWidgetCard />;
    }
  };

  const stackOrder = layout.order.filter(
    (id) => id !== "clock" && layout.widgets[id]?.visible,
  );

  return (
    <>
      {/* 1. Lienzo full-bleed del wallpaper activo con viñeta perimetral suave */}
      <div className="km-portada-canvas" aria-hidden="true">
        {currentSlide ? (
          <img
            key={currentSlide.id}
            src={currentSlide.src}
            alt=""
            draggable={false}
            className="km-portada-img km-wallpaper-enter"
          />
        ) : null}
        <div className="km-portada-vignette" />
      </div>

      {/* Barra flotante superior para Editar portada */}
      {editLayoutMode ? (
        <div className="animate-overlay-in fixed top-5 left-1/2 z-35 -translate-x-1/2">
          <div className="km-glass-pill flex items-center gap-1.5 rounded-full px-2.5 py-1.5">
            {WIDGET_CATALOG.map((item) => {
              const enabled = layout.widgets[item.id].visible;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleToggleCatalogWidget(item.id)}
                  className={`matte-press-sm h-7.5 cursor-pointer rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors ${
                    enabled
                      ? "km-active-pill"
                      : "bg-white/[0.05] text-[var(--km-text-muted)] hover:bg-white/[0.1] hover:text-[var(--km-text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}

            <span
              aria-hidden="true"
              className="mx-0.5 h-4.5 w-px bg-[var(--km-divider)]"
            />

            <button
              type="button"
              onClick={toggleSnapSound}
              aria-label={
                layout.snapSoundEnabled
                  ? "Silenciar guías"
                  : "Activar sonido de guías"
              }
              title={
                layout.snapSoundEnabled
                  ? "Sonido de ajuste activo"
                  : "Sonido de ajuste silenciado"
              }
              className={`matte-press-sm flex h-7.5 w-7.5 cursor-pointer items-center justify-center rounded-full transition-colors ${
                layout.snapSoundEnabled
                  ? "bg-white/[0.08] text-[var(--km-text-primary)] hover:bg-white/[0.15]"
                  : "bg-transparent text-[var(--km-text-muted)] hover:bg-white/[0.08] hover:text-[var(--km-text-primary)]"
              }`}
            >
              {layout.snapSoundEnabled ? (
                <svg
                  width="13.5"
                  height="13.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M11 5L6 9H3V15H6L11 19V5Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M15.5 8.5C16.8 9.8 16.8 14.2 15.5 15.5M18.5 6C21 8.5 21 15.5 18.5 18"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg
                  width="13.5"
                  height="13.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M11 5L6 9H3V15H6L11 19V5Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M21 9.5L16 14.5M16 9.5L21 14.5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={resetLayout}
              className="matte-press-sm h-7.5 cursor-pointer rounded-full px-2.5 text-[12px] font-medium text-[var(--km-text-secondary)] hover:bg-white/[0.08] hover:text-[var(--km-text-primary)]"
            >
              Restablecer
            </button>

            <button
              type="button"
              onClick={onExitEditLayout}
              className="km-active-pill matte-press-sm h-7.5 cursor-pointer rounded-full px-3.5 text-[12px] font-semibold"
            >
              Listo
            </button>
          </div>
        </div>
      ) : null}

      {/* 2. Capa flotante principal sobre el wallpaper */}
      <div className="pointer-events-none relative z-10 flex min-h-0 flex-1 flex-col justify-between px-6 pb-5">
        {/* Lienzo seguro de widgets entre la barra superior y el dock inferior */}
        <div
          ref={canvasRef}
          onPointerDown={(e) => {
            if (editLayoutMode && e.target === e.currentTarget) {
              setSelectedWidgetId(null);
            }
          }}
          className="relative my-2 flex min-h-0 flex-1 items-center justify-end"
        >
          {/* Guías magnéticas de simetría durante arrastre */}
          {editLayoutMode && draggingState
            ? activeGuides.map((guide) =>
                guide.orientation === "vertical" ? (
                  <div
                    key={guide.key}
                    aria-hidden="true"
                    style={{ left: `${guide.pos}px` }}
                    className="km-snap-guide-v"
                  />
                ) : (
                  <div
                    key={guide.key}
                    aria-hidden="true"
                    style={{ top: `${guide.pos}px` }}
                    className="km-snap-guide-h"
                  />
                ),
              )
            : null}

          {!useFreeCanvas ? (
            <>
              {layout.widgets.clock.visible ? (
                <div
                  ref={(node) => {
                    widgetRefs.current.clock = node;
                  }}
                  style={
                    naturalSizes.clock
                      ? {
                          width: `${getScaledSize("clock").width}px`,
                          height: `${getScaledSize("clock").height}px`,
                        }
                      : undefined
                  }
                  className="pointer-events-auto absolute top-2 left-0"
                >
                  <div
                    ref={(node) => {
                      contentRefs.current.clock = node;
                    }}
                    style={{
                      transform:
                        layout.widgets.clock.scale === 1
                          ? undefined
                          : `scale(${layout.widgets.clock.scale})`,
                      transformOrigin: "top left",
                      width: "max-content",
                    }}
                  >
                    {renderWidgetContent("clock")}
                  </div>
                </div>
              ) : null}

              <aside
                aria-label="Sensores"
                className="pointer-events-auto flex max-h-full flex-col items-end gap-2.5 overflow-y-auto py-1"
              >
                {stackOrder.map((id) => {
                  const scale = layout.widgets[id].scale ?? 1;
                  const natural = naturalSizes[id];
                  const scaledSize = getScaledSize(id);
                  return (
                    <div
                      key={id}
                      ref={(node) => {
                        widgetRefs.current[id] = node;
                      }}
                      style={
                        natural
                          ? {
                              width: `${scaledSize.width}px`,
                              height: `${scaledSize.height}px`,
                            }
                          : undefined
                      }
                      className="shrink-0"
                    >
                      <div
                        ref={(node) => {
                          contentRefs.current[id] = node;
                        }}
                        style={{
                          transform: scale === 1 ? undefined : `scale(${scale})`,
                          transformOrigin: "top left",
                          width: "max-content",
                        }}
                      >
                        {renderWidgetContent(id)}
                      </div>
                    </div>
                  );
                })}
              </aside>
            </>
          ) : (
            layout.order.map((id) => {
              const placement = layout.widgets[id];
              if (!placement?.visible) return null;

              const isDragging = draggingState?.id === id;
              const scale = placement.scale ?? 1;
              const natural = naturalSizes[id];
              const scaledSize = getScaledSize(id);
              const resolved = reflowedCanvasRects[id];
              const fallbackMaxX = Math.max(
                0,
                canvasSize.width - scaledSize.width,
              );

              const leftPx = isDragging
                ? draggingState.liveLeft
                : (resolved?.left ?? Math.round(placement.xPct * fallbackMaxX));
              const topPx = isDragging
                ? draggingState.liveTop
                : (resolved?.top ??
                  Math.round(placement.yPct * canvasSize.height));

              const showScaleControls =
                editLayoutMode &&
                !isDragging &&
                (hoveredWidgetId === id || selectedWidgetId === id);

              return (
                <div
                  key={id}
                  ref={(node) => {
                    widgetRefs.current[id] = node;
                  }}
                  onMouseEnter={() => {
                    if (editLayoutMode) setHoveredWidgetId(id);
                  }}
                  onMouseLeave={() => {
                    if (editLayoutMode) {
                      setHoveredWidgetId((curr) => (curr === id ? null : curr));
                    }
                  }}
                  onPointerDown={(e) => handleWidgetPointerDown(id, e)}
                  onPointerMove={(e) => handleWidgetPointerMove(id, e)}
                  onPointerUp={(e) => finishWidgetDrag(id, e)}
                  onPointerCancel={(e) => finishWidgetDrag(id, e)}
                  style={{
                    transform: `translate3d(${leftPx}px, ${topPx}px, 0)`,
                    width: natural ? `${scaledSize.width}px` : undefined,
                    height: natural ? `${scaledSize.height}px` : undefined,
                    transition: isDragging
                      ? "none"
                      : "transform 210ms var(--km-ease)",
                  }}
                  className={`pointer-events-auto absolute top-0 left-0 will-change-transform ${
                    editLayoutMode ? "km-widget-editable" : ""
                  } ${isDragging ? "km-widget-dragging" : ""}`}
                >
                  {showScaleControls ? (
                    <div
                      data-scale-controls="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      className={`km-glass-pill animate-overlay-in absolute right-0 z-30 flex h-7 items-center gap-0.5 rounded-full px-1 ${
                        topPx < 38 ? "top-2 right-2" : "-top-8.5"
                      }`}
                    >
                      <button
                        type="button"
                        disabled={scale <= MIN_WIDGET_SCALE}
                        onClick={() =>
                          setWidgetScale(id, scale - WIDGET_SCALE_STEP)
                        }
                        aria-label="Reducir tamaño"
                        title="Reducir tamaño"
                        className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full text-[13px] font-medium text-[var(--km-text-primary)] hover:bg-white/15 disabled:opacity-35"
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => setWidgetScale(id, 1)}
                        title="Restablecer escala (100%)"
                        className="font-mono-num cursor-pointer rounded-full px-1.5 text-[11px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-heading)]"
                      >
                        {Math.round(scale * 100)}%
                      </button>
                      <button
                        type="button"
                        disabled={scale >= MAX_WIDGET_SCALE}
                        onClick={() =>
                          setWidgetScale(id, scale + WIDGET_SCALE_STEP)
                        }
                        aria-label="Aumentar tamaño"
                        title="Aumentar tamaño"
                        className="matte-press-sm flex h-5.5 w-5.5 cursor-pointer items-center justify-center rounded-full text-[13px] font-medium text-[var(--km-text-primary)] hover:bg-white/15 disabled:opacity-35"
                      >
                        +
                      </button>
                    </div>
                  ) : null}

                  <div
                    ref={(node) => {
                      contentRefs.current[id] = node;
                    }}
                    style={{
                      transform: scale === 1 ? undefined : `scale(${scale})`,
                      transformOrigin: "top left",
                      width: "max-content",
                    }}
                    className={editLayoutMode ? "pointer-events-none" : ""}
                  >
                    {renderWidgetContent(id)}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Avisos discretos flotantes */}
        {hardwareNotice || recorderFinished || recorderMissingMsg ? (
          <div className="pointer-events-none mb-2.5 flex justify-center">
            {recorderFinished ? (
              <div className="km-glass-pill animate-overlay-in pointer-events-auto flex items-center gap-2.5 rounded-full py-1.5 pr-2 pl-4 text-[12.5px] text-[var(--km-text-primary)]">
                <span className="max-w-[360px] truncate">
                  {recorderFinished.message}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void onOpenRecordingFile(recorderFinished.path);
                    onDismissRecorderFinished();
                  }}
                  className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium"
                >
                  Abrir
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void onOpenRecordingsFolder();
                    onDismissRecorderFinished();
                  }}
                  className="matte-press-sm cursor-pointer rounded-full bg-white/10 px-2.5 py-1 text-[12px] text-[var(--km-text-primary)] hover:bg-white/15"
                >
                  Carpeta
                </button>
                <button
                  type="button"
                  onClick={onDismissRecorderFinished}
                  aria-label="Cerrar aviso"
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                >
                  ×
                </button>
              </div>
            ) : recorderMissingMsg ? (
              <div className="km-glass-pill animate-overlay-in pointer-events-auto flex items-center gap-2.5 rounded-full py-1.5 pr-2 pl-4 text-[12.5px] text-[var(--km-text-primary)]">
                <span className="max-w-[360px] truncate">
                  {recorderMissingMsg}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onDismissRecorderMissing();
                    onOpenComponents();
                  }}
                  className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium"
                >
                  Componentes
                </button>
                <button
                  type="button"
                  onClick={onDismissRecorderMissing}
                  aria-label="Cerrar aviso"
                  className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                >
                  ×
                </button>
              </div>
            ) : (
              <div className="km-glass-pill animate-overlay-in pointer-events-auto rounded-full px-4 py-1.5 text-[12.5px] text-[var(--km-text-primary)]">
                {hardwareNotice}
              </div>
            )}
          </div>
        ) : null}

        {/* Fila inferior: selector discreto de fondo + dock */}
        <div className="relative flex items-end justify-center">
          <div className="pointer-events-auto absolute bottom-0 left-0 flex items-center">
            <div className="km-glass-pill flex h-10 items-center gap-1 rounded-full px-1.5">
              <button
                type="button"
                onClick={onSelectWallpaperFolder}
                aria-label="Carpeta de fondos"
                title={
                  folderName
                    ? `${folderName} (${totalSlides}) · Cambiar carpeta`
                    : "Elegir carpeta de fondos"
                }
                className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
              >
                <svg
                  width="14.5"
                  height="14.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>

              {totalSlides > 1 ? (
                <>
                  <button
                    type="button"
                    onClick={onPreviousWallpaper}
                    aria-label="Fondo anterior"
                    title="Fondo anterior (←)"
                    className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M10 3.5L5.5 8L10 12.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>

                  <button
                    type="button"
                    onClick={onNextWallpaper}
                    aria-label="Fondo siguiente"
                    title="Fondo siguiente (→)"
                    className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M6 3.5L10.5 8L6 12.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </>
              ) : null}
            </div>
          </div>

          {/* Dock central */}
          <div className="km-glass-pill pointer-events-auto flex max-w-[calc(100vw-220px)] flex-wrap items-center justify-center gap-2 rounded-full px-3 py-2.5">
            <div
              role="radiogroup"
              aria-label="Perfil de rendimiento"
              className="flex items-center gap-0.5 rounded-full bg-black/20 p-0.5"
            >
              {POWER_MODES.map((m) => {
                const selected = hw.powerMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={m.title}
                    onClick={() => void onSelectPowerMode(m.id)}
                    className={`matte-press-sm h-9 cursor-pointer rounded-full px-4 text-[13.5px] whitespace-nowrap transition-all ${
                      selected
                        ? "km-active-pill font-semibold"
                        : "font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {canBatteryLimit ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-4.5 w-px bg-[var(--km-divider)]"
                />
                <DockInlineSwitch
                  label="Batería 80%"
                  title="Limitar carga al 80%"
                  enabled={hw.batteryLimiter}
                  onToggle={() => void onToggleBatteryLimiter()}
                />
              </>
            ) : null}

            {canControlFans ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-4.5 w-px bg-[var(--km-divider)]"
                />
                <DockInlineSwitch
                  label="Max Fan"
                  title="Ventiladores al 100%"
                  enabled={hw.maxFan}
                  onToggle={() => void onToggleMaxFan()}
                />
              </>
            ) : null}

            <span
              aria-hidden="true"
              className="h-4.5 w-px bg-[var(--km-divider)]"
            />

            {dockPreset ? (
              <div ref={presetWrapRef} className="relative flex items-center">
                <div
                  className={`flex h-9 items-center overflow-hidden rounded-full border transition-colors ${
                    dockPresetActive
                      ? "km-active-pill"
                      : "border-transparent bg-white/[0.06] text-[var(--km-text-secondary)]"
                  }`}
                >
                  <button
                    type="button"
                    disabled={Boolean(busyPresetId)}
                    onClick={() => void onTogglePreset(dockPreset)}
                    title={
                      dockPresetActive
                        ? `${dockPreset.name} activo · Pulsa para volver a Equilibrado`
                        : `${dockPreset.name} (${formatPresetSummary(dockPreset)})`
                    }
                    className="matte-press-sm flex h-full cursor-pointer items-center bg-transparent pr-2.5 pl-4 text-[13.5px] font-medium whitespace-nowrap text-current transition-colors hover:bg-white/[0.08] disabled:opacity-55"
                  >
                    <span className="max-w-[128px] truncate">
                      {busyPresetId === dockPreset.id
                        ? "Aplicando…"
                        : dockPreset.name}
                    </span>
                  </button>

                  <span
                    aria-hidden="true"
                    className="h-4 w-px bg-current opacity-20"
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setRecordMenuOpen(false);
                      setPresetPopoverOpen((prev) => !prev);
                    }}
                    aria-expanded={presetPopoverOpen}
                    aria-label="Perfiles rápidos"
                    title="Perfiles rápidos"
                    className="matte-press-sm flex h-full w-7 cursor-pointer items-center justify-center bg-transparent text-current opacity-80 transition-colors hover:bg-white/[0.1] hover:opacity-100"
                  >
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      className={`transition-transform duration-200 ${
                        presetPopoverOpen ? "rotate-180" : ""
                      }`}
                    >
                      <path
                        d="M4 10L8 6L12 10"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>

                {presetPopoverOpen ? (
                  <div
                    role="dialog"
                    aria-label="Perfiles rápidos"
                    className="km-glass-pill animate-overlay-in absolute right-0 bottom-[calc(100%+14px)] z-35 flex w-[312px] flex-col gap-2.5 rounded-[22px] p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                        Perfiles rápidos
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={onResetPresets}
                          className="cursor-pointer text-[11.5px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                        >
                          Restablecer
                        </button>
                        {canAddPreset && !presetFormOpen ? (
                          <button
                            type="button"
                            onClick={openNewPresetForm}
                            className="km-active-pill matte-press-sm cursor-pointer rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
                          >
                            + Nuevo
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      {presets.map((preset) => {
                        const isActive = activePresetId === preset.id;
                        return (
                          <div
                            key={preset.id}
                            className={`flex items-center justify-between gap-2 rounded-[14px] border px-3 py-2 transition-colors ${
                              isActive
                                ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]"
                                : "border-[var(--km-border-soft)] bg-black/20"
                            }`}
                          >
                            <button
                              type="button"
                              disabled={Boolean(busyPresetId)}
                              onClick={() => {
                                void onTogglePreset(preset);
                                setPresetPopoverOpen(false);
                              }}
                              className="min-w-0 flex-1 cursor-pointer bg-transparent p-0 text-left"
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                                  {preset.name}
                                </span>
                                {isActive ? (
                                  <span className="rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--km-accent-text)]">
                                    Activo
                                  </span>
                                ) : null}
                              </div>
                              <span className="font-mono-num block truncate text-[11px] text-[var(--km-text-secondary)]">
                                {formatPresetSummary(preset)}
                              </span>
                            </button>

                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditPresetForm(preset)}
                                title={`Editar ${preset.name}`}
                                className="matte-press-sm cursor-pointer rounded-full bg-white/[0.08] px-2 py-1 text-[11px] text-[var(--km-text-secondary)] hover:bg-white/[0.15] hover:text-[var(--km-text-primary)]"
                              >
                                Editar
                              </button>
                              {presets.length > 1 ? (
                                <button
                                  type="button"
                                  onClick={() => onDeletePreset(preset.id)}
                                  aria-label={`Eliminar ${preset.name}`}
                                  className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-white/[0.06] text-[13px] text-[var(--km-text-muted)] hover:bg-[var(--km-danger-soft)] hover:text-[var(--km-danger)]"
                                >
                                  ×
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {presetFormOpen ? (
                      <form
                        onSubmit={handleSavePreset}
                        className="flex flex-col gap-2.5 border-t border-[var(--km-divider)] pt-2.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[12px] font-semibold text-[var(--km-text-heading)]">
                            {editingPresetId
                              ? "Editar perfil"
                              : `Nuevo perfil (${presets.length}/${MAX_USER_PRESETS})`}
                          </span>
                          <button
                            type="button"
                            onClick={() => setPresetFormOpen(false)}
                            className="cursor-pointer text-[11.5px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                          >
                            Cancelar
                          </button>
                        </div>

                        <input
                          type="text"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          maxLength={28}
                          placeholder="Nombre del perfil"
                          className="matte-input w-full rounded-[11px] px-3 py-1.5 text-[12.5px]"
                        />

                        <div className="grid grid-cols-3 gap-0.5 rounded-full border border-[var(--km-border-soft)] bg-black/25 p-0.5">
                          {PRESET_CPU_CHOICES.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => setDraftCpu(c.id)}
                              className={`h-6.5 cursor-pointer rounded-full text-[11px] font-medium ${
                                draftCpu === c.id
                                  ? "km-active-pill font-semibold"
                                  : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                              }`}
                            >
                              {c.label}
                            </button>
                          ))}
                        </div>

                        <div className="grid grid-cols-4 gap-0.5 rounded-full border border-[var(--km-border-soft)] bg-black/25 p-0.5">
                          {PRESET_FAN_CHOICES.map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setDraftFan(f.id)}
                              className={`h-6.5 cursor-pointer rounded-full text-[11px] font-medium ${
                                draftFan === f.id
                                  ? "km-active-pill font-semibold"
                                  : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>

                        <button
                          type="submit"
                          disabled={draftName.trim().length === 0}
                          className="km-active-pill matte-press-sm h-8 w-full cursor-pointer rounded-full text-[12px] font-semibold disabled:opacity-45"
                        >
                          Guardar
                        </button>
                      </form>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Grabar pantalla */}
            <div ref={recordWrapRef} className="relative flex items-center">
              {isRecordingOrPaused ? (
                <div className="flex h-8.5 items-center gap-1.5 rounded-full border border-[var(--km-danger-border)] bg-[var(--km-danger-soft)] pr-1 pl-3">
                  <span
                    style={{
                      backgroundColor:
                        recorderStatus.phase === "paused"
                          ? "var(--km-thermal-warm)"
                          : "var(--km-rec-red)",
                    }}
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      recorderStatus.phase === "recording" ? "km-rec-pulse" : ""
                    }`}
                  />
                  <span className="font-mono-num text-[12px] font-semibold text-[var(--km-text-heading)]">
                    {formatRecordingDuration(liveElapsedSecs)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void onTogglePauseRecording()}
                    title={
                      recorderStatus.phase === "paused" ? "Reanudar" : "Pausar"
                    }
                    aria-label={
                      recorderStatus.phase === "paused"
                        ? "Reanudar grabación"
                        : "Pausar grabación"
                    }
                    className="matte-press-sm flex h-6.5 w-6.5 cursor-pointer items-center justify-center rounded-full bg-white/10 text-[var(--km-text-primary)] hover:bg-white/20"
                  >
                    {recorderStatus.phase === "paused" ? (
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 12 12"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <path d="M3 2.2L10 6L3 9.8V2.2Z" />
                      </svg>
                    ) : (
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 12 12"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <rect x="2.5" y="2" width="2.5" height="8" rx="0.8" />
                        <rect x="7" y="2" width="2.5" height="8" rx="0.8" />
                      </svg>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onStopRecording()}
                    title="Detener grabación"
                    aria-label="Detener grabación"
                    style={{
                      backgroundColor: "var(--km-rec-red)",
                      color: "#ffffff",
                    }}
                    className="matte-press-sm flex h-6.5 w-6.5 cursor-pointer items-center justify-center rounded-full hover:opacity-90"
                  >
                    <svg
                      width="9"
                      height="9"
                      viewBox="0 0 10 10"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <rect x="1.5" y="1.5" width="7" height="7" rx="1.4" />
                    </svg>
                  </button>
                </div>
              ) : isBusyRecording ? (
                <span className="font-mono-num flex h-8.5 items-center rounded-full bg-white/10 px-3 text-[12px] font-medium text-[var(--km-accent-text)]">
                  {recorderStatus.phase === "converting"
                    ? "Creando GIF…"
                    : "Eligiendo pantalla…"}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPresetPopoverOpen(false);
                    setRecordMenuOpen((prev) => !prev);
                  }}
                  aria-expanded={recordMenuOpen}
                  title="Grabar pantalla"
                  className={`matte-press-sm flex h-9 cursor-pointer items-center gap-2 rounded-full border px-4 text-[13.5px] font-medium whitespace-nowrap transition-colors ${
                    recordMenuOpen
                      ? "km-active-pill"
                      : "border-transparent bg-white/[0.06] text-[var(--km-text-secondary)] hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
                  }`}
                >
                  <span
                    style={{ backgroundColor: "var(--km-rec-red)" }}
                    className="h-2 w-2 shrink-0 rounded-full"
                  />
                  <span>Grabar</span>
                </button>
              )}

              {recordMenuOpen ? (
                <div
                  role="menu"
                  aria-label="Opciones de grabación"
                  className="km-glass-pill animate-overlay-in absolute right-0 bottom-[calc(100%+14px)] z-35 flex w-[256px] flex-col gap-0.5 rounded-[20px] p-2"
                >
                  {RECORDING_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setRecordMenuOpen(false);
                        void onStartRecording(opt.mode);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-white/10"
                    >
                      <span className="text-[12.5px] font-medium text-[var(--km-text-primary)]">
                        {opt.label}
                      </span>
                      <span className="text-[11px] text-[var(--km-text-muted)]">
                        {opt.hint}
                      </span>
                    </button>
                  ))}

                  <div className="my-1 border-t border-[var(--km-divider)]" />

                  {recorderStatus.hasSpectacle ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setRecordMenuOpen(false);
                        void onLaunchSpectacle();
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-white/10"
                    >
                      <span className="text-[12.5px] text-[var(--km-text-secondary)]">
                        Abrir Spectacle
                      </span>
                      <span className="text-[11px] text-[var(--km-text-muted)]">
                        Captura
                      </span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setRecordMenuOpen(false);
                      void onOpenRecordingsFolder();
                    }}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-white/10"
                  >
                    <span className="text-[12.5px] text-[var(--km-text-secondary)]">
                      Grabaciones
                    </span>
                    <span className="font-mono-num text-[11px] text-[var(--km-text-muted)]">
                      Abrir
                    </span>
                  </button>
                </div>
              ) : null}
            </div>

            {/* Modo Píldora */}
            <button
              type="button"
              onClick={onEnterMiniPill}
              aria-label="Modo Píldora"
              title="Modo Píldora"
              className="matte-press-sm flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/[0.06] text-[var(--km-text-secondary)] transition-colors hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
            >
              <svg
                width="14.5"
                height="14.5"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <rect
                  x="3.5"
                  y="7.5"
                  width="17"
                  height="9"
                  rx="4.5"
                  stroke="currentColor"
                  strokeWidth="1.75"
                />
                <circle cx="8.5" cy="12" r="1.5" fill="currentColor" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
