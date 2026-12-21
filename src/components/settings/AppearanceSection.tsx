import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { DEFAULT_WALLPAPER_ID } from "../../hooks/useWallpapers";
import { useI18n } from "../../i18n";
import type {
  AppearanceMode,
  AppSettings,
  SurfaceStyle,
  WallpaperSlide,
} from "../../types/system";
import { KlementineSlider } from "../ui/KlementineSlider";
import { MatteSwitch } from "../ui/MatteSwitch";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";

interface AppearanceSectionProps {
  settings: AppSettings;
  slides: WallpaperSlide[];
  currentSlideIndex: number;
  folderName: string | null;
  isDefaultWallpaper: boolean;
  onSelectWallpaperFolder: () => void;
  onSelectWallpaperSlide: (index: number) => void;
  onResetWallpaperToDefault: () => void;
  onChangeAppearanceMode: (mode: AppearanceMode) => void;
  onChangeSurfaceStyle: (style: SurfaceStyle) => void;
  onChangeGlassOpacity: (opacity: number) => void;
  onChangeAmbientTint: (tint: number) => void;
  onToggleBorderGlow: (enabled: boolean) => void;
  onChangeWallpaperPositionY: (posY: number) => void;
}

const MAX_GALLERY_ITEMS = 24;
const THUMBNAIL_CACHE = new Map<string, string>();
const MAX_THUMBNAIL_CACHE = 48;

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function storeThumb(path: string, dataUrl: string) {
  if (THUMBNAIL_CACHE.size >= MAX_THUMBNAIL_CACHE && !THUMBNAIL_CACHE.has(path)) {
    const oldest = THUMBNAIL_CACHE.keys().next().value;
    if (oldest !== undefined) THUMBNAIL_CACHE.delete(oldest);
  }
  THUMBNAIL_CACHE.set(path, dataUrl);
}

