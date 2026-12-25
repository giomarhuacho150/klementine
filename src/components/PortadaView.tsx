import { invoke } from "@tauri-apps/api/core";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type UIEvent as ReactUIEvent,
} from "react";
import {
  COMPACT_VIEWPORT_HEIGHT,
  COMPACT_VIEWPORT_WIDTH,
  getWidgetFallbackDimensions,
  MAX_WIDGET_SCALE,
  MIN_WIDGET_SCALE,
  NARROW_VIEWPORT_WIDTH,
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
  computeSafeStageHeight,
  playSnapTick,
  resolveReflowedWidgetRects,
  settleDroppedColumnLayout,
  WIDGET_COMPACT_STACK_GAP_PX,
  WIDGET_SAFE_BOTTOM_MARGIN_PX,
  WIDGET_SAFE_TOP_MARGIN_PX,
  WIDGET_STACK_GAP_PX,
  type SnapGuideLine,
  type WidgetRect,
} from "../utils/snapGuides";
import type {
  AppProfileRule,
  AudioSinkKind,
  AudioStatus,
  CpuLimitMode,
  FanModeId,
  MediaControlAction,
  MediaStatus,
  PowerModeId,
  RecorderFinishedEvent,
  RecorderStatus,
  RecordingMode,
  RunningAppItem,
  SystemMetrics,
  SystemProfile,
  UserPreset,
  WallpaperSlide,
} from "../types/system";
import {
  isGlassSyncPaused,
  syncAllGlassSurfaces,
  syncAllGlassSurfacesNow,
  syncGlassWithin,
} from "../utils/glassSync";
import {
  formatReplayDurationLabel,
  useI18n,
  type TranslationKey,
} from "../i18n";
import {
  getHumanTempLevel,
} from "../utils/temperatures";
import { FanBladeIcon } from "./ui/FanBladeIcon";
import { KlementineSlider } from "./ui/KlementineSlider";
import { SegmentedControl } from "./ui/SegmentedControl";

