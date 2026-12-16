import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
  onSetFanSpeeds: (cpuPct: number, gpuPct: number, label: string) => Promise<void>;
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
  {
    id: "quiet",
    label: "Silencio",
    title: "Reduce consumo y ruido al mínimo para trabajar o alargar la batería",
  },
  {
    id: "balanced",
    label: "Equilibrado",
    title: "Fluidez diaria y en juegos con temperaturas controladas",
  },
  {
    id: "turbo",
    label: "Turbo",
    title: "Libera el máximo rendimiento del procesador y refuerza ventilación",
  },
];

const CPU_INLINE_MODES: {
  id: Exclude<CpuLimitMode, "custom">;
  label: string;
}[] = [
  { id: "eco", label: "Silencio 50%" },
  { id: "gaming", label: "Equilibrado 90%" },
  { id: "turbo", label: "Turbo 100%" },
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
  { mode: "video", label: "Grabar pantalla", hint: "Solo vídeo" },
  { mode: "sound", label: "Con sonido del equipo", hint: "Vídeo y audio" },
  { mode: "mic", label: "Con micrófono", hint: "Vídeo y voz" },
  { mode: "sound_mic", label: "Sonido y micrófono", hint: "Todo junto" },
  { mode: "gif", label: "Grabar GIF", hint: "Clip ligero" },
];