export function AppearanceSection({
  settings,
  slides,
  currentSlideIndex,
  folderName,
  isDefaultWallpaper,
  onSelectWallpaperFolder,
  onSelectWallpaperSlide,
  onResetWallpaperToDefault,
  onChangeAppearanceMode,
  onChangeSurfaceStyle,
  onChangeGlassOpacity,
  onChangeAmbientTint,
  onToggleBorderGlow,
  onChangeWallpaperPositionY,
}: AppearanceSectionProps) {
  const { locale, t } = useI18n();
  const [thumbs, setThumbs] = useState<Record<string, string>>({});

  const themeOptions: SegmentedOption<AppearanceMode>[] = [
    {
      id: "adaptive",
      label: t("appearance.adaptive"),
      title: t("appearance.adaptiveTip"),
    },
    { id: "dark", label: t("appearance.dark"), title: t("appearance.darkTip") },
    {
      id: "light",
      label: t("appearance.light"),
      title: t("appearance.lightTip"),
    },
  ];

  const surfacePresets: {
    id: SurfaceStyle;
    label: string;
    subtitle: string;
    paneStyle: {
      background: string;
      borderColor: string;
      boxShadow: string;
    };
    barColor: string;
    lineOpacity: string;
  }[] = [
    {
      id: "crystal",
      label: t("appearance.crystal"),
      subtitle: t("appearance.crystalSub"),
      paneStyle: {
        background:
          "linear-gradient(145deg, rgba(255, 255, 255, 0.34) 0%, rgba(255, 255, 255, 0.12) 100%)",
        borderColor: "rgba(255, 255, 255, 0.45)",
        boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.55)",
      },
      barColor: "rgba(255, 255, 255, 0.82)",
      lineOpacity: "bg-white/55",
    },
    {
      id: "smoked",
      label: t("appearance.smoked"),
      subtitle: t("appearance.smokedSub"),
      paneStyle: {
        background:
          "linear-gradient(155deg, rgba(18, 26, 42, 0.62) 0%, rgba(10, 15, 26, 0.74) 100%)",
        borderColor: "rgba(255, 255, 255, 0.24)",
        boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.24)",
      },
      barColor: "var(--km-accent)",
      lineOpacity: "bg-white/40",
    },
    {
      id: "matte",
      label: t("appearance.matte"),
      subtitle: t("appearance.matteSub"),
      paneStyle: {
        background:
          "linear-gradient(165deg, rgba(20, 26, 38, 0.94) 0%, rgba(12, 16, 25, 0.98) 100%)",
        borderColor: "rgba(255, 255, 255, 0.16)",
        boxShadow:
          "inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -1px 0 rgba(0, 0, 0, 0.35)",
      },
      barColor: "var(--km-accent)",
      lineOpacity: "bg-white/30",
    },
  ];

  useEffect(() => {
    const visible = slides.slice(0, MAX_GALLERY_ITEMS);
    if (visible.length === 0) {
      setThumbs({});
      return;
    }

    const initial: Record<string, string> = {};
    const missing: WallpaperSlide[] = [];
    for (const s of visible) {
      const key = s.localPath ?? s.id;
      const cached = THUMBNAIL_CACHE.get(key);
      if (cached) {
        initial[key] = cached;
      } else if (s.localPath && isInTauri()) {
        missing.push(s);
      } else {
        initial[key] = s.src;
      }
    }
    setThumbs(initial);

    if (missing.length === 0) return;
    let cancelled = false;

    const loadMissing = async () => {
      for (const s of missing) {
        if (cancelled || !s.localPath) break;
        try {
          const dataUrl = await invoke<string>("get_wallpaper_thumbnail", {
            path: s.localPath,
          });
          if (cancelled) break;
          storeThumb(s.localPath, dataUrl);
          setThumbs((prev) => ({ ...prev, [s.localPath!]: dataUrl }));
        } catch {
          // Mantiene tarjeta limpia si falla la miniatura nativa
        }
      }
    };

    void loadMissing();
    return () => {
      cancelled = true;
    };
  }, [slides]);

  const activeSlide = slides[currentSlideIndex] ?? slides[0] ?? null;

  const previewClock = useMemo(() => {
    const now = new Date();
    const time = now.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const rawDate = now.toLocaleDateString(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
    return {
      time,
      date: rawDate.charAt(0).toUpperCase() + rawDate.slice(1),
    };
  }, [locale]);

  const userImageCount = Math.max(0, slides.length - 1);

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)]">
      {/* Columna izquierda: puramente estética */}
      <div className="km-glass-card flex min-w-0 flex-col gap-4.5 p-5.5">
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-[var(--km-text-secondary)]">
            {t("appearance.theme")}
          </span>
          <SegmentedControl
            options={themeOptions}
            value={settings.appearanceMode}
            onChange={onChangeAppearanceMode}
            ariaLabel={t("appearance.themeAria")}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium text-[var(--km-text-secondary)]">
            {t("appearance.surface")}
          </span>
          <div
            role="radiogroup"
            aria-label={t("appearance.surfaceAria")}
            className="grid grid-cols-3 gap-2.5"
          >
            {surfacePresets.map((preset) => {
              const active = settings.surfaceStyle === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onChangeSurfaceStyle(preset.id)}
                  className={`km-preset-card km-surface-card flex cursor-pointer flex-col items-start gap-2.5 rounded-[14px] border p-3 text-left ${
                    active
                      ? "km-active-pill km-surface-card-active"
                      : "km-subcard text-[var(--km-text-secondary)] hover:border-[var(--km-border-hover)] hover:text-[var(--km-text-primary)]"
                  }`}
                >
                  <div
                    aria-hidden="true"
                    className="relative h-10 w-full overflow-hidden rounded-[9px] border border-white/15 p-1.5"
                    style={{
                      background:
                        "radial-gradient(90% 100% at 15% 10%, color-mix(in srgb, var(--km-accent) 65%, #38bdf8) 0%, transparent 65%), radial-gradient(85% 95% at 90% 90%, rgba(129, 140, 248, 0.55) 0%, transparent 65%), linear-gradient(135deg, #162238 0%, #0f172a 100%)",
                    }}
                  >
                    <div
                      className="flex h-full w-full flex-col justify-between rounded-[6px] border px-2 py-1.5"
                      style={preset.paneStyle}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={`h-[3px] w-7 rounded-full ${preset.lineOpacity}`}
                        />
                        <span
                          className={`h-[3px] w-4 rounded-full ${preset.lineOpacity} opacity-75`}
                        />
                      </div>
                      <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/15">
                        <div
                          className="h-full w-3/5 rounded-full"
                          style={{ background: preset.barColor }}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span
                      className={`text-[13.5px] leading-tight font-semibold ${
                        active
                          ? "text-[var(--km-accent-text)]"
                          : "text-[var(--km-text-heading)]"
                      }`}
                    >
                      {preset.label}
                    </span>
                    <span
                      className={`text-[11.5px] leading-snug ${
                        active
                          ? "text-[var(--km-accent-text)] opacity-85"
                          : "text-[var(--km-text-muted)]"
                      }`}
                    >
                      {preset.subtitle}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Deslizadores claros */}
        <div className="flex flex-col gap-3">
          <div className="km-subcard flex flex-col gap-2 rounded-[14px] px-4 py-3">
            <div className="flex items-baseline justify-between gap-2">
              <label
                htmlFor="km-glass-opacity-slider"
                className="text-[13.5px] font-medium text-[var(--km-text-heading)]"
              >
                {t("appearance.transparency")}
              </label>
              <span className="km-tabular text-[13px] font-semibold text-[var(--km-text-primary)]">
                {settings.glassOpacity}%
              </span>
            </div>
            <KlementineSlider
              id="km-glass-opacity-slider"
              min={25}
              max={90}
              step={1}
              value={settings.glassOpacity}
              ariaLabel={t("appearance.transparencyAria")}
              onChange={onChangeGlassOpacity}
            />
            <div className="flex items-center justify-between text-[11.5px] text-[var(--km-text-muted)]">
              <span>{t("appearance.moreTransparent")}</span>
              <span>{t("appearance.moreOpaque")}</span>
            </div>
          </div>

          <div className="km-subcard flex flex-col gap-2 rounded-[14px] px-4 py-3">
            <div className="flex items-baseline justify-between gap-2">
              <label
                htmlFor="km-ambient-tint-slider"
                className="text-[13.5px] font-medium text-[var(--km-text-heading)]"
              >
                {t("appearance.ambientTint")}
              </label>
              <span className="km-tabular text-[13px] font-semibold text-[var(--km-text-primary)]">
                {settings.ambientTint}%
              </span>
            </div>
            <KlementineSlider
              id="km-ambient-tint-slider"
              min={0}
              max={100}
              step={1}
              value={settings.ambientTint}
              ariaLabel={t("appearance.ambientTintAria")}
              onChange={onChangeAmbientTint}
            />
            <div className="flex items-center justify-between text-[11.5px] text-[var(--km-text-muted)]">
              <span>{t("appearance.neutral")}</span>
              <span>{t("appearance.vivid")}</span>
            </div>
          </div>

          <div className="km-subcard flex flex-col gap-2 rounded-[14px] px-4 py-3">
            <div className="flex items-baseline justify-between gap-2">
              <label
                htmlFor="km-wallpaper-posy-slider"
                className="text-[13.5px] font-medium text-[var(--km-text-heading)]"
              >
                {t("appearance.verticalFraming")}
              </label>
              <div className="flex items-center gap-2.5">
                {settings.wallpaperPositionY !== 28 ? (
                  <button
                    type="button"
                    onClick={() => onChangeWallpaperPositionY(28)}
                    className="cursor-pointer text-[11.5px] font-medium text-[var(--km-text-muted)] transition-colors hover:text-[var(--km-text-primary)]"
                  >
                    {t("common.reset")}
                  </button>
                ) : null}
                <span className="km-tabular text-[13px] font-semibold text-[var(--km-text-primary)]">
                  {settings.wallpaperPositionY}%
                </span>
              </div>
            </div>
            <KlementineSlider
              id="km-wallpaper-posy-slider"
              min={0}
              max={100}
              step={1}
              value={settings.wallpaperPositionY}
              ariaLabel={t("appearance.verticalFramingAria")}
              onChange={onChangeWallpaperPositionY}
            />
            <div className="flex items-center justify-between text-[11.5px] text-[var(--km-text-muted)]">
              <span>{t("appearance.top")}</span>
              <span>{t("appearance.bottom")}</span>
            </div>
          </div>
        </div>

        <MatteSwitch
          label={t("appearance.borderGlow")}
          title={t("appearance.borderGlowTip")}
          enabled={settings.borderGlow}
          onToggle={() => onToggleBorderGlow(!settings.borderGlow)}
          className="!py-2.5"
        />
      </div>

      {/* Columna derecha (sticky): Vista previa limpia + Galería de fondos */}
      <div className="flex min-w-0 flex-col gap-4.5 lg:sticky lg:top-0">
        {/* Vista previa sin etiquetas superpuestas */}
        <div className="relative h-[200px] w-full overflow-hidden rounded-[22px] border border-[var(--km-border)] select-none">
          {activeSlide ? (
            <img
              src={activeSlide.src}
              alt=""
              decoding="async"
              draggable={false}
              style={{ objectPosition: `50% ${settings.wallpaperPositionY}%` }}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : null}

          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, rgba(6, 10, 18, 0.28) 0%, rgba(6, 10, 18, 0.1) 46%, rgba(6, 10, 18, 0.44) 100%)",
            }}
          />

          <div className="relative z-10 flex h-full items-center justify-between gap-4 px-5 py-4">
            <div
              className="flex min-w-0 flex-col"
              style={{ textShadow: "0 3px 16px rgba(0, 0, 0, 0.55)" }}
            >
              <span className="km-tabular text-[34px] leading-none font-semibold tracking-[-0.04em] text-white/95">
                {previewClock.time}
              </span>
              <span className="mt-1.5 truncate text-[12px] font-medium text-white/85">
                {previewClock.date}
              </span>
            </div>

            <div className="km-preview-card flex w-[204px] shrink-0 flex-col gap-2 rounded-[16px] px-3.5 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[12.5px] font-semibold text-[var(--km-text-heading)]">
                    CPU
                  </span>
                  <span className="km-tabular text-[13px] font-semibold text-[var(--km-text-primary)]">
                    14%
                  </span>
                </div>
                <span className="km-tabular text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                  52°C
                </span>
              </div>

              <div className="h-[5px] w-full overflow-hidden rounded-full bg-[var(--km-track)]">
                <div
                  className="h-full rounded-full"
                  style={{ width: "42%", background: "var(--km-accent)" }}
                />
              </div>

              <div className="flex items-center justify-end gap-2 text-[11.5px] text-[var(--km-text-secondary)]">
                <span className="font-medium text-[var(--km-accent-text)]">
                  {t("power.balanced")}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Galería persistente de fondos */}
        <div className="km-glass-card flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <h3 className="m-0 text-[15.5px] font-semibold text-[var(--km-text-heading)]">
                {t("appearance.wallpaper")}
              </h3>
              <p className="mt-0.5 mb-0 truncate text-[12.5px] text-[var(--km-text-secondary)]">
                {folderName
                  ? `${folderName} · ${userImageCount} ${userImageCount === 1 ? t("appearance.imageSingular") : t("appearance.imagePlural")}`
                  : t("appearance.original")}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {!isDefaultWallpaper ? (
                <button
                  type="button"
                  onClick={onResetWallpaperToDefault}
                  className="km-chip matte-press-sm cursor-pointer rounded-full border border-[var(--km-border-soft)] px-3 py-1.5 text-[12.5px] font-medium whitespace-nowrap text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                >
                  {t("appearance.original")}
                </button>
              ) : null}
              <button
                type="button"
                onClick={onSelectWallpaperFolder}
                className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold whitespace-nowrap"
              >
                {folderName
                  ? t("appearance.changeFolder")
                  : t("appearance.chooseFolder")}
              </button>
            </div>
          </div>

          {slides.length > 0 ? (
            <div className="matte-scroll grid max-h-[280px] grid-cols-3 gap-2.5 overflow-y-auto pr-1 pb-0.5 sm:grid-cols-4">
              {slides.slice(0, MAX_GALLERY_ITEMS).map((slide, idx) => {
                const selected = idx === currentSlideIndex;
                const isOriginal = slide.id === DEFAULT_WALLPAPER_ID;
                const key = slide.localPath ?? slide.id;
                const thumbSrc =
                  thumbs[key] ?? (isOriginal ? slide.src : undefined);
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => onSelectWallpaperSlide(idx)}
                    title={isOriginal ? t("appearance.original") : slide.name}
                    className={`km-subcard km-wallpaper-thumb relative aspect-[16/10] w-full cursor-pointer rounded-[12px] border-2 ${
                      selected
                        ? "km-wallpaper-thumb-active opacity-100"
                        : "border-transparent opacity-85 hover:border-[var(--km-border-hover)] hover:opacity-100"
                    }`}
                  >
                    {thumbSrc ? (
                      <img
                        src={thumbSrc}
                        alt={slide.name}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        style={{
                          objectPosition: `50% ${settings.wallpaperPositionY}%`,
                        }}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center px-1 text-center text-[11px] text-[var(--km-text-muted)]">
                        {slide.name.slice(0, 10)}
                      </span>
                    )}
                    {isOriginal ? (
                      <span className="pointer-events-none absolute right-1 bottom-1 left-1 truncate rounded-full bg-black/55 px-1.5 py-0.5 text-center text-[10.5px] font-semibold text-white/95">
                        {t("appearance.original")}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