interface PortadaViewProps {
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  currentSlide: WallpaperSlide | null;
  windowHidden: boolean;
  cleanCanvasMode: boolean;
  onExitCleanCanvas: () => void;
  resizeSettleSeq: number;
  closeMenusSeq: number;
  presets: UserPreset[];
  appRules: AppProfileRule[];
  activePresetId: string | null;
  busyPresetId: string | null;
  canAddPreset: boolean;
  editLayoutMode: boolean;
  onExitEditLayout: () => void;
  recorderStatus: RecorderStatus;
  replayEnabled: boolean;
  replayDurationSecs: number;
  liveElapsedSecs: number;
  recorderFinished: RecorderFinishedEvent | null;
  recorderMissingMsg: string | null;
  hardwareNotice: string | null;
  onHardwareNotice: (message: string | null) => void;
  onResetTempPeaks: () => Promise<void>;
  onSelectPowerMode: (mode: PowerModeId) => Promise<void>;
  onToggleCpuTurbo: () => Promise<void>;
  onSetFanArbiterMode: (
    mode: FanModeId,
    percent?: number,
    noticeLabel?: string,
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
  onSetRuleForPreset: (
    presetId: string,
    binding: { appName: string; matchKey: string } | null,
  ) => void;
  onStartRecording: (mode: RecordingMode) => Promise<void>;
  onTogglePauseRecording: () => Promise<void>;
  onStopRecording: () => Promise<void>;
  onSaveReplayClip: () => Promise<void>;
  onLaunchSpectacle: () => Promise<void>;
  onOpenRecordingsFolder: () => Promise<void>;
  onOpenRecordingFile: (path: string) => Promise<void>;
  onDismissRecorderFinished: () => void;
  onDismissRecorderMissing: () => void;
  onOpenComponents: () => void;
  onEnterMiniPill: () => void;
}

const WIDGET_LABEL_KEYS: Record<PortadaWidgetId, TranslationKey> = {
  cpu: "widget.cpu",
  gpu: "widget.gpu",
  fans: "widget.fans",
  system: "widget.system",
  clock: "widget.clock",
  music: "widget.music",
  apps: "widget.apps",
  audio: "widget.audio",
};

type PresetCpuChoice = "eco" | "gaming" | "turbo";
type PresetFanChoice = "auto" | "curve" | "breeze" | "turbo" | "max";

function fanChoiceToConfig(choice: PresetFanChoice): {
  fanMode: FanModeId;
  fanSpeedPct: [number, number];
} {
  if (choice === "auto") return { fanMode: "auto", fanSpeedPct: [0, 0] };
  if (choice === "curve") return { fanMode: "curve", fanSpeedPct: [0, 0] };
  if (choice === "breeze") return { fanMode: "breeze", fanSpeedPct: [55, 55] };
  if (choice === "turbo") return { fanMode: "turbo", fanSpeedPct: [85, 85] };
  return { fanMode: "max", fanSpeedPct: [100, 100] };
}

function presetToFanChoice(preset: UserPreset): PresetFanChoice {
  if (preset.fanMode === "auto") return "auto";
  if (preset.fanMode === "curve") return "curve";
  if (preset.fanMode === "max") return "max";
  if (preset.fanMode === "turbo") return "turbo";
  if (preset.fanMode === "manual" && preset.fanSpeedPct[0] >= 75) {
    return "turbo";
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

const WallpaperBackdrop = memo(function WallpaperBackdrop({
  slide,
}: {
  slide: WallpaperSlide | null;
}) {
  return (
    <div className="km-portada-canvas" aria-hidden="true">
      {slide ? (
        <img
          key={slide.id}
          src={slide.src}
          alt=""
          decoding="async"
          draggable={false}
          className="km-portada-img km-wallpaper-enter"
        />
      ) : null}
      <div className="km-portada-vignette" />
    </div>
  );
});

const ThinBar = memo(function ThinBar({
  value,
  tone = "accent",
  heightClass = "h-[5px]",
}: {
  value: number;
  tone?: "accent" | "warm" | "hot";
  heightClass?: string;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const fillBackground =
    tone === "hot"
      ? "linear-gradient(90deg, var(--km-thermal-warm) 0%, var(--km-thermal-hot) 100%)"
      : tone === "warm"
        ? "linear-gradient(90deg, var(--km-accent) 0%, var(--km-thermal-warm) 100%)"
        : "var(--km-accent)";

  return (
    <div
      className={`${heightClass} w-full overflow-hidden rounded-full bg-[var(--km-track)]`}
    >
      <div
        className="h-full rounded-full transition-[width,background] duration-220 ease-out"
        style={{ width: `${clamped}%`, background: fillBackground }}
      />
    </div>
  );
});

const DockInlineSwitch = memo(function DockInlineSwitch({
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
      className={`km-dock-control matte-press-sm flex h-10 cursor-pointer items-center gap-2.5 rounded-full bg-transparent px-3.5 text-[14.5px] font-medium whitespace-nowrap transition-colors hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-45 ${
        enabled
          ? "text-[var(--km-text-heading)]"
          : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
      }`}
    >
      <span>{label}</span>
      <span
        className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-[2px] transition-colors ${
          enabled ? "bg-[var(--km-accent)]" : "bg-[var(--km-track)]"
        }`}
      >
        <span
          className={`h-[14px] w-[14px] rounded-full shadow-xs transition-transform duration-180 ${
            enabled
              ? "translate-x-[14px] bg-[var(--km-accent-fg)]"
              : "translate-x-0 bg-[var(--km-switch-knob-off)]"
          }`}
        />
      </span>
    </button>
  );
});

const ClockWidgetCard = memo(function ClockWidgetCard({
  paused,
  editLayoutMode,
  compact,
}: {
  paused: boolean;
  editLayoutMode: boolean;
  compact: boolean;
}) {
  const { locale } = useI18n();
  const [minuteKey, setMinuteKey] = useState(() =>
    Math.floor(Date.now() / 60000),
  );

  useEffect(() => {
    if (paused) return;
    setMinuteKey(Math.floor(Date.now() / 60000));
    const id = window.setInterval(() => {
      const next = Math.floor(Date.now() / 60000);
      setMinuteKey((prev) => (prev === next ? prev : next));
    }, 10000);
    return () => window.clearInterval(id);
  }, [paused]);

  const { timeText, dateText } = useMemo(() => {
    const now = new Date(minuteKey * 60000);
    const time = now.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const dateRaw = now.toLocaleDateString(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    return {
      timeText: time,
      dateText: dateRaw.charAt(0).toUpperCase() + dateRaw.slice(1),
    };
  }, [locale, minuteKey]);

  return (
    <div
      className={`km-clock-floating flex flex-col rounded-[22px] select-none ${
        compact ? "min-w-[186px] gap-1 px-3 py-1.5" : "min-w-[240px] gap-1.5 px-4 py-2.5"
      } ${editLayoutMode ? "km-clock-edit-frame" : "border border-transparent"}`}
    >
      <span
        className={`km-clock-time font-mono-num leading-[0.94] font-semibold tracking-[-0.04em] text-white/[0.97] ${
          compact ? "text-[48px]" : "text-[68px]"
        }`}
      >
        {timeText}
      </span>
      <span
        className={`km-clock-date pl-0.5 font-medium tracking-[0.005em] text-white/[0.88] ${
          compact ? "text-[13.5px]" : "text-[15.5px]"
        }`}
      >
        {dateText}
      </span>
    </div>
  );
});

const EMPTY_MEDIA_STATUS: MediaStatus = {
  available: false,
  playerName: "",
  title: "",
  artist: "",
  album: "",
  status: "Stopped",
  artDataUrl: null,
};

function mediaStatusEqual(a: MediaStatus, b: MediaStatus): boolean {
  return (
    a.available === b.available &&
    a.playerName === b.playerName &&
    a.title === b.title &&
    a.artist === b.artist &&
    a.album === b.album &&
    a.status === b.status &&
    a.artDataUrl === b.artDataUrl
  );
}

const MusicWidgetCard = memo(function MusicWidgetCard({
  paused,
  editLayoutMode,
}: {
  paused: boolean;
  editLayoutMode: boolean;
}) {
  const { t } = useI18n();
  const [media, setMedia] = useState<MediaStatus>(EMPTY_MEDIA_STATUS);
  const [busyAction, setBusyAction] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  const fetchStatus = useCallback(async () => {
    if (
      inFlightRef.current ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      return;
    }
    inFlightRef.current = true;
    try {
      const next = await invoke<MediaStatus>("get_media_status");
      if (mountedRef.current) {
        setMedia((prev) => (mediaStatusEqual(prev, next) ? prev : next));
      }
    } catch {
      if (mountedRef.current) {
        setMedia((prev) =>
          mediaStatusEqual(prev, EMPTY_MEDIA_STATUS)
            ? prev
            : EMPTY_MEDIA_STATUS,
        );
      }
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    void fetchStatus();
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [fetchStatus, paused]);

  const handleControl = async (action: MediaControlAction) => {
    if (
      editLayoutMode ||
      busyAction ||
      !media.available ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      return;
    }
    setBusyAction(true);
    try {
      await invoke("media_control", { action });
      await fetchStatus();
      window.setTimeout(() => {
        if (mountedRef.current) void fetchStatus();
      }, 180);
    } catch {
      // Ignorar si el reproductor cerró justo al pulsar
    } finally {
      if (mountedRef.current) setBusyAction(false);
    }
  };

  const isPlaying = media.available && media.status === "Playing";

  return (
    <div className="km-glass km-card-secondary flex flex-col gap-2.5 rounded-[20px] px-4 py-3.5">
      <div className="flex items-center gap-3">
        {media.artDataUrl ? (
          <img
            src={media.artDataUrl}
            alt=""
            draggable={false}
            className="km-music-art h-13 w-13 shrink-0 rounded-[12px] border border-[var(--km-border-soft)] object-cover shadow-xs"
          />
        ) : (
          <div className="km-chip km-music-art flex h-13 w-13 shrink-0 items-center justify-center rounded-[12px] border border-[var(--km-border-soft)] text-[var(--km-accent)]">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M9 18V6.2L19 4V15.8"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle
                cx="6.5"
                cy="18"
                r="2.5"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <circle
                cx="16.5"
                cy="15.8"
                r="2.5"
                stroke="currentColor"
                strokeWidth="1.8"
              />
            </svg>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[11.5px] font-semibold tracking-[0.02em] text-[var(--km-text-muted)] uppercase">
            {media.available && media.playerName
              ? media.playerName
              : t("music.title")}
          </span>

          <span className="truncate text-[14.5px] leading-snug font-semibold text-[var(--km-text-heading)]">
            {media.available
              ? media.title || t("music.untitled")
              : t("music.noPlayback")}
          </span>
          <span className="truncate text-[13px] text-[var(--km-text-secondary)]">
            {media.available
              ? media.artist ||
                media.album ||
                media.playerName ||
                t("music.playerFallback")
              : t("music.openPlayer")}
          </span>
        </div>
      </div>

      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="flex items-center justify-center gap-2 border-t border-[var(--km-divider)] pt-2.5"
      >
        <button
          type="button"
          disabled={!media.available || busyAction}
          onClick={() => void handleControl("previous")}
          aria-label={t("music.previous")}
          title={t("music.previous")}
          className="km-chip matte-press-sm flex h-8 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-heading)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3.5 3.5V12.5M12.5 3.8L6.2 8L12.5 12.2V3.8Z"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="currentColor"
            />
          </svg>
        </button>

        <button
          type="button"
          disabled={!media.available || busyAction}
          onClick={() => void handleControl("play_pause")}
          aria-label={isPlaying ? t("music.pause") : t("music.play")}
          title={isPlaying ? t("music.pause") : t("music.play")}
          className={`matte-press-sm flex h-8.5 w-14 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
            isPlaying
              ? "km-active-pill"
              : "km-chip text-[var(--km-text-heading)]"
          }`}
        >
          {isPlaying ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="3.5" y="2.8" width="3.2" height="10.4" rx="1" fill="currentColor" />
              <rect x="9.3" y="2.8" width="3.2" height="10.4" rx="1" fill="currentColor" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M4.5 3L12.8 8L4.5 13V3Z"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth="1.1"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>

        <button
          type="button"
          disabled={!media.available || busyAction}
          onClick={() => void handleControl("next")}
          aria-label={t("music.next")}
          title={t("music.next")}
          className="km-chip matte-press-sm flex h-8 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-heading)] disabled:cursor-not-allowed disabled:opacity-35"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M12.5 3.5V12.5M3.5 3.8L9.8 8L3.5 12.2V3.8Z"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="currentColor"
            />
          </svg>
        </button>
      </div>
    </div>
  );
});

function formatAppRam(ramMb: number): string {
  if (ramMb >= 1024) {
    return `${(ramMb / 1024).toFixed(1)} GB`;
  }
  return `${Math.max(1, Math.round(ramMb))} MB`;
}

function formatAppCpu(cpuPct: number): string {
  if (cpuPct >= 1) return `${Math.round(cpuPct)}%`;
  if (cpuPct >= 0.1) return `${cpuPct.toFixed(1)}%`;
  return "0%";
}

function appMonogram(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "?";
}

function appBadgeHue(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) % 360;
  }
  return hash;
}

function runningAppsVisibleEqual(
  a: RunningAppItem[],
  b: RunningAppItem[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].name !== b[i].name ||
      a[i].processCount !== b[i].processCount ||
      a[i].iconDataUrl !== b[i].iconDataUrl ||
      formatAppRam(a[i].ramMb) !== formatAppRam(b[i].ramMb) ||
      formatAppCpu(a[i].cpuPercent) !== formatAppCpu(b[i].cpuPercent)
    ) {
      return false;
    }
  }
  return true;
}

const RunningAppsWidgetCard = memo(function RunningAppsWidgetCard({
  paused,
  compact,
  onHardwareNotice,
}: {
  paused: boolean;
  compact: boolean;
  onHardwareNotice: (message: string | null) => void;
}) {
  const { t } = useI18n();
  const [apps, setApps] = useState<RunningAppItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  const fetchApps = useCallback(async () => {
    if (
      inFlightRef.current ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      setLoaded(true);
      return;
    }
    inFlightRef.current = true;
    try {
      const next = await invoke<RunningAppItem[]>("get_running_apps");
      if (mountedRef.current) {
        setApps((prev) => (runningAppsVisibleEqual(prev, next) ? prev : next));
        setLoaded(true);
      }
    } catch {
      if (mountedRef.current) setLoaded(true);
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  const handleCloseApp = useCallback(
    async (app: RunningAppItem) => {
      if (
        closingId ||
        typeof window === "undefined" ||
        !("__TAURI_INTERNALS__" in window)
      ) {
        return;
      }
      setClosingId(app.id);
      try {
        await invoke("close_running_app", {
          appKey: app.id,
          pids: app.pids,
        });
        onHardwareNotice(t("apps.closing", { name: app.name }));
        window.setTimeout(() => {
          if (mountedRef.current) void fetchApps();
        }, 1000);
      } catch (err) {
        const msg =
          typeof err === "string"
            ? err
            : t("apps.closeError", { name: app.name });
        onHardwareNotice(msg);
      } finally {
        if (mountedRef.current) setClosingId(null);
      }
    },
    [closingId, fetchApps, onHardwareNotice, t],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    void fetchApps();
    const timer = window.setInterval(() => {
      void fetchApps();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [fetchApps, paused]);

  return (
    <div className="km-glass km-card-apps flex flex-col gap-2.5 rounded-[20px] px-4.5 py-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-semibold text-[var(--km-text-heading)]">
          {t("apps.title")}
        </span>
      </div>

      {apps.length === 0 ? (
        <div className="km-subcard rounded-[13px] px-3.5 py-3 text-[13px] text-[var(--km-text-muted)]">
          {loaded ? t("apps.empty") : t("apps.detecting")}
        </div>
      ) : (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          data-fade-bottom={
            apps.length > (compact ? 3 : 5) ? "true" : "false"
          }
          className={`km-apps-scroll flex flex-col gap-1.5 ${
            compact
              ? "matte-scroll max-h-[148px] overflow-y-auto pr-0.5 pb-2.5"
              : "matte-scroll max-h-[264px] overflow-y-auto pr-0.5 pb-2.5"
          }`}
        >
          {apps.map((app) => {
            const hue = appBadgeHue(app.name);
            const isClosing = closingId === app.id;
            return (
              <div
                key={app.id}
                className="km-subcard km-app-row flex items-center justify-between gap-2 rounded-[12px] px-2.5 py-1.5 transition-colors duration-180"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  {app.iconDataUrl ? (
                    <img
                      src={app.iconDataUrl}
                      alt=""
                      draggable={false}
                      className="h-6.5 w-6.5 shrink-0 rounded-[7px] object-contain"
                    />
                  ) : (
                    <span
                      style={{
                        backgroundColor: `hsla(${hue}, 52%, 52%, 0.22)`,
                        borderColor: `hsla(${hue}, 58%, 62%, 0.36)`,
                        color: `hsl(${hue}, 70%, 72%)`,
                      }}
                      className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-[8px] border text-[11px] font-bold tracking-[-0.02em]"
                    >
                      {appMonogram(app.name)}
                    </span>
                  )}
                  <span className="truncate text-[13.5px] font-medium text-[var(--km-text-primary)]">
                    {app.name}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <div className="font-mono-num flex shrink-0 items-baseline gap-2 text-right">
                    <span className="text-[13px] font-semibold text-[var(--km-text-heading)]">
                      {formatAppRam(app.ramMb)}
                    </span>
                    <span className="w-8.5 text-[12px] text-[var(--km-text-muted)]">
                      {formatAppCpu(app.cpuPercent)}
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={isClosing}
                    onClick={() => void handleCloseApp(app)}
                    title={t("apps.closeApp", { name: app.name })}
                    aria-label={t("apps.closeApp", { name: app.name })}
                    className="km-app-close-btn flex h-5.5 w-5.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[13px] leading-none text-[var(--km-text-muted)] hover:bg-[var(--km-danger-soft)] hover:text-[var(--km-danger)] disabled:opacity-40"
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

const EMPTY_AUDIO_STATUS: AudioStatus = {
  available: false,
  volumePercent: 0,
  muted: false,
  defaultSinkId: "",
  defaultSinkName: "",
  sinks: [],
};

function audioStatusEqual(a: AudioStatus, b: AudioStatus): boolean {
  if (
    a.available !== b.available ||
    a.volumePercent !== b.volumePercent ||
    a.muted !== b.muted ||
    a.defaultSinkId !== b.defaultSinkId ||
    a.defaultSinkName !== b.defaultSinkName ||
    a.sinks.length !== b.sinks.length
  ) {
    return false;
  }
  for (let i = 0; i < a.sinks.length; i++) {
    const sa = a.sinks[i];
    const sb = b.sinks[i];
    if (
      sa.id !== sb.id ||
      sa.name !== sb.name ||
      sa.isDefault !== sb.isDefault ||
      sa.kind !== sb.kind
    ) {
      return false;
    }
  }
  return true;
}

function AudioSinkIcon({ kind }: { kind: AudioSinkKind }) {
  switch (kind) {
    case "bluetooth":
      return (
        <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M7 7.5L17 16.5L12 21V3L17 7.5L7 16.5"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "headphones":
      return (
        <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 13V12A8 8 0 0 1 20 12V13"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <rect x="3.5" y="13" width="3.5" height="6.5" rx="1.6" stroke="currentColor" strokeWidth="1.75" />
          <rect x="17" y="13" width="3.5" height="6.5" rx="1.6" stroke="currentColor" strokeWidth="1.75" />
        </svg>
      );
    case "hdmi":
      return (
        <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="4.5" width="18" height="12" rx="2" stroke="currentColor" strokeWidth="1.75" />
          <path d="M8.5 20H15.5M12 16.5V20" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case "speakers":
      return (
        <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="5" y="3" width="14" height="18" rx="2.5" stroke="currentColor" strokeWidth="1.75" />
          <circle cx="12" cy="8" r="1.4" fill="currentColor" />
          <circle cx="12" cy="14.5" r="3.2" stroke="currentColor" strokeWidth="1.75" />
        </svg>
      );
    default:
      return (
        <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M11 5L6 9H3V15H6L11 19V5Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M15.5 9C16.8 10.4 16.8 13.6 15.5 15"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

const AUDIO_DRAG_THROTTLE_MS = 55;

function localizeSinkLabel(
  name: string,
  kind: AudioSinkKind,
  t: (key: TranslationKey) => string,
): string {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    lower === "headphones" ||
    lower === "headphone" ||
    lower === "headset" ||
    lower === "wired headphones" ||
    lower === "analog headphones" ||
    lower === "auriculares"
  ) {
    return kind === "speakers" ? t("audio.speakers") : t("audio.headphones");
  }
  if (
    lower === "speaker" ||
    lower === "speakers" ||
    lower === "internal speaker" ||
    lower === "internal speakers" ||
    lower === "built-in speaker" ||
    lower === "built-in speakers" ||
    lower === "built-in audio" ||
    lower === "altavoces"
  ) {
    return t("audio.speakers");
  }
  if (
    lower === "hdmi" ||
    lower === "hdmi output" ||
    lower === "hdmi audio" ||
    lower === "audio hdmi" ||
    lower === "displayport"
  ) {
    return t("audio.hdmiAudio");
  }
  if (lower === "salida de audio" || lower === "audio output") {
    return t("audio.outputFallback");
  }
  return trimmed;
}

const AudioWidgetCard = memo(function AudioWidgetCard({
  paused,
  editLayoutMode,
  closeMenusSeq,
  onMenuOpenChange,
  onNotice,
}: {
  paused: boolean;
  editLayoutMode: boolean;
  closeMenusSeq: number;
  onMenuOpenChange: (open: boolean) => void;
  onNotice: (message: string | null) => void;
}) {
  const { t } = useI18n();
  const [audio, setAudio] = useState<AudioStatus>(EMPTY_AUDIO_STATUS);
  const [loaded, setLoaded] = useState(false);
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  const [sinksOpen, setSinksOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(true);
  const [busy, setBusy] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const sinkWrapRef = useRef<HTMLDivElement | null>(null);
  const sinkTriggerRef = useRef<HTMLButtonElement | null>(null);

  // Estado de throttle líder/cola con coalescing del último valor (máx. 1 invocación en vuelo)
  const volInFlightRef = useRef(false);
  const volPendingRef = useRef<number | null>(null);
  const volLastSentAtRef = useRef(0);
  const volLastSentValRef = useRef<number | null>(null);
  const volTimerRef = useRef<number | null>(null);
  const volDraggingRef = useRef(false);
  const volNeedsSyncRef = useRef(false);
  const audioAvailableRef = useRef(false);
  audioAvailableRef.current = audio.available;

  const setSinksOpenSynced = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setSinksOpen((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        onMenuOpenChange(resolved);
        return resolved;
      });
    },
    [onMenuOpenChange],
  );

  useEffect(() => {
    if (closeMenusSeq > 0 || editLayoutMode) {
      setSinksOpenSynced(false);
    }
  }, [closeMenusSeq, editLayoutMode, setSinksOpenSynced]);

  useEffect(() => {
    if (!sinksOpen) return;
    const handleOutside = (e: globalThis.MouseEvent) => {
      if (
        sinkWrapRef.current &&
        !sinkWrapRef.current.contains(e.target as Node)
      ) {
        setSinksOpenSynced(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSinksOpenSynced(false);
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEsc);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEsc);
    };
  }, [sinksOpen, setSinksOpenSynced]);

  const fetchAudio = useCallback(async () => {
    if (
      inFlightRef.current ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      setLoaded(true);
      return;
    }
    inFlightRef.current = true;
    try {
      const next = await invoke<AudioStatus>("get_audio_status");
      if (mountedRef.current) {
        setAudio((prev) => {
          // Evita saltos visuales mientras el usuario arrastra el volumen en tiempo real
          const effectiveNext =
            volDraggingRef.current || volInFlightRef.current
              ? { ...next, volumePercent: prev.volumePercent }
              : next;
          return audioStatusEqual(prev, effectiveNext) ? prev : effectiveNext;
        });
        setLoaded(true);
      }
    } catch {
      if (mountedRef.current) {
        setAudio((prev) =>
          audioStatusEqual(prev, EMPTY_AUDIO_STATUS) ? prev : EMPTY_AUDIO_STATUS,
        );
        setLoaded(true);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (volTimerRef.current !== null) {
        window.clearTimeout(volTimerRef.current);
        volTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    void fetchAudio();
    const timer = window.setInterval(() => {
      void fetchAudio();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [fetchAudio, paused]);

  const flushVolumeNow = useCallback(
    async (targetPct: number, forceSend = false) => {
      if (
        !audioAvailableRef.current ||
        typeof window === "undefined" ||
        !("__TAURI_INTERNALS__" in window)
      ) {
        return;
      }

      if (volTimerRef.current !== null) {
        window.clearTimeout(volTimerRef.current);
        volTimerRef.current = null;
      }

      if (volInFlightRef.current) {
        volPendingRef.current = targetPct;
        return;
      }

      if (!forceSend && volLastSentValRef.current === targetPct) {
        if (!volDraggingRef.current && volNeedsSyncRef.current) {
          volNeedsSyncRef.current = false;
          await fetchAudio();
          if (mountedRef.current && !volDraggingRef.current) {
            setDraftVolume(null);
          }
        }
        return;
      }

      volInFlightRef.current = true;
      volLastSentAtRef.current = performance.now();
      volLastSentValRef.current = targetPct;

      try {
        await invoke("set_audio_volume", { percent: targetPct });
        if (mountedRef.current) {
          setAudio((prev) =>
            prev.volumePercent === targetPct
              ? prev
              : { ...prev, volumePercent: targetPct },
          );
        }
      } catch {
        // Ignorar si PipeWire no responde temporalmente
      } finally {
        volInFlightRef.current = false;
        if (!mountedRef.current) return;

        if (volPendingRef.current !== null) {
          const latest = volPendingRef.current;
          volPendingRef.current = null;
          if (latest !== volLastSentValRef.current || !volDraggingRef.current) {
            void flushVolumeNow(latest, !volDraggingRef.current);
            return;
          }
        }

        if (!volDraggingRef.current && volNeedsSyncRef.current) {
          volNeedsSyncRef.current = false;
          void fetchAudio().finally(() => {
            if (mountedRef.current && !volDraggingRef.current) {
              setDraftVolume(null);
            }
          });
        }
      }
    },
    [fetchAudio],
  );

  const handleVolumeChange = useCallback(
    (pct: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      setDraftVolume(clamped);
      if (
        editLayoutMode ||
        !audioAvailableRef.current ||
        typeof window === "undefined" ||
        !("__TAURI_INTERNALS__" in window)
      ) {
        return;
      }

      volDraggingRef.current = true;

      if (volInFlightRef.current) {
        volPendingRef.current = clamped;
        return;
      }

      const elapsed = performance.now() - volLastSentAtRef.current;
      if (elapsed >= AUDIO_DRAG_THROTTLE_MS) {
        void flushVolumeNow(clamped);
      } else {
        volPendingRef.current = clamped;
        if (volTimerRef.current === null) {
          const delay = Math.max(8, Math.ceil(AUDIO_DRAG_THROTTLE_MS - elapsed));
          volTimerRef.current = window.setTimeout(() => {
            volTimerRef.current = null;
            if (!mountedRef.current || volInFlightRef.current) return;
            if (volPendingRef.current !== null) {
              const latest = volPendingRef.current;
              volPendingRef.current = null;
              void flushVolumeNow(latest);
            }
          }, delay);
        }
      }
    },
    [editLayoutMode, flushVolumeNow],
  );

  const commitVolume = useCallback(
    (pct: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      volDraggingRef.current = false;
      if (
        editLayoutMode ||
        !audioAvailableRef.current ||
        typeof window === "undefined" ||
        !("__TAURI_INTERNALS__" in window)
      ) {
        setDraftVolume(null);
        return;
      }

      volNeedsSyncRef.current = true;
      if (volTimerRef.current !== null) {
        window.clearTimeout(volTimerRef.current);
        volTimerRef.current = null;
      }

      if (volInFlightRef.current) {
        volPendingRef.current = clamped;
        return;
      }

      volPendingRef.current = null;
      const needsFinalDispatch = volLastSentValRef.current !== clamped;
      void flushVolumeNow(clamped, needsFinalDispatch);
    },
    [editLayoutMode, flushVolumeNow],
  );

  const handleToggleMute = async () => {
    if (
      editLayoutMode ||
      busy ||
      !audio.available ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      return;
    }
    setBusy(true);
    try {
      await invoke("toggle_audio_mute");
      await fetchAudio();
    } catch {
      // Ignorar
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSelectSink = async (sinkId: string) => {
    if (
      editLayoutMode ||
      busy ||
      !audio.available ||
      sinkId === audio.defaultSinkId ||
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      setSinksOpenSynced(false);
      return;
    }
    const chosenSink = audio.sinks.find((s) => s.id === sinkId) ?? null;
    setBusy(true);
    try {
      await invoke("set_default_audio_sink", { sinkId });
      await fetchAudio();
      setSinksOpenSynced(false);
      if (mountedRef.current) {
        const cleanLabel = chosenSink
          ? localizeSinkLabel(chosenSink.name, chosenSink.kind, t)
          : t("audio.outputFallback");
        onNotice(t("audio.usingSink", { name: cleanLabel }));
      }
    } catch {
      // Ignorar
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleToggleSinksMenu = () => {
    if (editLayoutMode) return;
    if (!sinksOpen && sinkTriggerRef.current) {
      const rect = sinkTriggerRef.current.getBoundingClientRect();
      const centerY = rect.top + rect.height / 2;
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUpward(centerY > window.innerHeight * 0.5 || spaceBelow < 220);
    }
    setSinksOpenSynced((prev) => !prev);
  };

  const displayVolume = draftVolume ?? audio.volumePercent;
  const activeSink =
    audio.sinks.find((s) => s.isDefault) ?? audio.sinks[0] ?? null;

  return (
    <div className="km-glass km-card-secondary flex flex-col gap-2.5 rounded-[20px] px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[14.5px] font-semibold text-[var(--km-text-heading)]">
          {t("audio.title")}
        </span>
        {audio.available ? (
          <span className="font-mono-num text-[13px] font-semibold text-[var(--km-text-heading)]">
            {audio.muted ? t("audio.muted") : `${displayVolume}%`}
          </span>
        ) : null}
      </div>

      {!audio.available ? (
        <div className="km-subcard rounded-[13px] px-3 py-2.5 text-[13px] text-[var(--km-text-muted)]">
          {loaded ? t("audio.noOutput") : t("audio.detecting")}
        </div>
      ) : (
        <>
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="flex items-center gap-2.5"
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggleMute()}
              aria-label={audio.muted ? t("audio.unmute") : t("audio.muteAria")}
              title={audio.muted ? t("audio.unmute") : t("audio.mute")}
              className={`matte-press-sm flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:opacity-50 ${
                audio.muted
                  ? "km-active-pill"
                  : "km-chip text-[var(--km-text-primary)]"
              }`}
            >
              {audio.muted || displayVolume === 0 ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M11 5L6 9H3V15H6L11 19V5Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M21 9.5L16 14.5M16 9.5L21 14.5"
                    stroke="currentColor"
                    strokeWidth="1.85"
                    strokeLinecap="round"
                  />
                </svg>
              ) : displayVolume < 50 ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M11 5L6 9H3V15H6L11 19V5Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M15.5 8.8C16.8 10.2 16.8 13.8 15.5 15.2"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M11 5L6 9H3V15H6L11 19V5Z"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M15.5 8.5C16.8 9.9 16.8 14.1 15.5 15.5M18.5 6C21 8.6 21 15.4 18.5 18"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </button>

            <KlementineSlider
              min={0}
              max={100}
              step={1}
              disabled={busy}
              dimmed={audio.muted && draftVolume === null}
              value={displayVolume}
              ariaLabel={t("audio.volumeAria")}
              onChange={handleVolumeChange}
              onCommit={commitVolume}
            />
          </div>

          {audio.sinks.length > 0 ? (
            <div
              ref={sinkWrapRef}
              onPointerDown={(e) => e.stopPropagation()}
              className="relative flex flex-col border-t border-[var(--km-divider)] pt-2"
            >
              {audio.sinks.length === 1 && activeSink ? (
                <div className="km-subcard flex items-center gap-2 rounded-[11px] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--km-text-secondary)]">
                  <span className="shrink-0 text-[var(--km-accent)]">
                    <AudioSinkIcon kind={activeSink.kind} />
                  </span>
                  <span className="truncate">
                    {localizeSinkLabel(activeSink.name, activeSink.kind, t)}
                  </span>
                </div>
              ) : (
                <>
                  <button
                    ref={sinkTriggerRef}
                    type="button"
                    onClick={handleToggleSinksMenu}
                    aria-expanded={sinksOpen}
                    aria-haspopup="listbox"
                    className="km-subcard matte-press-sm flex w-full cursor-pointer items-center justify-between gap-2 rounded-[11px] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--km-text-primary)] transition-colors hover:bg-[var(--km-subcard-hover)]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-[var(--km-accent)]">
                        <AudioSinkIcon kind={activeSink?.kind ?? "other"} />
                      </span>
                      <span className="truncate">
                        {activeSink
                          ? localizeSinkLabel(activeSink.name, activeSink.kind, t)
                          : t("audio.outputFallback")}
                      </span>
                    </span>
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      className={`shrink-0 text-[var(--km-text-muted)] transition-transform duration-180 ${
                        sinksOpen
                          ? openUpward
                            ? "rotate-0"
                            : "rotate-180"
                          : openUpward
                            ? "rotate-180"
                            : ""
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
                  </button>

                  {sinksOpen ? (
                    <div
                      role="listbox"
                      aria-label={t("audio.outputsAria")}
                      className={`km-floating-menu matte-scroll absolute right-0 left-0 z-40 flex max-h-[208px] flex-col gap-1 overflow-y-auto rounded-[15px] p-1.5 ${
                        openUpward
                          ? "animate-dropup-in bottom-[calc(100%+8px)]"
                          : "animate-overlay-in top-[calc(100%+8px)]"
                      }`}
                    >
                      {audio.sinks.map((sink) => {
                        const sinkLabel = localizeSinkLabel(
                          sink.name,
                          sink.kind,
                          t,
                        );
                        return (
                        <button
                          key={sink.id}
                          type="button"
                          role="option"
                          aria-selected={sink.isDefault}
                          disabled={busy}
                          onClick={() => void handleSelectSink(sink.id)}
                          title={sinkLabel}
                          className={`matte-press-sm flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[12.5px] transition-colors disabled:opacity-50 ${
                            sink.isDefault
                              ? "km-active-pill font-semibold"
                              : "bg-transparent font-medium text-[var(--km-text-secondary)] hover:bg-[var(--km-chip-hover)] hover:text-[var(--km-text-primary)]"
                          }`}
                        >
                          <span className="shrink-0 opacity-90">
                            <AudioSinkIcon kind={sink.kind} />
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {sinkLabel}
                          </span>
                          {sink.isDefault ? (
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 16 16"
                              fill="none"
                              aria-hidden="true"
                              className="shrink-0"
                            >
                              <path
                                d="M3.5 8.5L6.5 11.5L12.5 5"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          ) : null}
                        </button>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
});

export function PortadaView({
  metrics,
  profile,
  currentSlide,
  windowHidden,
  cleanCanvasMode,
  onExitCleanCanvas,
  resizeSettleSeq,
  closeMenusSeq,
  presets,
  appRules,
  activePresetId,
  busyPresetId,
  canAddPreset,
  editLayoutMode,
  onExitEditLayout,
  recorderStatus,
  replayEnabled,
  replayDurationSecs,
  liveElapsedSecs,
  recorderFinished,
  recorderMissingMsg,
  hardwareNotice,
  onHardwareNotice,
  onResetTempPeaks,
  onSelectPowerMode,
  onToggleCpuTurbo,
  onSetFanArbiterMode,
  onToggleBatteryLimiter,
  onToggleMaxFan,
  onTogglePreset,
  onCreatePreset,
  onUpdatePreset,
  onDeletePreset,
  onResetPresets,
  onSetRuleForPreset,
  onStartRecording,
  onTogglePauseRecording,
  onStopRecording,
  onSaveReplayClip,
  onLaunchSpectacle,
  onOpenRecordingsFolder,
  onOpenRecordingFile,
  onDismissRecorderFinished,
  onDismissRecorderMissing,
  onOpenComponents,
  onEnterMiniPill,
}: PortadaViewProps) {
  const { lang, t } = useI18n();
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);

  const powerModes: { id: PowerModeId; label: string; title: string }[] = [
    { id: "quiet", label: t("power.quiet"), title: t("power.quietDesc") },
    {
      id: "balanced",
      label: t("power.balanced"),
      title: t("power.balancedDesc"),
    },
    { id: "turbo", label: t("power.turbo"), title: t("power.turboDesc") },
  ];

  const fanCardModes: { id: "auto" | "curve" | "manual"; label: string }[] = [
    { id: "auto", label: t("fans.modeAuto") },
    { id: "curve", label: t("fans.modeCurve") },
    { id: "manual", label: t("fans.modeManual") },
  ];

  const presetCpuChoices: { id: PresetCpuChoice; label: string }[] = [
    { id: "eco", label: t("power.quiet") },
    { id: "gaming", label: t("power.balanced") },
    { id: "turbo", label: t("power.turbo") },
  ];

  const presetFanChoices: { id: PresetFanChoice; label: string }[] = [
    { id: "auto", label: t("fans.modeAuto") },
    { id: "curve", label: t("fans.modeCurve") },
    { id: "breeze", label: t("fans.modeBreeze") },
    { id: "turbo", label: t("fans.modeTurbo") },
    { id: "max", label: t("fans.modeMax") },
  ];

  const recordingOptions: {
    mode: RecordingMode;
    label: string;
    hint: string;
  }[] = [
    { mode: "video", label: t("rec.video"), hint: t("rec.videoHint") },
    { mode: "sound", label: t("rec.sound"), hint: t("rec.soundHint") },
    { mode: "mic", label: t("rec.mic"), hint: t("rec.micHint") },
    { mode: "sound_mic", label: t("rec.soundMic"), hint: t("rec.soundMicHint") },
    { mode: "gif", label: t("rec.gif"), hint: t("rec.gifHint") },
  ];

  const replayDurLabel = formatReplayDurationLabel(
    recorderStatus.replayActive
      ? recorderStatus.replayDurationSecs
      : replayDurationSecs,
  );
  const recordWrapRef = useRef<HTMLDivElement | null>(null);

  const [presetPopoverOpen, setPresetPopoverOpen] = useState(false);
  const presetWrapRef = useRef<HTMLDivElement | null>(null);
  const [presetFormOpen, setPresetFormOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftCpu, setDraftCpu] = useState<PresetCpuChoice>("gaming");
  const [draftFan, setDraftFan] = useState<PresetFanChoice>("breeze");
  const [draftAppName, setDraftAppName] = useState("");
  const [draftAppMatchKey, setDraftAppMatchKey] = useState("");
  const [pickerApps, setPickerApps] = useState<RunningAppItem[]>([]);

  // Tarjetas CPU y GPU desplegables con empuje dinámico real y auto-colapso ante desborde
  const [cpuExpanded, setCpuExpanded] = useState(false);
  const [gpuExpanded, setGpuExpanded] = useState(false);
  const lastExpandedCardRef = useRef<"cpu" | "gpu" | null>(null);

  // Cierra menús flotantes cuando el padre lo solicita (p. ej. antes de entrar en Modo Píldora)
  useEffect(() => {
    if (closeMenusSeq > 0) {
      setRecordMenuOpen(false);
      setPresetPopoverOpen(false);
      setPresetFormOpen(false);
    }
  }, [closeMenusSeq]);

  const hw = metrics.hardware;
  const canControlFans =
    hw.fanControlWritable ??
    ((profile?.capabilities.fanControl ?? hw.nitroSenseAvailable) &&
      hw.helperInstalled);
  const hasBattery =
    metrics.hasBattery ??
    hw.hasBattery ??
    (metrics.batteryPercent > 0 || metrics.batteryStatus !== null);
  const canBatteryLimit =
    hasBattery &&
    (hw.batteryLimitSupported ??
      metrics.batteryLimitSupported ??
      profile?.capabilities.batteryLimitSupported ??
      profile?.capabilities.batteryLimiter ??
      hw.nitroSenseAvailable);

  const [fanManualSelected, setFanManualSelected] = useState(
    hw.fanMode === "manual" ||
      hw.fanMode === "breeze" ||
      hw.fanMode === "turbo",
  );
  const [fanSliderPct, setFanSliderPct] = useState<number>(
    hw.fanSpeedPct[0] > 0 ? hw.fanSpeedPct[0] : 55,
  );
  const [fanBusy, setFanBusy] = useState(false);
  const [pendingFanMode, setPendingFanMode] = useState<FanModeId | null>(null);
  const [cpuTurboBusy, setCpuTurboBusy] = useState(false);

  useEffect(() => {
    if (!fanBusy) {
      if (hw.fanSpeedPct[0] > 0) {
        setFanSliderPct(hw.fanSpeedPct[0]);
      }
      setFanManualSelected(
        !hw.maxFan &&
          (hw.fanMode === "manual" ||
            hw.fanMode === "breeze" ||
            hw.fanMode === "turbo"),
      );
    }
  }, [fanBusy, hw.fanMode, hw.fanSpeedPct, hw.maxFan]);

  const activeFanMode: FanModeId = pendingFanMode
    ? pendingFanMode
    : fanManualSelected
      ? "manual"
      : hw.maxFan || hw.fanMode === "max"
        ? "max"
        : hw.fanMode === "breeze" || hw.fanMode === "turbo"
          ? "manual"
          : hw.fanMode;
  const showFanSlider = canControlFans && activeFanMode === "manual";
  const isDockPowerMuted =
    canControlFans &&
    (activeFanMode === "curve" ||
      activeFanMode === "manual" ||
      activeFanMode === "max");
  const mutedFanModeLabel =
    activeFanMode === "curve"
      ? t("fans.modeCurve")
      : activeFanMode === "max"
        ? t("fans.max")
        : t("fans.modeManual");
  const dockPowerMutedTooltip = isDockPowerMuted
    ? t("dock.powerMutedTip", { mode: mutedFanModeLabel })
    : undefined;
  const dockPowerModes = isDockPowerMuted
    ? powerModes.map((item) => ({ ...item, title: dockPowerMutedTooltip }))
    : powerModes;

  const minFanPct = hw.minFanPct ?? 20;

  const handleFanModeClick = async (mode: "auto" | "curve" | "manual") => {
    if (!canControlFans || fanBusy) return;
    if (mode === "manual") {
      const targetPct = Math.max(minFanPct, fanSliderPct > 0 ? fanSliderPct : 55);
      setPendingFanMode("manual");
      setFanManualSelected(true);
      setFanSliderPct(targetPct);
      setFanBusy(true);
      try {
        await onSetFanArbiterMode(
          "manual",
          targetPct,
          t("power.fansAt", { pct: targetPct }),
        );
      } finally {
        setPendingFanMode(null);
        setFanBusy(false);
      }
      return;
    }

    setPendingFanMode(mode);
    setFanManualSelected(false);
    const label =
      mode === "auto" ? t("power.fansAuto") : t("power.curveActive");
    setFanBusy(true);
    try {
      await onSetFanArbiterMode(mode, undefined, label);
    } finally {
      setPendingFanMode(null);
      setFanBusy(false);
    }
  };

  const handleMaxFanToggleClick = async () => {
    if (!canControlFans || fanBusy) return;
    const enabling = activeFanMode !== "max";
    setPendingFanMode(enabling ? "max" : "auto");
    setFanManualSelected(false);
    setFanBusy(true);
    try {
      await onToggleMaxFan();
    } finally {
      setPendingFanMode(null);
      setFanBusy(false);
    }
  };

  const handleCpuTurboClick = async () => {
    if (cpuTurboBusy) return;
    setCpuTurboBusy(true);
    try {
      await onToggleCpuTurbo();
    } finally {
      setCpuTurboBusy(false);
    }
  };

  const handleFanSliderCommit = async (pct: number) => {
    if (!canControlFans || fanBusy) return;
    const clamped = Math.max(minFanPct, Math.min(100, Math.round(pct)));
    setPendingFanMode("manual");
    setFanBusy(true);
    try {
      await onSetFanArbiterMode(
        "manual",
        clamped,
        t("power.fansAt", { pct: clamped }),
      );
    } finally {
      setPendingFanMode(null);
      setFanBusy(false);
    }
  };

  const fetchPickerApps = useCallback(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    void invoke<RunningAppItem[]>("get_running_apps")
      .then((list) => setPickerApps(list.slice(0, 5)))
      .catch(() => {});
  }, []);

  const openNewPresetForm = () => {
    setEditingPresetId(null);
    setDraftName("");
    setDraftCpu("gaming");
    setDraftFan("breeze");
    setDraftAppName("");
    setDraftAppMatchKey("");
    setPresetFormOpen(true);
    fetchPickerApps();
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
    const linked = appRules.find((r) => r.presetId === preset.id && r.enabled);
    setDraftAppName(linked?.appName ?? "");
    setDraftAppMatchKey(linked?.matchKey ?? "");
    setPresetFormOpen(true);
    fetchPickerApps();
  };

  const handleSavePreset = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = draftName.trim();
    if (!trimmed) return;
    const { fanMode, fanSpeedPct } = fanChoiceToConfig(draftFan);
    const appBinding = draftAppName.trim()
      ? {
          appName: draftAppName.trim(),
          matchKey: (draftAppMatchKey.trim() || draftAppName.trim()),
        }
      : null;

    if (editingPresetId) {
      onUpdatePreset(editingPresetId, {
        name: trimmed,
        cpuMode: draftCpu,
        fanMode,
        fanSpeedPct,
      });
      onSetRuleForPreset(editingPresetId, appBinding);
    } else {
      const created = onCreatePreset({
        name: trimmed,
        cpuMode: draftCpu,
        fanMode,
        fanSpeedPct,
      });
      if (created && appBinding) {
        onSetRuleForPreset(created.id, appBinding);
      }
    }
    setPresetFormOpen(false);
    setEditingPresetId(null);
    setDraftName("");
    setDraftAppName("");
    setDraftAppMatchKey("");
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
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1440,
    height: typeof window !== "undefined" ? window.innerHeight : 900,
  }));
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [naturalSizes, setNaturalSizes] = useState<
    Partial<Record<PortadaWidgetId, { width: number; height: number }>>
  >({});

  const isCompact =
    viewportSize.height < COMPACT_VIEWPORT_HEIGHT ||
    viewportSize.width < COMPACT_VIEWPORT_WIDTH;
  const isNarrow = viewportSize.width < NARROW_VIEWPORT_WIDTH;
  const stageGapPx = isCompact
    ? WIDGET_COMPACT_STACK_GAP_PX
    : WIDGET_STACK_GAP_PX;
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
    if (typeof window !== "undefined") {
      const vw = Math.round(window.innerWidth);
      const vh = Math.round(window.innerHeight);
      setViewportSize((prev) =>
        prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh },
      );
    }

    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const nextW = Math.round(canvasEl.clientWidth);
    const nextH = Math.round(canvasEl.clientHeight);
    if (nextW <= 0 || nextH <= 0) return;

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
        const scaleAttr = Number(el.dataset.glassScale || "1");
        const safeScale =
          Number.isFinite(scaleAttr) && scaleAttr > 0 ? scaleAttr : 1;
        const rect = el.getBoundingClientRect();
        const measuredW = Math.max(
          Math.round(el.offsetWidth),
          Math.ceil(rect.width / safeScale),
        );
        const measuredH = Math.max(
          Math.round(el.offsetHeight),
          Math.ceil(rect.height / safeScale),
        );
        nextSizes[id] = {
          width: measuredW,
          height: measuredH,
        };
      }
    }
    setNaturalSizes((prev) => {
      let changed = false;
      for (const { id } of WIDGET_CATALOG) {
        const a = prev[id];
        const b = nextSizes[id];
        if (
          (a?.width ?? 0) !== (b?.width ?? 0) ||
          (a?.height ?? 0) !== (b?.height ?? 0)
        ) {
          changed = true;
          break;
        }
      }
      return changed ? nextSizes : prev;
    });
  }, []);

  const visibleWidgetsKey = useMemo(
    () =>
      WIDGET_CATALOG.map(
        ({ id }) => `${id}:${layout.widgets[id].visible ? 1 : 0}`,
      ).join(","),
    [layout.widgets],
  );

  // Re-observa cambios estructurales de tarjetas y ejecuta un único pase limpio al terminar resize
  useLayoutEffect(() => {
    measureAll();
    let rafPending = 0;
    const scheduleMeasure = () => {
      if (isGlassSyncPaused()) return;
      if (rafPending) return;
      rafPending = window.requestAnimationFrame(() => {
        rafPending = 0;
        if (isGlassSyncPaused()) return;
        measureAll();
        syncAllGlassSurfaces();
      });
    };

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleMeasure)
        : null;
    if (ro) {
      if (canvasRef.current) ro.observe(canvasRef.current);
      for (const { id } of WIDGET_CATALOG) {
        const el = contentRefs.current[id];
        if (el) ro.observe(el);
      }
    }

    return () => {
      if (rafPending) window.cancelAnimationFrame(rafPending);
      ro?.disconnect();
    };
  }, [
    measureAll,
    resizeSettleSeq,
    visibleWidgetsKey,
    layout.customized,
    editLayoutMode,
    showFanSlider,
    cpuExpanded,
    gpuExpanded,
    isCompact,
    isNarrow,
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
        snapshotPositions(captured, false);
      }
    }
  }, [editLayoutMode, layout.customized, layout.widgets, snapshotPositions]);

  const getScaledSize = useCallback(
    (id: PortadaWidgetId): { width: number; height: number } => {
      const base =
        naturalSizes[id] ?? getWidgetFallbackDimensions(id, isCompact);
      const scale = layout.widgets[id]?.scale ?? 1;
      return {
        width: Math.round(base.width * scale),
        height: Math.round(base.height * scale),
      };
    },
    [isCompact, layout.widgets, naturalSizes],
  );

  // En modo ventana/compacto (fuera de edición) siempre usamos columnas izquierda/derecha con scroll independiente
  const useFreeCanvas = editLayoutMode || (layout.customized && !isCompact);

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
      // En modo ventana, ancla estrictamente cada tarjeta a su columna lateral para que Música jamás invada el centro
      let desiredLeft = Math.round(placement.xPct * maxX);
      if (isCompact) {
        const isLeftNative =
          id === "clock" || id === "apps" || id === "music" || id === "audio";
        if (placement.xPct <= 0.35 || (isLeftNative && placement.xPct < 0.65)) {
          desiredLeft = 0;
        } else if (placement.xPct >= 0.65) {
          desiredLeft = maxX;
        }
      }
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
      gap: stageGapPx,
      topSafeMargin: WIDGET_SAFE_TOP_MARGIN_PX,
      bottomSafeMargin: WIDGET_SAFE_BOTTOM_MARGIN_PX,
    });
  }, [
    canvasSize.height,
    canvasSize.width,
    draggingState?.id,
    getScaledSize,
    isCompact,
    layout.order,
    layout.widgets,
    stageGapPx,
    useFreeCanvas,
  ]);

  const stageContentHeight = useMemo(() => {
    if (!useFreeCanvas) return canvasSize.height;
    const rectsForStage: Partial<
      Record<string, { top: number; height: number }>
    > = { ...reflowedCanvasRects };
    if (draggingState) {
      rectsForStage[draggingState.id] = {
        top: draggingState.liveTop,
        height: draggingState.scaledHeight,
      };
    }
    return computeSafeStageHeight(
      rectsForStage,
      canvasSize.height,
      WIDGET_SAFE_BOTTOM_MARGIN_PX,
    );
  }, [canvasSize.height, draggingState, reflowedCanvasRects, useFreeCanvas]);

  const isLeftWidget = (wid: PortadaWidgetId) =>
    wid === "clock" || wid === "apps" || wid === "music" || wid === "audio";

  const computeColumnStackedHeight = useCallback(
    (targetId: "cpu" | "gpu", extraHeightPx: number): number => {
      const targetScale = layout.widgets[targetId]?.scale ?? 1;
      const targetRect = reflowedCanvasRects[targetId];
      const peers: PortadaWidgetId[] = [];

      for (const wid of layout.order) {
        if (!layout.widgets[wid]?.visible) continue;
        if (useFreeCanvas && targetRect) {
          const r = reflowedCanvasRects[wid];
          if (!r) continue;
          const overlap =
            Math.min(targetRect.left + targetRect.width, r.left + r.width) -
            Math.max(targetRect.left, r.left);
          if (overlap > 14) {
            peers.push(wid);
          }
        } else if (!isLeftWidget(wid)) {
          peers.push(wid);
        }
      }

      if (peers.length === 0) return 0;
      let total =
        WIDGET_SAFE_TOP_MARGIN_PX +
        WIDGET_SAFE_BOTTOM_MARGIN_PX +
        Math.max(0, peers.length - 1) * stageGapPx;
      for (const wid of peers) {
        total += getScaledSize(wid).height;
      }
      return total + Math.round(extraHeightPx * targetScale);
    },
    [
      getScaledSize,
      layout.order,
      layout.widgets,
      reflowedCanvasRects,
      stageGapPx,
      useFreeCanvas,
    ],
  );

  const handleToggleCpuExpanded = useCallback(() => {
    if (editLayoutMode) return;
    if (cpuExpanded) {
      setCpuExpanded(false);
      return;
    }
    lastExpandedCardRef.current = "cpu";
    const projected = computeColumnStackedHeight("cpu", 96);
    if (gpuExpanded && canvasSize.height > 0 && projected > canvasSize.height) {
      setGpuExpanded(false);
    }
    setCpuExpanded(true);
  }, [canvasSize.height, computeColumnStackedHeight, cpuExpanded, editLayoutMode, gpuExpanded]);

  const handleToggleGpuExpanded = useCallback(() => {
    if (editLayoutMode) return;
    if (gpuExpanded) {
      setGpuExpanded(false);
      return;
    }
    lastExpandedCardRef.current = "gpu";
    const projected = computeColumnStackedHeight("gpu", 172);
    if (cpuExpanded && canvasSize.height > 0 && projected > canvasSize.height) {
      setCpuExpanded(false);
    }
    setGpuExpanded(true);
  }, [canvasSize.height, computeColumnStackedHeight, cpuExpanded, editLayoutMode, gpuExpanded]);

  // Red de seguridad: si al redimensionar o medir alturas reales ambas tarjetas expandidas
  // desbordan la columna, colapsa automáticamente la anterior para evitar recortes arriba/abajo.
  useLayoutEffect(() => {
    if (!cpuExpanded || !gpuExpanded || canvasSize.height <= 0) return;
    const totalColumnHeight = computeColumnStackedHeight("cpu", 0);
    if (totalColumnHeight > canvasSize.height) {
      if (lastExpandedCardRef.current === "cpu") {
        setGpuExpanded(false);
      } else {
        setCpuExpanded(false);
      }
    }
  }, [canvasSize.height, computeColumnStackedHeight, cpuExpanded, gpuExpanded, naturalSizes]);

    const handleToggleCatalogWidget = useCallback(
      (id: PortadaWidgetId) => {
        const currentlyVisible = layout.widgets[id].visible;
        if (
          !currentlyVisible &&
          useFreeCanvas &&
          canvasSize.width > 0 &&
          canvasSize.height > 0
        ) {
          if (isLeftWidget(id)) {
            let maxLeftBottom = 8;
            for (const otherId of layout.order) {
              if (otherId === id || !layout.widgets[otherId].visible) continue;
              const rect = reflowedCanvasRects[otherId];
              if (rect && rect.left < canvasSize.width * 0.45) {
                maxLeftBottom = Math.max(
                  maxLeftBottom,
                  rect.top + rect.height + WIDGET_STACK_GAP_PX,
                );
              }
            }
            const size = getScaledSize(id);
            const safeTop = Math.min(
              Math.max(0, canvasSize.height - size.height),
              maxLeftBottom,
            );
            toggleWidget(id, {
              xPct: 0,
              yPct: safeTop / Math.max(1, canvasSize.height),
            });
            return;
          }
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
    const originTop = Math.round(wRect.top - cRect.top + canvasEl.scrollTop);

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
    const cHeight = Math.max(canvasEl.clientHeight, stageContentHeight);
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

    // Alinea al instante el fondo desenfocado del widget arrastrado sin esperar al fin del arrastre
    const draggedContainer = contentRefs.current[id];
    if (draggedContainer) {
      const cRect = canvasEl.getBoundingClientRect();
      const glassEl = draggedContainer.querySelector<HTMLElement>(".km-glass");
      if (glassEl) {
        const scale = layout.widgets[id]?.scale ?? 1;
        glassEl.style.setProperty(
          "--km-card-x",
          `${Math.round(cRect.left + snap.left)}px`,
        );
        glassEl.style.setProperty(
          "--km-card-y",
          `${Math.round(cRect.top - canvasEl.scrollTop + snap.top)}px`,
        );
        glassEl.style.setProperty(
          "--km-card-scale",
          String(Number(scale.toFixed(3))),
        );
      }
    }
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
              Math.round(
                layout.widgets[wid].xPct * Math.max(0, cWidth - sz.width),
              ),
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
        gap: stageGapPx,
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

      const hiddenIds = layout.order.filter(
        (wid) => !layout.widgets[wid].visible,
      );
      commitCanvasDrop(nextNormalized, [...settled.nextOrder, ...hiddenIds]);
    }

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setActiveGuides([]);
    prevGuideKeysRef.current = new Set();
    setDraggingState(null);
    window.requestAnimationFrame(() => syncAllGlassSurfaces());
  };

  // Sincroniza coordenadas de proyección Liquid Glass SOLO en cambios de estructura/layout/popovers (nunca en ticks)
  const layoutGeometryKey = useMemo(
    () =>
      WIDGET_CATALOG.map(({ id }) => {
        const w = layout.widgets[id];
        return `${id}:${w.visible ? 1 : 0}:${w.xPct.toFixed(3)}:${w.yPct.toFixed(3)}:${w.scale}`;
      }).join("|"),
    [layout.widgets],
  );

  const leftColRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLElement | null>(null);

  const syncScrollFadeFor = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const overflowing = el.scrollHeight > el.clientHeight + 4;
    const fadeTop = overflowing && el.scrollTop > 1;
    const fadeBottom =
      overflowing && el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    const nextTop = fadeTop ? "true" : "false";
    const nextBottom = fadeBottom ? "true" : "false";
    if (el.dataset.fadeTop !== nextTop) el.dataset.fadeTop = nextTop;
    if (el.dataset.fadeBottom !== nextBottom) el.dataset.fadeBottom = nextBottom;
  }, []);

  const syncScrollFades = useCallback(() => {
    syncScrollFadeFor(canvasRef.current);
    syncScrollFadeFor(leftColRef.current);
    syncScrollFadeFor(rightColRef.current);
  }, [syncScrollFadeFor]);

  const handleScrollSyncGlass = useCallback(
    (e: ReactUIEvent<HTMLElement>) => {
      const container = e.currentTarget;
      syncScrollFadeFor(container);
      syncGlassWithin(container);
    },
    [syncScrollFadeFor],
  );

  // Micro-fix scroll suave en columnas con sincronización síncrona de cristal (0% CPU en reposo)
  useEffect(() => {
    if (windowHidden) return;
    const containers = [
      leftColRef.current,
      rightColRef.current,
      canvasRef.current,
    ].filter((el): el is HTMLElement => el !== null);
    if (containers.length === 0) return;

    const animMap = new WeakMap<
      HTMLElement,
      { target: number; rafId: number }
    >();

    const cancelAnim = (el: HTMLElement) => {
      const st = animMap.get(el);
      if (st && st.rafId !== 0) {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }
      animMap.delete(el);
    };

    const normalizeWheelDelta = (e: WheelEvent, el: HTMLElement): number => {
      if (e.deltaMode === 1) return e.deltaY * 32;
      if (e.deltaMode === 2) return e.deltaY * el.clientHeight * 0.85;
      return e.deltaY;
    };

    const cleanups: (() => void)[] = [];

    for (const el of containers) {
      const onWheel = (e: WheelEvent) => {
        if (e.ctrlKey || Math.abs(e.deltaY) < 0.5) return;

        // Respeta listas internas desplazables (ej. Apps abiertas) para que nunca peleen con la columna
        const targetEl = e.target as HTMLElement | null;
        const innerScroll = targetEl?.closest<HTMLElement>(
          ".km-apps-scroll, .matte-scroll",
        );
        if (innerScroll && innerScroll !== el && el.contains(innerScroll)) {
          const innerMax = innerScroll.scrollHeight - innerScroll.clientHeight;
          if (innerMax > 2) {
            const goingDown = e.deltaY > 0;
            const canInnerScroll = goingDown
              ? innerScroll.scrollTop < innerMax - 1
              : innerScroll.scrollTop > 1;
            if (canInnerScroll) return;
          }
        }

        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll <= 1) return;

        const deltaPx = normalizeWheelDelta(e, el);
        const goingDown = deltaPx > 0;
        const atEdge = goingDown
          ? el.scrollTop >= maxScroll - 0.5
          : el.scrollTop <= 0.5;
        if (atEdge) return;

        e.preventDefault();

        const reducedMotion =
          document.documentElement.classList.contains("reduce-motion");
        if (reducedMotion) {
          el.scrollTop = Math.max(0, Math.min(maxScroll, el.scrollTop + deltaPx));
          syncScrollFadeFor(el);
          syncGlassWithin(el);
          return;
        }

        let st = animMap.get(el);
        if (!st) {
          st = { target: el.scrollTop, rafId: 0 };
          animMap.set(el, st);
        }
        st.target = Math.max(0, Math.min(maxScroll, st.target + deltaPx));

        if (st.rafId === 0) {
          const step = () => {
            const state = animMap.get(el);
            if (!state) return;
            const current = el.scrollTop;
            const diff = state.target - current;
            if (Math.abs(diff) < 0.6) {
              el.scrollTop = state.target;
              syncScrollFadeFor(el);
              syncGlassWithin(el);
              state.rafId = 0;
              animMap.delete(el);
              return;
            }
            const next = current + diff * 0.28;
            el.scrollTop = next;
            syncScrollFadeFor(el);
            syncGlassWithin(el);
            state.rafId = window.requestAnimationFrame(step);
          };
          st.rafId = window.requestAnimationFrame(step);
        }
      };

      const onPointerDown = () => cancelAnim(el);

      el.addEventListener("wheel", onWheel, { passive: false });
      el.addEventListener("pointerdown", onPointerDown, { passive: true });
      cleanups.push(() => {
        cancelAnim(el);
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("pointerdown", onPointerDown);
      });
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [
    layoutGeometryKey,
    syncScrollFadeFor,
    useFreeCanvas,
    windowHidden,
  ]);

  useLayoutEffect(() => {
    if (isGlassSyncPaused()) return;
    syncScrollFades();
    syncAllGlassSurfacesNow();
  }, [
    syncScrollFades,
    resizeSettleSeq,
    canvasSize.width,
    canvasSize.height,
    naturalSizes,
    layoutGeometryKey,
    layout.customized,
    editLayoutMode,
    cleanCanvasMode,
    isCompact,
    cpuExpanded,
    gpuExpanded,
    showFanSlider,
    presetPopoverOpen,
    recordMenuOpen,
    Boolean(hardwareNotice),
    Boolean(recorderFinished),
    Boolean(recorderMissingMsg),
  ]);

  const isRecordingOrPaused =
    recorderStatus.phase === "recording" || recorderStatus.phase === "paused";
  const isBusyRecording =
    recorderStatus.phase === "selecting" ||
    recorderStatus.phase === "converting";
  const showDockReplayButton =
    replayEnabled &&
    recorderStatus.replayActive &&
    !isRecordingOrPaused &&
    !isBusyRecording;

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

  const handleEnterMiniPillClean = () => {
    setRecordMenuOpen(false);
    setPresetPopoverOpen(false);
    setPresetFormOpen(false);
    onEnterMiniPill();
  };

  // Métricas normalizadas
  const cpuUsage = Math.max(0, Math.min(100, Math.round(metrics.cpuUsage)));
  const cpuTemp = Math.round(metrics.cpuTempC);
  const cpuTempLevel = getHumanTempLevel(cpuTemp);
  const cpuIsHot = cpuTempLevel === "hot";
  const cpuIsWarm = cpuTempLevel === "warm";
  const cpuFreqText =
    metrics.cpuFreqGhz > 0 ? `${metrics.cpuFreqGhz.toFixed(2)} GHz` : "—";
  const cpuPowerText =
    typeof metrics.cpuDetail.packagePowerW === "number" &&
    Number.isFinite(metrics.cpuDetail.packagePowerW) &&
    metrics.cpuDetail.packagePowerW > 0
      ? `${Math.round(metrics.cpuDetail.packagePowerW)} W`
      : metrics.cpuDetail.physicalCores > 0
        ? t("cpu.cores", { count: metrics.cpuDetail.physicalCores })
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
  const gpuTempLevel = getHumanTempLevel(gpuTemp);
  const gpuIsHot = hasDedicatedGpu && !dgpuSuspended && gpuTempLevel === "hot";
  const gpuIsWarm =
    hasDedicatedGpu && !dgpuSuspended && gpuTempLevel === "warm";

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
    return integratedGpu.powerState === "suspended"
      ? t("gpu.sleep")
      : t("gpu.active");
  })();

  const fanCpuRpm = Math.round(metrics.fansRpm[0] ?? 0);
  const fanGpuRpm = Math.round(metrics.fansRpm[1] ?? 0);
  const hasFanSensors =
    (profile?.capabilities.fanSensors ?? false) ||
    fanCpuRpm > 0 ||
    fanGpuRpm > 0 ||
    hw.nitroSenseAvailable;

  const ramTotalGb = metrics.ramTotalGb > 0 ? metrics.ramTotalGb : 0;
  const ramUsedGb = metrics.ramUsedGb > 0 ? metrics.ramUsedGb : 0;
  const ramPct =
    ramTotalGb > 0
      ? Math.max(0, Math.min(100, Math.round((ramUsedGb / ramTotalGb) * 100)))
      : 0;
  const ramAvailableGb =
    typeof metrics.ramAvailableGb === "number" &&
    Number.isFinite(metrics.ramAvailableGb) &&
    metrics.ramAvailableGb > 0
      ? metrics.ramAvailableGb
      : Math.max(0, ramTotalGb - ramUsedGb);
  const ramPairLabel =
    ramTotalGb > 0
      ? `${ramUsedGb.toFixed(1)} / ${Math.round(ramTotalGb)} GB`
      : "—";
  const ramAvailableLabel =
    ramTotalGb > 0 ? t("system.ramFree", { gb: ramAvailableGb.toFixed(1) }) : "";
  const ramTone: "accent" | "warm" | "hot" =
    ramPct >= 90 ? "hot" : ramPct >= 75 ? "warm" : "accent";
  const ssdPct = Math.max(0, Math.min(100, Math.round(metrics.ssdUsagePercent)));
  const batterySubLabel = (() => {
    if (!hasBattery) return t("system.acPower");
    const st = (metrics.batteryStatus ?? "").trim().toLowerCase();
    const pct = Math.round(metrics.batteryPercent);
    if (st === "discharging") return t("system.onBattery");
    if (hw.batteryLimiter && pct >= 79) return t("system.pluggedIn");
    if (st === "charging") return t("system.charging");
    return t("system.pluggedIn");
  })();

  const turboEnabled = hw.cpuTurboEnabled ?? hw.cpuLimitMode !== "eco";

  const dockPreset: UserPreset | null =
    presets.find((p) => p.id === activePresetId) ?? presets[0] ?? null;
  const dockPresetActive = Boolean(
    dockPreset && activePresetId === dockPreset.id,
  );

  // Renderizado unificado de los 5 widgets modulares
  const renderWidgetContent = (id: PortadaWidgetId): ReactNode => {
    switch (id) {
      case "cpu":
        return (
          <div className="km-glass km-card-primary flex flex-col rounded-[20px] px-5 py-4">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleToggleCpuExpanded}
              aria-expanded={cpuExpanded}
              title={cpuExpanded ? t("cpu.hideControls") : t("cpu.showControls")}
              className="km-card-toggle flex w-full cursor-pointer flex-col gap-2.5 rounded-[12px] bg-transparent p-0 text-left"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <span className="text-[15px] font-semibold text-[var(--km-text-heading)]">
                    CPU
                  </span>
                  <span className="font-mono-num text-[16px] font-semibold text-[var(--km-text-primary)]">
                    {cpuUsage}%
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-baseline gap-1.5">
                    {cpuIsHot ? (
                      <span
                        style={{ color: "var(--km-thermal-hot)" }}
                        className="text-[12.5px] font-semibold"
                      >
                        {t("temp.hot")}
                      </span>
                    ) : null}
                    <span
                      style={
                        cpuIsHot
                          ? { color: "var(--km-thermal-hot)" }
                          : cpuIsWarm
                            ? { color: "var(--km-thermal-warm)" }
                            : undefined
                      }
                      className="font-mono-num text-[19px] leading-none font-bold tracking-[-0.02em] text-[var(--km-text-heading)]"
                    >
                      {cpuTemp > 0 ? `${cpuTemp}°C` : "—"}
                    </span>
                  </div>
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className={`shrink-0 text-[var(--km-text-muted)] transition-transform duration-220 ${
                      cpuExpanded ? "rotate-180" : ""
                    }`}
                  >
                    <path
                      d="M4 6L8 10L12 6"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
              <ThinBar
                value={cpuUsage}
                tone={cpuIsHot ? "hot" : cpuIsWarm ? "warm" : "accent"}
              />
            </button>

            {cpuExpanded ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="km-reveal-in mt-3 flex flex-col gap-2.5 border-t border-[var(--km-divider)] pt-3"
              >
                <div className="font-mono-num flex items-center justify-between gap-2 px-0.5 text-[13px] text-[var(--km-text-secondary)]">
                  <span>
                    {cpuFreqText}
                    {cpuPowerText ? ` · ${cpuPowerText}` : ""}
                  </span>
                  {typeof metrics.cpuPeakTempC === "number" &&
                  Number.isFinite(metrics.cpuPeakTempC) &&
                  metrics.cpuPeakTempC > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[var(--km-text-muted)]">
                      <span>
                        {t("cpu.maxTemp", { temp: Math.round(metrics.cpuPeakTempC) })}
                      </span>
                      <button
                        type="button"
                        onClick={() => void onResetTempPeaks()}
                        title={t("cpu.resetPeak")}
                        aria-label={t("cpu.resetPeak")}
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                      >
                        <svg
                          width="11"
                          height="11"
                          viewBox="0 0 24 24"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M3 12a9 9 0 1 0 2.64-6.36L3 8.25M3 3.75V8.25H7.5"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </span>
                  ) : (
                    <span className="text-[var(--km-text-muted)]">
                      {t("cpu.limit", { pct: hw.cpuMaxPerfPct })}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={turboEnabled}
                  disabled={cpuTurboBusy}
                  onClick={() => void handleCpuTurboClick()}
                  className="km-subcard matte-press-sm flex h-9 cursor-pointer items-center justify-between rounded-[12px] px-3.5 text-[13.5px] font-medium text-[var(--km-text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                >
                  <span>{t("cpu.turboBoost")}</span>
                  <span
                    className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-[2px] transition-colors ${
                      turboEnabled
                        ? "bg-[var(--km-accent)]"
                        : "bg-[var(--km-track)]"
                    }`}
                  >
                    <span
                      className={`h-[14px] w-[14px] rounded-full shadow-xs transition-transform duration-180 ${
                        turboEnabled
                          ? "translate-x-[14px] bg-[var(--km-accent-fg)]"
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
        const collapsedTempLevel =
          collapsedTemp !== null ? getHumanTempLevel(collapsedTemp) : null;
        const collapsedIsHot = collapsedTempLevel === "hot";
        const collapsedIsWarm = collapsedTempLevel === "warm";

        return (
          <div className="km-glass km-card-primary flex flex-col rounded-[20px] px-5 py-4">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleToggleGpuExpanded}
              aria-expanded={gpuExpanded}
              title={gpuExpanded ? t("gpu.hideDetails") : t("gpu.showDetails")}
              className="km-card-toggle flex w-full cursor-pointer flex-col gap-2.5 rounded-[12px] bg-transparent p-0 text-left"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <div className="flex items-baseline gap-2.5">
                  <span className="text-[15px] font-semibold text-[var(--km-text-heading)]">
                    GPU
                  </span>
                  {(hasDedicatedGpu && !dgpuSuspended) ||
                  (hasSingleIgpu &&
                    typeof integratedGpu?.usagePct === "number") ? (
                    <span className="font-mono-num text-[16px] font-semibold text-[var(--km-text-primary)]">
                      {gpuUsage}%
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {hasDedicatedGpu ? (
                    dgpuSuspended ? (
                      <div className="flex items-baseline gap-2">
                        <span className="text-[13.5px] font-medium text-[var(--km-text-secondary)]">
                          {t("gpu.sleep")}
                        </span>
                        <span className="font-mono-num text-[14px] font-semibold text-[var(--km-text-muted)]">
                          0 W
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-baseline gap-1.5">
                        {gpuIsHot ? (
                          <span
                            style={{ color: "var(--km-thermal-hot)" }}
                            className="text-[12.5px] font-semibold"
                          >
                            {t("temp.hot")}
                          </span>
                        ) : null}
                        <span
                          style={
                            gpuIsHot
                              ? { color: "var(--km-thermal-hot)" }
                              : gpuIsWarm
                                ? { color: "var(--km-thermal-warm)" }
                                : undefined
                          }
                          className="font-mono-num text-[19px] leading-none font-bold tracking-[-0.02em] text-[var(--km-text-heading)]"
                        >
                          {gpuTemp > 0 ? `${gpuTemp}°C` : "—"}
                        </span>
                      </div>
                    )
                  ) : collapsedTemp !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      {collapsedIsHot ? (
                        <span
                          style={{ color: "var(--km-thermal-hot)" }}
                          className="text-[12.5px] font-semibold"
                        >
                          {t("temp.hot")}
                        </span>
                      ) : null}
                      <span
                        style={
                          collapsedIsHot
                            ? { color: "var(--km-thermal-hot)" }
                            : collapsedIsWarm
                              ? { color: "var(--km-thermal-warm)" }
                              : undefined
                        }
                        className="font-mono-num text-[19px] leading-none font-bold tracking-[-0.02em] text-[var(--km-text-heading)]"
                      >
                        {collapsedTemp}°C
                      </span>
                    </div>
                  ) : (
                    <span className="font-mono-num text-[13.5px] font-medium text-[var(--km-text-secondary)]">
                      {igpuLiveMeta || t("gpu.active")}
                    </span>
                  )}

                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className={`shrink-0 text-[var(--km-text-muted)] transition-transform duration-220 ${
                      gpuExpanded ? "rotate-180" : ""
                    }`}
                  >
                    <path
                      d="M4 6L8 10L12 6"
                      stroke="currentColor"
                      strokeWidth="1.65"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
              <ThinBar
                value={gpuUsage}
                tone={gpuIsHot ? "hot" : gpuIsWarm ? "warm" : "accent"}
              />
            </button>

            {gpuExpanded ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="km-reveal-in mt-3 flex flex-col gap-2.5 border-t border-[var(--km-divider)] pt-3"
              >
                {dedicatedGpu ? (
                  <div className="km-subcard flex flex-col gap-1.5 rounded-[14px] px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[14px] font-semibold text-[var(--km-text-heading)]">
                        {shortenGpuName(dedicatedGpu.name)}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${
                          dgpuSuspended
                            ? "km-chip text-[var(--km-text-muted)]"
                            : "km-active-pill"
                        }`}
                      >
                        {dgpuSuspended ? t("gpu.sleep") : t("gpu.active")}
                      </span>
                    </div>

                    {dgpuSuspended ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] text-[var(--km-text-muted)]">
                          {t("gpu.sleepZeroW")}
                        </span>
                        {typeof metrics.gpuPeakTempC === "number" &&
                        Number.isFinite(metrics.gpuPeakTempC) &&
                        metrics.gpuPeakTempC > 0 ? (
                          <span className="font-mono-num inline-flex items-center gap-1 text-[12.5px] text-[var(--km-text-muted)]">
                            <span>
                              {t("cpu.maxTemp", {
                                temp: Math.round(metrics.gpuPeakTempC),
                              })}
                            </span>
                            <button
                              type="button"
                              onClick={() => void onResetTempPeaks()}
                              title={t("cpu.resetPeak")}
                              aria-label={t("cpu.resetPeak")}
                              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                            >
                              <svg
                                width="11"
                                height="11"
                                viewBox="0 0 24 24"
                                fill="none"
                                aria-hidden="true"
                              >
                                <path
                                  d="M3 12a9 9 0 1 0 2.64-6.36L3 8.25M3 3.75V8.25H7.5"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </button>
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <div className="font-mono-num flex items-center justify-between gap-2 text-[13px] text-[var(--km-text-secondary)]">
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
                        {typeof metrics.gpuPeakTempC === "number" &&
                        Number.isFinite(metrics.gpuPeakTempC) &&
                        metrics.gpuPeakTempC > 0 ? (
                          <div className="font-mono-num flex items-center justify-end gap-1 text-[12px] text-[var(--km-text-muted)]">
                            <span>
                              {t("cpu.maxTemp", {
                                temp: Math.round(metrics.gpuPeakTempC),
                              })}
                            </span>
                            <button
                              type="button"
                              onClick={() => void onResetTempPeaks()}
                              title={t("cpu.resetPeak")}
                              aria-label={t("cpu.resetPeak")}
                              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
                            >
                              <svg
                                width="11"
                                height="11"
                                viewBox="0 0 24 24"
                                fill="none"
                                aria-hidden="true"
                              >
                                <path
                                  d="M3 12a9 9 0 1 0 2.64-6.36L3 8.25M3 3.75V8.25H7.5"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}

                {integratedGpu ? (
                  <div className="km-subcard flex flex-col gap-1.5 rounded-[14px] px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[14px] font-semibold text-[var(--km-text-heading)]">
                        {shortenGpuName(integratedGpu.name)}
                      </span>
                      <span className="km-chip shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium text-[var(--km-text-primary)]">
                        {integratedGpu.powerState === "suspended"
                          ? t("gpu.sleep")
                          : t("gpu.integrated")}
                      </span>
                    </div>

                    {igpuTemp !== null || igpuFreqText ? (
                      <div className="font-mono-num flex items-center justify-between gap-2 text-[13px] text-[var(--km-text-secondary)]">
                        <span>{igpuTemp !== null ? `${igpuTemp}°C` : ""}</span>
                        <span className="text-[var(--km-text-primary)]">
                          {igpuFreqText ?? ""}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {!dedicatedGpu && !integratedGpu ? (
                  <span className="text-[13px] text-[var(--km-text-muted)]">
                    {t("gpu.systemGraphics")}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      }

      case "fans":
        return (
          <div className="km-glass km-card-primary flex flex-col gap-3 rounded-[20px] px-5 py-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[15px] font-semibold text-[var(--km-text-heading)]">
                  {t("widget.fans")}
                </span>
                {activeFanMode === "curve" && hw.fanSpeedPct[0] > 0 ? (
                  <span className="km-chip font-mono-num shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-[var(--km-accent-text)]">
                    {t("fans.curveChip", { pct: hw.fanSpeedPct[0] })}
                  </span>
                ) : null}
              </div>

              {canControlFans ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeFanMode === "max"}
                  disabled={fanBusy}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => void handleMaxFanToggleClick()}
                  title={
                    activeFanMode === "max"
                      ? t("fans.disableMaxTip")
                      : t("fans.enableMaxTip")
                  }
                  className={`matte-press-sm font-mono-num shrink-0 cursor-pointer rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    activeFanMode === "max"
                      ? "km-active-pill"
                      : "km-chip border-[var(--km-border-soft)] text-[var(--km-text-secondary)] hover:border-[var(--km-border-hover)] hover:text-[var(--km-text-heading)]"
                  }`}
                >
                  {activeFanMode === "max" ? t("fans.maxFull") : t("fans.max")}
                </button>
              ) : null}
            </div>

            <div className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <FanBladeIcon rpm={fanCpuRpm} size={17} />
                    <span className="truncate text-[14px] font-medium text-[var(--km-text-secondary)]">
                      CPU
                    </span>
                  </div>
                  <span
                    className={`font-mono-num shrink-0 leading-none font-bold tracking-[-0.015em] whitespace-nowrap text-[var(--km-text-heading)] ${
                      isCompact ? "text-[15.5px]" : "text-[16.5px]"
                    }`}
                  >
                    {hasFanSensors ? `${fanCpuRpm} RPM` : "—"}
                  </span>
                </div>
                <ThinBar
                  value={hasFanSensors ? Math.min(100, (fanCpuRpm / 6500) * 100) : 0}
                  heightClass="h-[4px]"
                  tone={fanCpuRpm >= 5400 ? "hot" : fanCpuRpm >= 4200 ? "warm" : "accent"}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <FanBladeIcon rpm={fanGpuRpm} size={17} />
                    <span className="truncate text-[14px] font-medium text-[var(--km-text-secondary)]">
                      GPU
                    </span>
                  </div>
                  <span
                    className={`font-mono-num shrink-0 leading-none font-bold tracking-[-0.015em] whitespace-nowrap text-[var(--km-text-heading)] ${
                      isCompact ? "text-[15.5px]" : "text-[16.5px]"
                    }`}
                  >
                    {hasFanSensors ? `${fanGpuRpm} RPM` : "—"}
                  </span>
                </div>
                <ThinBar
                  value={hasFanSensors ? Math.min(100, (fanGpuRpm / 6500) * 100) : 0}
                  heightClass="h-[4px]"
                  tone={fanGpuRpm >= 5400 ? "hot" : fanGpuRpm >= 4200 ? "warm" : "accent"}
                />
              </div>
            </div>

            {canControlFans ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                className="flex flex-col pt-0.5"
              >
                <SegmentedControl
                  size="xs"
                  ariaLabel={t("fans.modeAria")}
                  disabled={fanBusy}
                  options={fanCardModes}
                  value={
                    activeFanMode === "auto" ||
                    activeFanMode === "curve" ||
                    activeFanMode === "manual"
                      ? activeFanMode
                      : null
                  }
                  onChange={(mode) => void handleFanModeClick(mode)}
                />

                {showFanSlider ? (
                  <div className="km-reveal-in mt-2.5 flex items-center gap-3 px-0.5 pt-0.5">
                    <KlementineSlider
                      min={minFanPct}
                      max={100}
                      step={5}
                      disabled={fanBusy}
                      value={Math.max(minFanPct, fanSliderPct)}
                      ariaLabel={t("fans.manualSpeedAria")}
                      onChange={(val) => {
                        setFanManualSelected(true);
                        setFanSliderPct(val);
                      }}
                      onCommit={(val) => void handleFanSliderCommit(val)}
                    />
                    <span className="font-mono-num w-10 shrink-0 text-right text-[13px] font-semibold whitespace-nowrap text-[var(--km-text-heading)]">
                      {Math.max(20, fanSliderPct)}%
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );

      case "system":
        return (
          <div className="km-glass km-card-primary flex flex-col gap-3 rounded-[20px] px-5 py-4">
            <span className="text-[15px] font-semibold text-[var(--km-text-heading)]">
              {t("widget.system")}
            </span>

            {/* Sección principal destacada de Memoria RAM */}
            <div className="km-subcard flex flex-col gap-2 rounded-[14px] px-3.5 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-medium text-[var(--km-text-muted)]">
                    {t("system.ram")}
                  </span>
                  <span className="font-mono-num text-[16px] leading-tight font-semibold whitespace-nowrap text-[var(--km-text-heading)]">
                    {ramPairLabel}
                  </span>
                </div>
                <span
                  style={
                    ramTone === "hot"
                      ? { color: "var(--km-thermal-hot)" }
                      : ramTone === "warm"
                        ? { color: "var(--km-thermal-warm)" }
                        : undefined
                  }
                  className="font-mono-num text-[14.5px] font-semibold text-[var(--km-text-primary)]"
                >
                  {ramPct}%
                </span>
              </div>

              <ThinBar value={ramPct} tone={ramTone} heightClass="h-[6px]" />

              {ramAvailableLabel ? (
                <div className="font-mono-num flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--km-text-muted)]">
                  <span>{ramAvailableLabel}</span>
                </div>
              ) : null}
            </div>

            {/* Disco y Batería equilibrados debajo */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="km-subcard flex flex-col gap-1.5 rounded-[14px] px-3.5 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[12.5px] text-[var(--km-text-muted)]">
                    {t("system.disk")}
                  </span>
                  <span className="font-mono-num text-[15px] leading-tight font-semibold text-[var(--km-text-heading)]">
                    {ssdPct}%
                  </span>
                </div>
                <ThinBar
                  value={ssdPct}
                  tone={ssdPct >= 90 ? "hot" : ssdPct >= 80 ? "warm" : "accent"}
                  heightClass="h-[4px]"
                />
                <span className="text-[12px] font-medium text-[var(--km-text-muted)]">
                  {t("system.used")}
                </span>
              </div>

              <div className="km-subcard flex flex-col justify-between gap-1 rounded-[14px] px-3.5 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[12.5px] text-[var(--km-text-muted)]">
                    {t("system.battery")}
                  </span>
                  <span className="font-mono-num text-[15px] leading-tight font-semibold text-[var(--km-text-heading)]">
                    {hasBattery
                      ? `${Math.round(metrics.batteryPercent)}%`
                      : t("system.acShort")}
                  </span>
                </div>
                {hasBattery ? (
                  <ThinBar
                    value={metrics.batteryPercent}
                    tone={metrics.batteryPercent <= 15 ? "hot" : "accent"}
                    heightClass="h-[4px]"
                  />
                ) : null}
                <span className="truncate text-[12px] font-medium text-[var(--km-text-muted)]">
                  {batterySubLabel}
                </span>
              </div>
            </div>
          </div>
        );

      case "clock":
        return (
          <ClockWidgetCard
            paused={windowHidden}
            editLayoutMode={editLayoutMode}
            compact={isCompact}
          />
        );

      case "music":
        return (
          <MusicWidgetCard
            paused={windowHidden}
            editLayoutMode={editLayoutMode}
          />
        );

      case "apps":
        return (
          <RunningAppsWidgetCard
            paused={windowHidden}
            compact={isCompact}
            onHardwareNotice={onHardwareNotice}
          />
        );

      case "audio":
        return (
          <AudioWidgetCard
            paused={windowHidden}
            editLayoutMode={editLayoutMode}
            closeMenusSeq={closeMenusSeq}
            onMenuOpenChange={setAudioMenuOpen}
            onNotice={onHardwareNotice}
          />
        );
    }
  };

  const { leftStackOrder, stackOrder } = useMemo(() => {
    const visibleIds = layout.order.filter((id) => layout.widgets[id]?.visible);
    if (!layout.customized) {
      return {
        leftStackOrder: visibleIds.filter((id) => isLeftWidget(id)),
        stackOrder: visibleIds.filter((id) => !isLeftWidget(id)),
      };
    }

    const orderIdx = new Map(layout.order.map((id, idx) => [id, idx]));
    const byVertical = (a: PortadaWidgetId, b: PortadaWidgetId) => {
      const dy = (layout.widgets[a]?.yPct ?? 0) - (layout.widgets[b]?.yPct ?? 0);
      if (Math.abs(dy) > 0.01) return dy;
      return (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0);
    };

    const left: PortadaWidgetId[] = [];
    const right: PortadaWidgetId[] = [];
    for (const id of visibleIds) {
      const xPct = layout.widgets[id]?.xPct ?? (isLeftWidget(id) ? 0 : 1);
      if (xPct < 0.5) left.push(id);
      else right.push(id);
    }
    left.sort(byVertical);
    right.sort(byVertical);
    return { leftStackOrder: left, stackOrder: right };
  }, [layout.customized, layout.order, layout.widgets]);

  return (
    <>
      {/* 1. Lienzo full-bleed memoizado del wallpaper activo (nunca se repinta con ticks de métricas) */}
      <WallpaperBackdrop slide={currentSlide} />

      {/* Avisos discretos flotantes en parte superior-centro, legibles sobre cualquier fondo */}
      {hardwareNotice || recorderFinished || recorderMissingMsg ? (
        <div
          className="pointer-events-none fixed top-[18px] left-1/2 z-40 flex max-w-[min(620px,calc(100vw-48px))] -translate-x-1/2 justify-center"
        >
          {recorderFinished ? (
            <div className="km-floating-menu animate-overlay-in pointer-events-auto flex items-center gap-2.5 rounded-full py-2 pr-2.5 pl-4.5 text-[13.5px] text-[var(--km-text-primary)]">
              <span className="max-w-[260px] truncate font-medium">
                {recorderFinished.message}
              </span>
              <button
                type="button"
                onClick={() => {
                  void onOpenRecordingFile(recorderFinished.path);
                  onDismissRecorderFinished();
                }}
                className="km-active-pill matte-press-sm shrink-0 cursor-pointer rounded-full px-3.5 py-1 text-[13px] font-semibold whitespace-nowrap"
              >
                {t("rec.watchVideo")}
              </button>
              <button
                type="button"
                onClick={() => {
                  void onOpenRecordingsFolder();
                  onDismissRecorderFinished();
                }}
                className="km-chip matte-press-sm shrink-0 cursor-pointer rounded-full px-3.5 py-1 text-[13px] font-medium whitespace-nowrap text-[var(--km-text-primary)]"
              >
                {t("rec.openFolder")}
              </button>
              <button
                type="button"
                onClick={onDismissRecorderFinished}
                aria-label={t("common.dismissNotice")}
                className="flex h-6.5 w-6.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] hover:bg-white/10 hover:text-[var(--km-text-primary)]"
              >
                ×
              </button>
            </div>
          ) : recorderMissingMsg ? (
            <div className="km-floating-menu animate-overlay-in pointer-events-auto flex items-center gap-2.5 rounded-full py-2 pr-2.5 pl-4.5 text-[13.5px] text-[var(--km-text-primary)]">
              <span className="max-w-[320px] truncate">
                {recorderMissingMsg}
              </span>
              <button
                type="button"
                onClick={() => {
                  onDismissRecorderMissing();
                  onOpenComponents();
                }}
                className="km-active-pill matte-press-sm shrink-0 cursor-pointer rounded-full px-3.5 py-1 text-[13px] font-semibold whitespace-nowrap"
              >
                {t("settings.tab.myDevice")}
              </button>
              <button
                type="button"
                onClick={onDismissRecorderMissing}
                aria-label={t("common.dismissNotice")}
                className="flex h-6.5 w-6.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] hover:bg-white/10 hover:text-[var(--km-text-primary)]"
              >
                ×
              </button>
            </div>
          ) : (
            <div className="km-floating-menu animate-overlay-in pointer-events-auto rounded-full px-4.5 py-2 text-[13.5px] font-medium whitespace-nowrap text-[var(--km-text-primary)]">
              {hardwareNotice}
            </div>
          )}
        </div>
      ) : null}

      {/* 2. Capa flotante principal sobre el wallpaper */}
      <div
        data-compact={isCompact ? "true" : "false"}
        data-narrow={isNarrow ? "true" : "false"}
        className="km-portada-shell km-view-enter pointer-events-none relative z-10 flex min-h-0 flex-1 flex-col justify-between px-6 pb-4"
      >
        {/* Barra de edición en flujo normal arriba del escenario (nunca se solapa con widgets ni salta a 2 líneas) */}
        {editLayoutMode ? (
          <div className="animate-overlay-in pointer-events-auto relative z-30 mb-2 flex shrink-0 justify-center">
            <div className="km-glass-pill matte-scroll flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-full px-2.5 py-1.5">
              {WIDGET_CATALOG.map((item) => {
                const enabled = layout.widgets[item.id].visible;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleToggleCatalogWidget(item.id)}
                    className={`matte-press-sm h-7.5 shrink-0 cursor-pointer rounded-full px-2.5 text-[12.5px] font-medium whitespace-nowrap transition-colors ${
                      enabled
                        ? "km-active-pill"
                        : "bg-white/[0.06] text-[var(--km-text-muted)] hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
                    }`}
                  >
                    {t(WIDGET_LABEL_KEYS[item.id])}
                  </button>
                );
              })}

              <span
                aria-hidden="true"
                className="mx-0.5 h-4.5 w-px shrink-0 bg-[var(--km-divider)]"
              />

              <button
                type="button"
                onClick={toggleSnapSound}
                aria-pressed={layout.snapSoundEnabled}
                aria-label={
                  layout.snapSoundEnabled
                    ? t("edit.muteSnapSound")
                    : t("edit.enableSnapSound")
                }
                title={
                  layout.snapSoundEnabled
                    ? t("edit.snapSoundOn")
                    : t("edit.snapSoundOff")
                }
                className={`matte-press-sm flex h-7.5 w-7.5 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${
                  layout.snapSoundEnabled
                    ? "bg-white/[0.09] text-[var(--km-text-primary)] hover:bg-white/[0.15]"
                    : "bg-transparent text-[var(--km-text-muted)] hover:bg-white/[0.08] hover:text-[var(--km-text-primary)]"
                }`}
              >
                {layout.snapSoundEnabled ? (
                  <svg
                    width="14"
                    height="14"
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
                    width="14"
                    height="14"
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
                className="matte-press-sm h-7.5 shrink-0 cursor-pointer rounded-full px-2.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] hover:bg-white/[0.08] hover:text-[var(--km-text-primary)]"
              >
                {t("common.reset")}
              </button>

              <button
                type="button"
                onClick={onExitEditLayout}
                className="km-active-pill matte-press-sm h-7.5 shrink-0 cursor-pointer rounded-full px-3.5 text-[12.5px] font-semibold whitespace-nowrap"
              >
                {t("common.done")}
              </button>
            </div>
          </div>
        ) : null}

        {/* Reloj flotante garantizado en modo «Fondo limpio» incluso si el widget Reloj estaba desactivado */}
        {cleanCanvasMode && !layout.widgets.clock.visible ? (
          <div className="km-reveal-in pointer-events-none fixed top-[30px] left-[28px] z-20">
            <ClockWidgetCard
              paused={windowHidden}
              editLayoutMode={false}
              compact={isCompact}
            />
          </div>
        ) : null}

        {/* Escenario estricto de widgets entre la barra superior y el dock inferior (jamás invade el dock) */}
        <div
          ref={canvasRef}
          onScroll={handleScrollSyncGlass}
          onPointerDown={(e) => {
            if (editLayoutMode && e.target === e.currentTarget) {
              setSelectedWidgetId(null);
            }
          }}
          className={`km-widget-stage relative mt-1 mb-3.5 flex min-h-0 flex-1 ${
            useFreeCanvas
              ? "pointer-events-auto block overflow-x-hidden overflow-y-auto"
              : "items-stretch justify-between gap-4 overflow-hidden"
          }`}
        >
          {!useFreeCanvas ? (
            <>
              {leftStackOrder.length > 0 ? (
                <div className="pointer-events-none flex h-full min-h-0 w-fit max-w-full shrink-0 flex-col items-start">
                  {/* Reloj fijado en cabecera segura para que las tarjetas apiladas jamás se monten sobre él */}
                  {leftStackOrder.includes("clock") ? (
                    <div
                      ref={(node) => {
                        widgetRefs.current.clock = node;
                      }}
                      className="pointer-events-auto relative z-15 shrink-0 pt-2 pb-3.5"
                    >
                      <div
                        ref={(node) => {
                          contentRefs.current.clock = node;
                        }}
                        data-glass-scale={layout.widgets.clock.scale ?? 1}
                        style={{
                          transform:
                            (layout.widgets.clock.scale ?? 1) === 1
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

                  {leftStackOrder.some((id) => id !== "clock") ? (
                    <div
                      ref={leftColRef}
                      onScroll={handleScrollSyncGlass}
                      className={`km-stage-col pointer-events-auto flex min-h-0 w-fit max-w-full flex-1 flex-col items-start overflow-x-hidden overflow-y-auto px-0.5 pt-3 pb-10 ${
                        isCompact ? "gap-2.5" : "gap-3.5"
                      }`}
                    >
                      {leftStackOrder
                        .filter((id) => id !== "clock")
                        .map((id) => {
                          const scale = layout.widgets[id].scale ?? 1;
                          const natural = naturalSizes[id];
                          const scaledSize = getScaledSize(id);
                          const needsScaledBox = Boolean(natural && scale !== 1);
                          const hiddenByClean = cleanCanvasMode && id !== "music";
                          return (
                            <div
                              key={id}
                              ref={(node) => {
                                widgetRefs.current[id] = node;
                              }}
                              style={
                                needsScaledBox
                                  ? {
                                      width: `${scaledSize.width}px`,
                                      height: `${scaledSize.height}px`,
                                    }
                                  : undefined
                              }
                              className={`km-chrome-fade relative shrink-0 ${
                                id === "audio" && audioMenuOpen ? "z-35" : "z-10"
                              } ${hiddenByClean ? "km-chrome-hidden-card" : ""}`}
                            >
                              <div
                                ref={(node) => {
                                  contentRefs.current[id] = node;
                                }}
                                data-glass-scale={scale}
                                style={{
                                  transform:
                                    scale === 1 ? undefined : `scale(${scale})`,
                                  transformOrigin: "top left",
                                  width: "max-content",
                                }}
                              >
                                {renderWidgetContent(id)}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div aria-hidden="true" className="w-0 shrink-0" />
              )}

              <aside
                ref={rightColRef}
                aria-label={t("edit.sensorsAria")}
                aria-hidden={cleanCanvasMode}
                onScroll={handleScrollSyncGlass}
                className={`km-stage-col km-chrome-fade pointer-events-auto flex h-full min-h-0 w-fit max-w-full shrink-0 flex-col overflow-x-hidden overflow-y-auto px-0.5 ${
                  cleanCanvasMode ? "km-chrome-hidden-card" : ""
                }`}
              >
                <div
                  className={`flex flex-col items-end pt-3 pb-10 ${
                    isCompact ? "gap-2.5" : "my-auto gap-3.5"
                  }`}
                >
                  {stackOrder.map((id) => {
                    const scale = layout.widgets[id].scale ?? 1;
                    const natural = naturalSizes[id];
                    const scaledSize = getScaledSize(id);
                    const needsScaledBox = Boolean(natural && scale !== 1);
                    return (
                      <div
                        key={id}
                        ref={(node) => {
                          widgetRefs.current[id] = node;
                        }}
                        style={
                          needsScaledBox
                            ? {
                                width: `${scaledSize.width}px`,
                                height: `${scaledSize.height}px`,
                              }
                            : undefined
                        }
                        className="relative shrink-0"
                      >
                        <div
                          ref={(node) => {
                            contentRefs.current[id] = node;
                          }}
                          data-glass-scale={scale}
                          style={{
                            transform:
                              scale === 1 ? undefined : `scale(${scale})`,
                            transformOrigin: "top left",
                            width: "max-content",
                          }}
                        >
                          {renderWidgetContent(id)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </aside>
            </>
          ) : (
            <div
              onPointerDown={(e) => {
                if (editLayoutMode && e.target === e.currentTarget) {
                  setSelectedWidgetId(null);
                }
              }}
              style={{
                minHeight: `${Math.max(canvasSize.height, stageContentHeight)}px`,
              }}
              className="relative w-full"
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

              {layout.order.map((id) => {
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

                const elevateMenu = id === "audio" && audioMenuOpen;
                const hiddenByClean =
                  cleanCanvasMode && id !== "clock" && id !== "music";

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
                      width:
                        natural && scale !== 1
                          ? `${scaledSize.width}px`
                          : undefined,
                      height:
                        natural && scale !== 1
                          ? `${scaledSize.height}px`
                          : undefined,
                      opacity: hiddenByClean ? 0 : 1,
                      pointerEvents: hiddenByClean ? "none" : undefined,
                      transition: isDragging
                        ? "none"
                        : "transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                    className={`pointer-events-auto absolute top-0 left-0 ${
                      isDragging
                        ? "will-change-transform km-widget-dragging"
                        : elevateMenu
                          ? "z-35"
                          : "z-10"
                    } ${editLayoutMode ? "km-widget-editable" : ""}`}
                  >
                    {showScaleControls ? (
                      <div
                        data-scale-controls="true"
                        onPointerDown={(e) => e.stopPropagation()}
                        className={`km-glass-pill animate-overlay-in absolute right-0 z-30 flex h-8 items-center gap-0.5 rounded-full px-1.5 ${
                          topPx < 42 ? "top-2 right-2" : "-top-9.5"
                        }`}
                      >
                        <button
                          type="button"
                          disabled={scale <= MIN_WIDGET_SCALE}
                          onClick={() =>
                            setWidgetScale(id, scale - WIDGET_SCALE_STEP)
                          }
                          aria-label={t("edit.reduceSize")}
                          title={t("edit.reduceSize")}
                          className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[14px] font-medium text-[var(--km-text-primary)] hover:bg-white/15 disabled:opacity-35"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          onClick={() => setWidgetScale(id, 1)}
                          title={t("edit.resetScale")}
                          className="font-mono-num cursor-pointer rounded-full px-1.5 text-[12px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-heading)]"
                        >
                          {Math.round(scale * 100)}%
                        </button>
                        <button
                          type="button"
                          disabled={scale >= MAX_WIDGET_SCALE}
                          onClick={() =>
                            setWidgetScale(id, scale + WIDGET_SCALE_STEP)
                          }
                          aria-label={t("edit.increaseSize")}
                          title={t("edit.increaseSize")}
                          className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[14px] font-medium text-[var(--km-text-primary)] hover:bg-white/15 disabled:opacity-35"
                        >
                          +
                        </button>
                      </div>
                    ) : null}

                    <div
                      ref={(node) => {
                        contentRefs.current[id] = node;
                      }}
                      data-glass-scale={scale}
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
              })}
            </div>
          )}
        </div>

        {/* Botón con alto contraste para salir de «Fondo limpio» */}
        {cleanCanvasMode ? (
          <div className="pointer-events-none fixed bottom-5 left-1/2 z-30 -translate-x-1/2">
            <button
              type="button"
              onClick={onExitCleanCanvas}
              title={t("clean.exitTitle")}
              className="km-clean-exit-pill matte-press-sm pointer-events-auto flex cursor-pointer items-center gap-2 rounded-full px-4 py-1.5 text-[12.5px] font-semibold"
            >
              <span>{t("clean.exit")}</span>
              <span className="rounded-full border border-current/25 bg-current/10 px-2 py-0.5 text-[11px] font-bold">
                Z
              </span>
            </button>
          </div>
        ) : null}

        {/* Fila inferior: dock central limpio y responsivo */}
        <div
          aria-hidden={cleanCanvasMode}
          className={`km-chrome-fade relative z-20 flex shrink-0 items-end justify-center ${
            cleanCanvasMode ? "km-chrome-hidden-bottom" : ""
          }`}
        >
          <div className="km-glass-pill km-dock-bar pointer-events-auto flex max-w-[calc(100vw-48px)] flex-wrap items-center justify-center gap-2 rounded-full px-3.5 py-2.5">
            <SegmentedControl
              size={isCompact ? "sm" : "md"}
              ariaLabel={t("dock.powerProfileAria")}
              title={dockPowerMutedTooltip}
              muted={isDockPowerMuted}
              options={dockPowerModes}
              value={hw.powerMode}
              onChange={(mode) => void onSelectPowerMode(mode)}
              className={isNarrow ? "min-w-[240px]" : "min-w-[290px]"}
            />

            {canBatteryLimit ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-5 w-px bg-[var(--km-divider)]"
                />
                <DockInlineSwitch
                  label={t("dock.battery80")}
                  title={t("dock.battery80Title")}
                  enabled={hw.batteryLimiter}
                  onToggle={() => void onToggleBatteryLimiter()}
                />
              </>
            ) : null}

            <span
              aria-hidden="true"
              className="h-5 w-px bg-[var(--km-divider)]"
            />

            {dockPreset ? (
              <div ref={presetWrapRef} className="relative flex items-center">
                <div
                  className={`km-dock-control flex h-10 items-center overflow-hidden rounded-full border transition-colors ${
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
                        ? t("dock.presetActiveTip", { name: dockPreset.name })
                        : `${dockPreset.name} (${formatPresetSummary(dockPreset, lang)})`
                    }
                    className="matte-press-sm flex h-full cursor-pointer items-center bg-transparent pr-3 pl-4 text-[14.5px] font-medium whitespace-nowrap text-current transition-colors hover:bg-white/[0.08] disabled:opacity-55"
                  >
                    <span className="max-w-[140px] truncate">
                      {busyPresetId === dockPreset.id
                        ? t("common.applying")
                        : dockPreset.name}
                    </span>
                  </button>

                  <span
                    aria-hidden="true"
                    className="h-4.5 w-px bg-current opacity-20"
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setRecordMenuOpen(false);
                      setPresetPopoverOpen((prev) => !prev);
                    }}
                    aria-expanded={presetPopoverOpen}
                    aria-label={t("dock.quickProfiles")}
                    title={t("dock.quickProfiles")}
                    className="matte-press-sm flex h-full w-8 cursor-pointer items-center justify-center bg-transparent text-current opacity-85 transition-colors hover:bg-white/[0.1] hover:opacity-100"
                  >
                    <svg
                      width="12"
                      height="12"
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
                    aria-label={t("dock.quickProfiles")}
                    className="km-glass-pill animate-dropup-in absolute right-0 bottom-[calc(100%+14px)] z-35 flex w-[340px] flex-col gap-3 rounded-[22px] p-4"
                  >
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="text-[14.5px] font-semibold text-[var(--km-text-heading)]">
                        {t("dock.quickProfiles")}
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={onResetPresets}
                          className="cursor-pointer text-[12.5px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                        >
                          {t("common.reset")}
                        </button>
                        {canAddPreset && !presetFormOpen ? (
                          <button
                            type="button"
                            onClick={openNewPresetForm}
                            className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[12.5px] font-semibold"
                          >
                            {t("dock.newProfile")}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="matte-scroll flex max-h-[240px] flex-col gap-1.5 overflow-y-auto pr-1">
                      {presets.map((preset) => {
                        const isActive = activePresetId === preset.id;
                        const linkedRule = appRules.find(
                          (r) => r.presetId === preset.id && r.enabled,
                        );
                        return (
                          <div
                            key={preset.id}
                            className={`flex items-center justify-between gap-3 rounded-[14px] border px-3.5 py-2.5 transition-colors ${
                              isActive
                                ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]"
                                : "km-subcard"
                            }`}
                          >
                            <button
                              type="button"
                              disabled={Boolean(busyPresetId)}
                              onClick={() => {
                                void onTogglePreset(preset);
                                setPresetPopoverOpen(false);
                              }}
                              className="min-w-0 flex-1 cursor-pointer overflow-hidden bg-transparent p-0 text-left"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span
                                  title={preset.name}
                                  className="min-w-0 truncate text-[14px] font-semibold text-[var(--km-text-heading)]"
                                >
                                  {preset.name}
                                </span>
                                {isActive ? (
                                  <span className="km-chip shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-[var(--km-accent-text)]">
                                    {t("common.active")}
                                  </span>
                                ) : null}
                                {linkedRule ? (
                                  <span
                                    title={t("dock.autoAppTitle", {
                                      app: linkedRule.appName,
                                    })}
                                    className="km-chip max-w-[110px] shrink-0 truncate rounded-full px-2 py-0.5 text-[10.5px] font-medium text-[var(--km-text-secondary)]"
                                  >
                                    {t("dock.autoAppBadge", {
                                      app: linkedRule.appName,
                                    })}
                                  </span>
                                ) : null}
                              </div>
                              <span className="font-mono-num block truncate text-[12px] text-[var(--km-text-secondary)]">
                                {formatPresetSummary(preset, lang)}
                              </span>
                            </button>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditPresetForm(preset)}
                                title={t("dock.editNamed", { name: preset.name })}
                                className="km-chip matte-press-sm cursor-pointer rounded-full px-2.5 py-1 text-[12px] font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                              >
                                {t("common.edit")}
                              </button>
                              {presets.length > 1 ? (
                                <button
                                  type="button"
                                  onClick={() => onDeletePreset(preset.id)}
                                  aria-label={t("dock.deleteNamed", {
                                    name: preset.name,
                                  })}
                                  className="km-chip matte-press-sm flex h-6.5 w-6.5 cursor-pointer items-center justify-center rounded-full text-[14px] text-[var(--km-text-muted)] hover:bg-[var(--km-danger-soft)] hover:text-[var(--km-danger)]"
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
                        className="flex flex-col gap-2.5 border-t border-[var(--km-divider)] pt-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                            {editingPresetId
                              ? t("dock.editProfile")
                              : t("dock.newProfileCount", {
                                  count: presets.length,
                                  max: MAX_USER_PRESETS,
                                })}
                          </span>
                          <button
                            type="button"
                            onClick={() => setPresetFormOpen(false)}
                            className="cursor-pointer text-[12.5px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                          >
                            {t("common.cancel")}
                          </button>
                        </div>

                        <input
                          type="text"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          maxLength={28}
                          placeholder={t("dock.profileNamePlaceholder")}
                          className="matte-input w-full rounded-[12px] px-3.5 py-2 text-[13.5px]"
                        />

                        <SegmentedControl
                          size="xs"
                          ariaLabel={t("dock.cpuPerfAria")}
                          options={presetCpuChoices}
                          value={draftCpu}
                          onChange={setDraftCpu}
                        />

                        <SegmentedControl
                          size="xs"
                          ariaLabel={t("dock.fanModeAria")}
                          options={presetFanChoices}
                          value={draftFan}
                          onChange={setDraftFan}
                        />

                        {/* Regla opcional por aplicación / juego */}
                        <div className="flex flex-col gap-1.5 pt-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-[var(--km-text-secondary)]">
                              {t("dock.autoWithApp")}
                            </span>
                            {draftAppName.trim() ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setDraftAppName("");
                                  setDraftAppMatchKey("");
                                }}
                                className="cursor-pointer text-[11.5px] text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                              >
                                {t("common.remove")}
                              </button>
                            ) : null}
                          </div>

                          <input
                            type="text"
                            value={draftAppName}
                            onChange={(e) => {
                              setDraftAppName(e.target.value);
                              setDraftAppMatchKey(e.target.value);
                            }}
                            maxLength={48}
                            placeholder={t("dock.autoAppPlaceholder")}
                            className="matte-input w-full rounded-[11px] px-3 py-1.5 text-[12.5px]"
                          />

                          {pickerApps.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {pickerApps.map((app) => {
                                const selected =
                                  draftAppMatchKey.toLowerCase() ===
                                    app.id.toLowerCase() ||
                                  draftAppName.toLowerCase() ===
                                    app.name.toLowerCase();
                                return (
                                  <button
                                    key={app.id}
                                    type="button"
                                    onClick={() => {
                                      setDraftAppName(app.name);
                                      setDraftAppMatchKey(app.id);
                                    }}
                                    className={`matte-press-sm max-w-[140px] cursor-pointer truncate rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                                      selected
                                        ? "km-active-pill"
                                        : "km-chip border-[var(--km-border-soft)] text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                                    }`}
                                  >
                                    {app.name}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>

                        <button
                          type="submit"
                          disabled={draftName.trim().length === 0}
                          className="km-active-pill matte-press-sm h-9 w-full cursor-pointer rounded-full text-[13.5px] font-semibold disabled:opacity-45"
                        >
                          {t("common.save")}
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
                <div className="flex h-10 items-center gap-2 rounded-full border border-[var(--km-danger-border)] bg-[var(--km-danger-soft)] pr-1.5 pl-3.5">
                  <span
                    style={{
                      backgroundColor:
                        recorderStatus.phase === "paused"
                          ? "var(--km-thermal-warm)"
                          : "var(--km-rec-red)",
                    }}
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      recorderStatus.phase === "recording"
                        ? "km-rec-indicator"
                        : ""
                    }`}
                  />
                  <span className="font-mono-num text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                    {formatRecordingDuration(liveElapsedSecs)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void onTogglePauseRecording()}
                    title={
                      recorderStatus.phase === "paused"
                        ? t("rec.resume")
                        : t("rec.pause")
                    }
                    aria-label={
                      recorderStatus.phase === "paused"
                        ? t("rec.resumeRecording")
                        : t("rec.pauseRecording")
                    }
                    className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-white/10 text-[var(--km-text-primary)] hover:bg-white/20"
                  >
                    {recorderStatus.phase === "paused" ? (
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 12 12"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <path d="M3 2.2L10 6L3 9.8V2.2Z" />
                      </svg>
                    ) : (
                      <svg
                        width="11"
                        height="11"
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
                    title={t("rec.stopRecording")}
                    aria-label={t("rec.stopRecording")}
                    style={{
                      backgroundColor: "var(--km-rec-red)",
                      color: "#ffffff",
                    }}
                    className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full hover:opacity-90"
                  >
                    <svg
                      width="9.5"
                      height="9.5"
                      viewBox="0 0 10 10"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <rect x="1.5" y="1.5" width="7" height="7" rx="1.4" />
                    </svg>
                  </button>
                </div>
              ) : isBusyRecording ? (
                <span className="font-mono-num flex h-10 items-center rounded-full bg-white/10 px-3.5 text-[13px] font-medium text-[var(--km-accent-text)]">
                  {recorderStatus.phase === "converting"
                    ? t("rec.creatingGif")
                    : t("rec.choosingScreen")}
                </span>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPresetPopoverOpen(false);
                      setRecordMenuOpen((prev) => !prev);
                    }}
                    aria-expanded={recordMenuOpen}
                    title={t("rec.recordScreen")}
                    className={`km-dock-control matte-press-sm flex h-10 cursor-pointer items-center gap-2 rounded-full border px-4.5 text-[14.5px] font-medium whitespace-nowrap transition-colors ${
                      recordMenuOpen
                        ? "km-active-pill"
                        : "border-transparent bg-white/[0.06] text-[var(--km-text-secondary)] hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
                    }`}
                  >
                    <span
                      style={{ backgroundColor: "var(--km-rec-red)" }}
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                    />
                    <span>{t("rec.record")}</span>
                  </button>

                  {showDockReplayButton ? (
                    <button
                      type="button"
                      disabled={recorderStatus.replaySaving}
                      onClick={() => {
                        setRecordMenuOpen(false);
                        setPresetPopoverOpen(false);
                        void onSaveReplayClip();
                      }}
                      title={t("rec.saveLastDuration", {
                        duration: replayDurLabel,
                      })}
                      aria-label={t("rec.saveLastDuration", {
                        duration: replayDurLabel,
                      })}
                      className="km-dock-control matte-press-sm flex h-10 cursor-pointer items-center gap-1.5 rounded-full border border-transparent bg-white/[0.06] px-3.5 text-[13.5px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] transition-colors hover:bg-white/[0.11] hover:text-[var(--km-text-primary)] disabled:opacity-55"
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="opacity-85"
                      >
                        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                        <path d="M3 3v5h5" />
                      </svg>
                      <span className="font-mono-num">
                        {recorderStatus.replaySaving ? "…" : replayDurLabel}
                      </span>
                    </button>
                  ) : null}
                </div>
              )}

              {recordMenuOpen ? (
                <div
                  role="menu"
                  aria-label={t("rec.recordOptionsAria")}
                  className="km-glass-pill animate-dropup-in absolute right-0 bottom-[calc(100%+14px)] z-35 flex w-[288px] flex-col gap-1 rounded-[20px] p-2.5"
                >
                  {replayEnabled ? (
                    <>
                      {recorderStatus.replayActive ? (
                        <button
                          type="button"
                          disabled={recorderStatus.replaySaving}
                          onClick={() => {
                            setRecordMenuOpen(false);
                            void onSaveReplayClip();
                          }}
                          className="km-active-pill matte-press-sm flex h-9.5 w-full cursor-pointer items-center justify-center gap-2 rounded-[12px] text-[13px] font-semibold disabled:opacity-55"
                        >
                          <svg
                            width="13.5"
                            height="13.5"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.1"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                            <path d="M3 3v5h5" />
                          </svg>
                          <span>
                            {recorderStatus.replaySaving
                              ? t("rec.savingClip")
                              : t("rec.saveLastDuration", {
                                  duration: replayDurLabel,
                                })}
                          </span>
                        </button>
                      ) : (
                        <div
                          aria-disabled="true"
                          className="flex h-9 w-full select-none items-center justify-center rounded-[12px] px-3 text-[12.5px] font-medium text-[var(--km-text-muted)]"
                        >
                          {t("rec.preparingReplay")}
                        </div>
                      )}
                      <div className="my-0.5 border-t border-[var(--km-divider)]" />
                    </>
                  ) : null}

                  {recordingOptions.map((opt) => (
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
                      <span className="text-[13.5px] font-medium text-[var(--km-text-primary)]">
                        {opt.label}
                      </span>
                      <span className="text-[12px] text-[var(--km-text-muted)]">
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
                      <span className="text-[13.5px] text-[var(--km-text-secondary)]">
                        {t("rec.openSpectacle")}
                      </span>
                      <span className="text-[12px] text-[var(--km-text-muted)]">
                        {t("rec.capture")}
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
                    <span className="text-[13.5px] text-[var(--km-text-secondary)]">
                      {t("rec.recordings")}
                    </span>
                    <span className="font-mono-num text-[12px] text-[var(--km-text-muted)]">
                      {t("common.open")}
                    </span>
                  </button>
                </div>
              ) : null}
            </div>

            {/* Modo Píldora */}
            <button
              type="button"
              onClick={handleEnterMiniPillClean}
              aria-label={t("dock.pillMode")}
              title={t("dock.pillMode")}
              className="km-dock-icon matte-press-sm flex h-10 w-10 cursor-pointer items-center justify-center rounded-full bg-white/[0.06] text-[var(--km-text-secondary)] transition-colors hover:bg-white/[0.11] hover:text-[var(--km-text-primary)]"
            >
              <svg
                width="16"
                height="16"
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