const DEFAULT_STACK_ORDER: PortadaWidgetId[] = ["cpu", "gpu", "fans", "system"];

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
  // Popovers del dock: grabación y perfiles rápidos
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);
  const recordWrapRef = useRef<HTMLDivElement | null>(null);

  const [presetPopoverOpen, setPresetPopoverOpen] = useState(false);
  const presetWrapRef = useRef<HTMLDivElement | null>(null);
  const [presetFormOpen, setPresetFormOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftCpu, setDraftCpu] = useState<PresetCpuChoice>("gaming");
  const [draftFan, setDraftFan] = useState<PresetFanChoice>("breeze");

  // Tarjetas CPU y GPU desplegables en línea
  const [cpuExpanded, setCpuExpanded] = useState(false);
  const [gpuExpanded, setGpuExpanded] = useState(false);

  // Estado interactivo del deslizador de ventiladores en Portada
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
      const targetPct = fanSliderPct > 0 ? fanSliderPct : 60;
      setFanSliderPct(targetPct);
      setFanBusy(true);
      try {
        await onSetFanSpeeds(
          targetPct,
          targetPct,
          `Ventiladores al ${targetPct}%.`,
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
        ? "Ventiladores en Auto."
        : mode === "breeze"
          ? "Ventiladores en Brisa (50%)."
          : "Ventiladores en Turbo (100%).";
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
        pct === 0
          ? "Ventiladores en Auto."
          : `Ventiladores ajustados al ${pct}%.`,
      );
    } finally {
      setFanBusy(false);
    }
  };

  // Gestor de presets en el popover del dock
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

  // Sistema de widgets arrastrables + escala individual + guías magnéticas
  const {
    layout,
    snapshotPositions,
    toggleWidget,
    moveWidget,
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
    setCanvasSize((prev) =>
      prev.width === Math.round(cRect.width) &&
      prev.height === Math.round(cRect.height)
        ? prev
        : { width: Math.round(cRect.width), height: Math.round(cRect.height) },
    );

    const nextSizes: Partial<
      Record<PortadaWidgetId, { width: number; height: number }>
    > = {};
    for (const { id } of WIDGET_CATALOG) {
      const el = contentRefs.current[id] ?? widgetRefs.current[id];
      if (el) {
        nextSizes[id] = {
          width: Math.round(el.offsetWidth),
          height: Math.round(el.offsetHeight),
        };
      }
    }
    setNaturalSizes(nextSizes);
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
        const el = contentRefs.current[id] ?? widgetRefs.current[id];
        if (el) ro.observe(el);
      }
    }
    window.addEventListener("resize", measureAll);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measureAll);
    };
  }, [measureAll, layout, editLayoutMode, showFanSlider, cpuExpanded, gpuExpanded]);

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
        for (const id of DEFAULT_STACK_ORDER) {
          const el = widgetRefs.current[id];
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const maxX = Math.max(1, cRect.width - r.width);
          const maxY = Math.max(1, cRect.height - r.height);
          captured[id] = {
            xPct: Math.max(0, Math.min(1, (r.left - cRect.left) / maxX)),
            yPct: Math.max(0, Math.min(1, (r.top - cRect.top) / maxY)),
          };
        }
        snapshotPositions(captured);
      }
    }
  }, [editLayoutMode, layout.customized, snapshotPositions]);

  const getScaledSize = useCallback(
    (id: PortadaWidgetId): { width: number; height: number } => {
      const base = naturalSizes[id] ?? {
        width: id === "clock" ? 236 : 336,
        height: 112,
      };
      const scale = layout.widgets[id]?.scale ?? 1;
      return {
        width: Math.round(base.width * scale),
        height: Math.round(base.height * scale),
      };
    },
    [layout.widgets, naturalSizes],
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
    const originLeft = wRect.left - cRect.left;
    const originTop = wRect.top - cRect.top;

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

    // Recolecta rectángulos escalados de las demás tarjetas visibles para snapping magnético
    const others: WidgetRect[] = [];
    for (const { id: otherId } of WIDGET_CATALOG) {
      if (otherId === id || !layout.widgets[otherId].visible) continue;
      const otherEl = widgetRefs.current[otherId];
      if (!otherEl) continue;
      const oSize = getScaledSize(otherId);
      const oMaxX = Math.max(0, cWidth - oSize.width);
      const oMaxY = Math.max(0, cHeight - oSize.height);
      others.push({
        id: otherId,
        left: Math.round(layout.widgets[otherId].xPct * oMaxX),
        top: Math.round(layout.widgets[otherId].yPct * oMaxY),
        width: oSize.width,
        height: oSize.height,
      });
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

    // Sonido acústico sutil SOLO en el flanco de subida al acoplar a una guía nueva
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
    const canvasEl = canvasRef.current;
    if (canvasEl) {
      const maxX = Math.max(1, canvasEl.clientWidth - draggingState.scaledWidth);
      const maxY = Math.max(1, canvasEl.clientHeight - draggingState.scaledHeight);
      const xPct = Math.max(0, Math.min(1, draggingState.liveLeft / maxX));
      const yPct = Math.max(0, Math.min(1, draggingState.liveTop / maxY));
      moveWidget(id, xPct, yPct);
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

  // Cierre exterior / Esc para popover de grabación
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

  // Cierre exterior / Esc para popover de perfiles rápidos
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

  // Cálculos de métricas
  const cpuUsage = Math.max(0, Math.min(100, Math.round(metrics.cpuUsage)));
  const cpuTemp = Math.round(metrics.cpuTempC);
  const cpuTempLabel = getHumanTempLabel(cpuTemp);
  const cpuIsHot = cpuTempLabel === "Alta";
  const cpuIsWarm = cpuTempLabel === "Tibia";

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
    return integratedGpu.powerState === "suspended" ? "Reposo" : "Escritorio";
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

  // Renderizado de cada widget modular (336px protagonistas)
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
              title={
                cpuExpanded
                  ? "Ocultar controles de procesador"
                  : "Mostrar controles rápidos de procesador"
              }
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

            {/* Controles en línea al desplegar la tarjeta CPU */}
            {cpuExpanded ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-col gap-2 border-t border-[var(--km-divider)] pt-2.5"
              >
                <div
                  role="radiogroup"
                  aria-label="Límite del procesador"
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
                        onClick={() => void onSetCpuLimit(m.id)}
                        className={`matte-press-sm h-7 cursor-pointer rounded-full px-1.5 text-[11px] whitespace-nowrap transition-all ${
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
                  <span>Modo Turbo</span>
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
            {/* Cabecera compacta colapsable (espejo exacto de CPU) */}
            <button
              type="button"
              onClick={() => {
                if (!editLayoutMode) setGpuExpanded((prev) => !prev);
              }}
              aria-expanded={gpuExpanded}
              title={
                gpuExpanded
                  ? "Ocultar detalles de GPU"
                  : "Ver detalles de las gráficas detectadas"
              }
              className="flex w-full cursor-pointer flex-col gap-2.5 bg-transparent p-0 text-left"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                    GPU
                  </span>
                  {(hasDedicatedGpu && !dgpuSuspended) ||
                  (hasSingleIgpu && typeof integratedGpu?.usagePct === "number") ? (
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

            {/* Detalle expandido de todas las GPUs detectadas en el equipo */}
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
                        {dgpuSuspended ? "Reposo D3cold" : "Activa"}
                      </span>
                    </div>

                    {dgpuSuspended ? (
                      <span className="text-[11.5px] text-[var(--km-text-muted)]">
                        GPU dedicada · Ahorro profundo (0 W)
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
                          : "Activa"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--km-text-secondary)]">
                      <span>Gráficos integrados</span>
                      <span className="font-mono-num text-[var(--km-text-primary)]">
                        {igpuFreqText
                          ? igpuFreqText
                          : igpuTemp !== null
                            ? `${igpuTemp}°C`
                            : "Memoria compartida"}
                      </span>
                    </div>

                    {igpuFreqText ? (
                      <span className="text-[11px] text-[var(--km-text-muted)]">
                        {igpuTemp !== null
                          ? `${igpuTemp}°C · Memoria compartida`
                          : "Memoria compartida"}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {!dedicatedGpu && !integratedGpu ? (
                  <span className="text-[12px] text-[var(--km-text-muted)]">
                    Gráficos estándar del sistema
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
                        min={0}
                        max={100}
                        step={5}
                        disabled={fanBusy}
                        value={fanSliderPct}
                        aria-label="Velocidad manual de ventiladores"
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setFanManualSelected(
                            val > 0 && val !== 50 && val !== 100,
                          );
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
                      {fanSliderPct}%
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

      case "cpuControl":
        return (
          <div className="km-glass flex w-[336px] flex-col gap-2.5 rounded-[20px] px-4.5 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                Control CPU
              </span>
              <span className="font-mono-num text-[12px] font-medium text-[var(--km-text-muted)]">
                {hw.cpuMaxPerfPct}%
              </span>
            </div>

            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="flex flex-col gap-2"
            >
              <div
                role="radiogroup"
                aria-label="Perfil de procesador"
                className="grid grid-cols-3 gap-0.5 rounded-full border border-[var(--km-border-soft)] bg-black/20 p-0.5"
              >
                {POWER_MODES.map((m) => {
                  const selected = hw.powerMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => void onSelectPowerMode(m.id)}
                      className={`matte-press-sm h-7 cursor-pointer rounded-full px-2 text-[11.5px] transition-all ${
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
                <span>Modo Turbo</span>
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
          </div>
        );

      case "clock":
        return <ClockWidgetCard />;
    }
  };

  const useFreeCanvas = layout.customized || editLayoutMode;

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
                  onClick={() => toggleWidget(item.id)}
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

            {/* Botón de silencio/sonido del ajuste magnético */}
            <button
              type="button"
              onClick={toggleSnapSound}
              aria-label={
                layout.snapSoundEnabled
                  ? "Silenciar sonido de ajuste"
                  : "Activar sonido de ajuste"
              }
              title={
                layout.snapSoundEnabled
                  ? "Sonido de ajuste activado"
                  : "Sonido de ajuste silenciado"
              }
              className={`matte-press-sm flex h-7.5 w-7.5 cursor-pointer items-center justify-center rounded-full transition-colors ${
                layout.snapSoundEnabled
                  ? "bg-white/[0.08] text-[var(--km-text-primary)] hover:bg-white/[0.15]"
                  : "bg-transparent text-[var(--km-text-muted)] hover:bg-white/[0.08] hover:text-[var(--km-text-primary)]"
              }`}
            >
              {layout.snapSoundEnabled ? (
                <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
                <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
          {/* Guías magnéticas de simetría (1px translúcidas, solo durante el arrastre) */}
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
            <aside
              aria-label="Resumen de sensores"
              className="pointer-events-auto flex flex-col gap-2.5"
            >
              {DEFAULT_STACK_ORDER.map((id) =>
                layout.widgets[id].visible ? (
                  <div
                    key={id}
                    ref={(node) => {
                      widgetRefs.current[id] = node;
                      contentRefs.current[id] = node;
                    }}
                  >
                    {renderWidgetContent(id)}
                  </div>
                ) : null,
              )}
            </aside>
          ) : (
            WIDGET_CATALOG.map(({ id }) => {
              const placement = layout.widgets[id];
              if (!placement.visible) return null;

              const isDragging = draggingState?.id === id;
              const scale = placement.scale ?? 1;
              const natural = naturalSizes[id];
              const scaledSize = getScaledSize(id);
              const maxX = Math.max(0, canvasSize.width - scaledSize.width);
              const maxY = Math.max(0, canvasSize.height - scaledSize.height);
              const leftPx = isDragging
                ? draggingState.liveLeft
                : Math.round(placement.xPct * maxX);
              const topPx = isDragging
                ? draggingState.liveTop
                : Math.round(placement.yPct * maxY);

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
                  }}
                  className={`pointer-events-auto absolute top-0 left-0 will-change-transform ${
                    editLayoutMode ? "km-widget-editable" : ""
                  } ${isDragging ? "km-widget-dragging" : ""}`}
                >
                  {/* Píldora discreta de escala individual (− 100% +) solo en Editar portada */}
                  {showScaleControls ? (
                    <div
                      data-scale-controls="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      className="km-glass-pill animate-overlay-in absolute -top-9 right-0 z-30 flex h-7 items-center gap-0.5 rounded-full px-1"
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
                        title="Restablecer al 100%"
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

                  {/* Contenido escalado desde esquina superior izquierda sin distorsionar su layout interno */}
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
                  Abrir Componentes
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

        {/* Fila inferior: selector discreto de fondo + dock limpio de una sola fila */}
        <div className="relative flex items-end justify-center">
          {/* Inferior izquierda: cápsula discreta de galería / cambio de wallpaper */}
          <div className="pointer-events-auto absolute bottom-0 left-0 flex items-center">
            <div className="km-glass-pill flex h-10 items-center gap-1 rounded-full px-1.5">
              <button
                type="button"
                onClick={onSelectWallpaperFolder}
                aria-label="Elegir carpeta de fondos"
                title={
                  folderName
                    ? `Carpeta actual: ${folderName} (${totalSlides}) · Cambiar carpeta`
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

          {/* Centro inferior: Dock limpio de una sola fila (legibilidad optimizada 1080p) */}
          <div className="km-glass-pill pointer-events-auto flex max-w-[calc(100vw-220px)] flex-wrap items-center justify-center gap-2 rounded-full px-3 py-2.5">
            {/* Selector segmentado de perfil: Silencio | Equilibrado | Turbo */}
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
                  title="Limita la carga al 80% para cuidar la salud de la batería"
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
                  title="Ventiladores al máximo para enfriar rápidamente el equipo"
                  enabled={hw.maxFan}
                  onToggle={() => void onToggleMaxFan()}
                />
              </>
            ) : null}

            <span
              aria-hidden="true"
              className="h-4.5 w-px bg-[var(--km-divider)]"
            />

            {/* Perfiles rápidos con píldora alternable + chevron para gestor emergente sobre el dock */}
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
                        ? `«${dockPreset.name}» activo · Pulsa para volver a Equilibrado y Auto`
                        : `Activar «${dockPreset.name}» (${formatPresetSummary(dockPreset)})`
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
                    aria-label="Gestionar perfiles rápidos"
                    title="Cambiar o editar perfiles rápidos"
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

                {/* Popover de Perfiles rápidos sobre el dock */}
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
                          placeholder="Ej. Modo Juego, Noche, DOTA"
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
                          {editingPresetId ? "Guardar cambios" : "Guardar perfil"}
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
                      recorderStatus.phase === "paused"
                        ? "Reanudar grabación"
                        : "Pausar grabación"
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
                    title="Detener y guardar grabación"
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
                  title="Grabar pantalla, sonido o GIF"
                  className={`matte-press-sm flex h-9 cursor-pointer items-center gap-2 rounded-full border px-4 text-[13.5px] font-medium whitespace-nowrap transition-colors ${
                    recordMenuOpen
                      ? "km-active-pill"
                      : "border-transparent bg-white/[0.06] text-[var(--km-text-secondary)] hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full bg-current opacity-80"
                  />
                  <span>Grabar pantalla</span>
                </button>
              )}

              {recordMenuOpen ? (
                <div
                  role="menu"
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
                      <span className="text-[11.5px] text-[var(--km-text-muted)]">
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
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-left transition-colors hover:bg-white/10"
                    >
                      <span className="text-[12.5px] text-[var(--km-text-secondary)]">
                        Usar Spectacle
                      </span>
                      <span className="text-[11px] text-[var(--km-text-muted)]">
                        Sistema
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
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-left transition-colors hover:bg-white/10"
                  >
                    <span className="text-[12.5px] text-[var(--km-text-secondary)]">
                      Carpeta de grabaciones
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
              title="Cambiar a cápsula flotante compacta siempre visible"
              className="matte-press-sm flex h-9 cursor-pointer items-center rounded-full border border-transparent bg-white/[0.06] px-4 text-[13.5px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] transition-colors hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
            >
              <span>Modo Píldora</span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
