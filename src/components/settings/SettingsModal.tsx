import { memo, useCallback, useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import type {
  AppearanceMode,
  AppSettings,
  AutostartStatus,
  FanArbiterSnapshot,
  FanCurveConfig,
  FanModeId,
  HardwareState,
  LanguagePreference,
  RecorderStatus,
  ReplayDurationSecs,
  SettingsSection,
  SurfaceStyle,
  SystemMetrics,
  SystemProfile,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
  WallpaperSlide,
} from "../../types/system";
import { AppearanceSection } from "./AppearanceSection";
import { DiagnosticsSection } from "./DiagnosticsSection";
import { FansSection } from "./FansSection";
import { FeedbackModal, type FeedbackCategoryId } from "./FeedbackModal";
import { GeneralSection } from "./GeneralSection";
import { MyDeviceSection } from "./MyDeviceSection";

interface SettingsModalProps {
  open: boolean;
  activeSection: SettingsSection;
  onChangeSection: (section: SettingsSection) => void;
  onClose: () => void;
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  arbiter: FanArbiterSnapshot | null;
  arbiterBusy: boolean;
  settings: AppSettings;
  autostart: AutostartStatus;
  autostartBusy: boolean;
  recorderStatus: RecorderStatus;
  slides: WallpaperSlide[];
  currentSlideIndex: number;
  folderName: string | null;
  isDefaultWallpaper: boolean;
  updateInfo: UpdateCheckResult | null;
  checkingUpdates: boolean;
  installingUpdate: boolean;
  updateProgress: UpdateProgressEvent | null;
  installResult: UpdateInstallResult | null;
  installError: string | null;
  onSyncHardwareState: (hw: HardwareState) => void;
  onSyncProfile: (profile: SystemProfile) => void;
  onSetFanArbiterMode: (
    mode: FanModeId,
    percent?: number,
    noticeLabel?: string,
  ) => Promise<void>;
  onSaveFanCurveConfig: (
    config: FanCurveConfig,
    activateCurve?: boolean,
  ) => Promise<void>;
  onPreviewFanSpeed: (
    percent: number,
    durationSecs?: number,
  ) => Promise<FanArbiterSnapshot>;
  onCancelFanPreview: () => Promise<FanArbiterSnapshot | null>;
  onClearActivePreset: () => void;
  onRefreshMetrics: () => Promise<void>;
  onSelectWallpaperFolder: () => void;
  onSelectWallpaperSlide: (index: number) => void;
  onResetWallpaperToDefault: () => void;
  onChangeAppearanceMode: (mode: AppearanceMode) => void;
  onChangeSurfaceStyle: (style: SurfaceStyle) => void;
  onChangeGlassOpacity: (opacity: number) => void;
  onChangeAmbientTint: (tint: number) => void;
  onToggleBorderGlow: (enabled: boolean) => void;
  onChangeWallpaperPositionY: (posY: number) => void;
  onToggleAutostart: (enabled: boolean) => void;
  onToggleStartMinimized: (startMinimized: boolean) => void;
  onToggleMinimizeToTray: (enabled: boolean) => void;
  onToggleAutoBatterySaver: (enabled: boolean) => void;
  onToggleReplayEnabled: (enabled: boolean) => Promise<void>;
  onChangeReplayDuration: (durationSecs: ReplayDurationSecs) => Promise<void>;
  onChangeLanguage: (language: LanguagePreference) => void;
  onCheckForUpdates: (manual?: boolean) => Promise<void>;
  onInstallUpdate: () => Promise<void>;
  onRestartApp: () => Promise<void>;
  onOpenRecordingsFolder: () => Promise<void>;
  onResetWidgetLayout: () => void;
  onHardwareNotice: (message: string | null) => void;
}

const SECTIONS: SettingsSection[] = [
  "Apariencia",
  "Ventiladores",
  "Mi equipo",
  "Diagnóstico",
  "General",
];

function SectionIcon({ section }: { section: SettingsSection }) {
  switch (section) {
    case "Apariencia":
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
          <path d="M12 3.5V20.5" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M12 7.5L16.5 12L12 16.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "Ventiladores":
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="2.2" stroke="currentColor" strokeWidth="1.65" />
          <path
            d="M12 9.8C11.1 6.8 11.8 3.8 14 3.8C15.9 3.8 16.9 5.6 15.8 7.7M14.2 12C17.2 11.1 20.2 11.8 20.2 14C20.2 15.9 18.4 16.9 16.3 15.8M12 14.2C12.9 17.2 12.2 20.2 10 20.2C8.1 20.2 7.1 18.4 8.2 16.3M9.8 12C6.8 12.9 3.8 12.2 3.8 10C3.8 8.1 5.6 7.1 7.7 8.2"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
        </svg>
      );
    case "Mi equipo":
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="4.5" width="18" height="12" rx="2.2" stroke="currentColor" strokeWidth="1.7" />
          <path d="M2.5 19.5H21.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case "Diagnóstico":
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M3.5 12H7.5L10 6.5L13.5 17.5L16 12H20.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "General":
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
          <path
            d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

export const SettingsModal = memo(function SettingsModal(
  props: SettingsModalProps,
) {
  const {
    open,
    activeSection,
    onChangeSection,
    onClose,
    metrics,
    profile,
    updateInfo,
    onCancelFanPreview,
  } = props;

  const { t } = useI18n();
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackCategory, setFeedbackCategory] =
    useState<FeedbackCategoryId>("issue");
  const [feedbackReport, setFeedbackReport] = useState<string | null>(null);

  const openFeedback = useCallback(
    (category: FeedbackCategoryId, report: string | null = null) => {
      setFeedbackCategory(category);
      setFeedbackReport(report);
      setFeedbackOpen(true);
    },
    [],
  );

  const closeFeedback = useCallback(() => {
    setFeedbackOpen(false);
  }, []);

  useEffect(() => {
    if (!open) {
      setFeedbackOpen(false);
    }
  }, [open]);

  const sectionLabel = (section: SettingsSection): string => {
    switch (section) {
      case "Apariencia":
        return t("settings.tab.appearance");
      case "Ventiladores":
        return t("settings.tab.fans");
      case "Mi equipo":
        return t("settings.tab.myDevice");
      case "Diagnóstico":
        return t("settings.tab.diagnostics");
      case "General":
        return t("settings.tab.general");
    }
  };

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      return;
    }
    if (!rendered) return;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  // Si se cierra Ajustes mientras había una prueba de ventiladores activa, restaurar inmediatamente
  useEffect(() => {
    if (!open && props.arbiter?.previewActive) {
      void onCancelFanPreview();
    }
  }, [open, props.arbiter?.previewActive, onCancelFanPreview]);

  useEffect(() => {
    if (!open || feedbackOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [feedbackOpen, open, onClose]);

  if (!rendered) return null;

  const hardwareTitle =
    profile?.modelName || metrics.productName || t("common.linuxDevice");

  return (
    <>
      <div
        aria-hidden="true"
        onMouseDown={onClose}
        className={`km-modal-backdrop ${closing ? "km-modal-backdrop-out" : ""}`}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.ariaLabel")}
        className={`km-settings-modal ${closing ? "km-settings-modal-out" : ""}`}
      >
        {/* Barra lateral izquierda limpia con 5 secciones claras */}
        <aside className="km-settings-sidebar" aria-label={t("settings.sectionsAria")}>
          <div className="km-settings-sidebar-brand flex flex-col gap-0.5 px-3 pt-1.5 pb-4 select-none">
            <span className="text-[17px] leading-tight font-semibold tracking-[-0.02em] text-[var(--km-text-heading)]">
              Klementine
            </span>
            <span
              title={hardwareTitle}
              className="truncate text-[12.5px] font-medium text-[var(--km-text-muted)]"
            >
              {hardwareTitle}
            </span>
          </div>

          <nav className="flex flex-row gap-1.5 md:flex-col">
            {SECTIONS.map((section) => {
              const isActive = section === activeSection;
              const hasUpdate =
                section === "General" && Boolean(updateInfo?.updateAvailable);

              return (
                <button
                  key={section}
                  type="button"
                  onClick={() => onChangeSection(section)}
                  aria-current={isActive ? "page" : undefined}
                  className={`km-settings-nav-item ${isActive ? "active" : ""}`}
                >
                  <span
                    className={`shrink-0 transition-colors ${
                      isActive
                        ? "text-[var(--km-accent)] opacity-100"
                        : "opacity-80"
                    }`}
                  >
                    <SectionIcon section={section} />
                  </span>
                  <span className="flex-1 truncate">{sectionLabel(section)}</span>
                  {hasUpdate ? (
                    <span className="km-chip shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-[var(--km-accent-text)]">
                      {t("common.new")}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Panel derecho con cabecera fija y cuerpo desplazable */}
        <div className="relative z-[1] flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--km-border-soft)] bg-[linear-gradient(180deg,rgba(255,255,255,0.03)_0%,transparent_100%)] px-7 py-4.5">
            <h2 className="m-0 truncate text-[20px] leading-tight font-semibold tracking-[-0.02em] text-[var(--km-text-heading)]">
              {sectionLabel(activeSection)}
            </h2>

            <button
              type="button"
              onClick={onClose}
              aria-label={t("settings.closeAria")}
              title={t("settings.closeTitle")}
              className="km-chip matte-press-sm flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--km-border-soft)] text-[var(--km-text-secondary)] transition-colors hover:text-[var(--km-text-heading)]"
            >
              <svg width="14" height="14" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                <path
                  d="M2.75 2.75L10.25 10.25M10.25 2.75L2.75 10.25"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>

          <div className="matte-scroll flex-1 overflow-y-auto px-7 py-6">
            <div key={activeSection} className="km-tab-enter">
              {activeSection === "Apariencia" ? (
                <AppearanceSection
                  settings={props.settings}
                  slides={props.slides}
                  currentSlideIndex={props.currentSlideIndex}
                  folderName={props.folderName}
                  isDefaultWallpaper={props.isDefaultWallpaper}
                  onSelectWallpaperFolder={props.onSelectWallpaperFolder}
                  onSelectWallpaperSlide={props.onSelectWallpaperSlide}
                  onResetWallpaperToDefault={props.onResetWallpaperToDefault}
                  onChangeAppearanceMode={props.onChangeAppearanceMode}
                  onChangeSurfaceStyle={props.onChangeSurfaceStyle}
                  onChangeGlassOpacity={props.onChangeGlassOpacity}
                  onChangeAmbientTint={props.onChangeAmbientTint}
                  onToggleBorderGlow={props.onToggleBorderGlow}
                  onChangeWallpaperPositionY={props.onChangeWallpaperPositionY}
                />
              ) : activeSection === "Ventiladores" ? (
                <FansSection
                  metrics={props.metrics}
                  profile={props.profile}
                  arbiter={props.arbiter}
                  arbiterBusy={props.arbiterBusy}
                  onSetFanArbiterMode={props.onSetFanArbiterMode}
                  onSaveFanCurveConfig={props.onSaveFanCurveConfig}
                  onPreviewFanSpeed={props.onPreviewFanSpeed}
                  onCancelFanPreview={props.onCancelFanPreview}
                  onOpenMyDevice={() => onChangeSection("Mi equipo")}
                  onHardwareNotice={props.onHardwareNotice}
                />
              ) : activeSection === "Mi equipo" ? (
                <MyDeviceSection
                  metrics={props.metrics}
                  profile={props.profile}
                  onSyncHardwareState={props.onSyncHardwareState}
                  onSyncProfile={props.onSyncProfile}
                  onOpenLaptopFeedback={(report) => openFeedback("laptop", report)}
                  onHardwareNotice={props.onHardwareNotice}
                />
              ) : activeSection === "Diagnóstico" ? (
                <DiagnosticsSection
                  metrics={props.metrics}
                  profile={props.profile}
                  onSyncHardwareState={props.onSyncHardwareState}
                  onClearActivePreset={props.onClearActivePreset}
                  onReturnToPortada={onClose}
                  onRefreshMetrics={props.onRefreshMetrics}
                  onHardwareNotice={props.onHardwareNotice}
                />
              ) : (
                <GeneralSection
                  metrics={props.metrics}
                  profile={props.profile}
                  settings={props.settings}
                  autostart={props.autostart}
                  autostartBusy={props.autostartBusy}
                  recorderStatus={props.recorderStatus}
                  updateInfo={props.updateInfo}
                  checkingUpdates={props.checkingUpdates}
                  installingUpdate={props.installingUpdate}
                  updateProgress={props.updateProgress}
                  installResult={props.installResult}
                  installError={props.installError}
                  onToggleAutostart={props.onToggleAutostart}
                  onToggleStartMinimized={props.onToggleStartMinimized}
                  onToggleMinimizeToTray={props.onToggleMinimizeToTray}
                  onToggleAutoBatterySaver={props.onToggleAutoBatterySaver}
                  onToggleReplayEnabled={props.onToggleReplayEnabled}
                  onChangeReplayDuration={props.onChangeReplayDuration}
                  onChangeLanguage={props.onChangeLanguage}
                  onOpenFeedback={() => openFeedback("issue", null)}
                  onCheckForUpdates={props.onCheckForUpdates}
                  onInstallUpdate={props.onInstallUpdate}
                  onRestartApp={props.onRestartApp}
                  onOpenRecordingsFolder={props.onOpenRecordingsFolder}
                  onResetWidgetLayout={props.onResetWidgetLayout}
                  onHardwareNotice={props.onHardwareNotice}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      <FeedbackModal
        open={feedbackOpen}
        initialCategory={feedbackCategory}
        attachedReport={feedbackReport}
        onClose={closeFeedback}
        onSentNotice={props.onHardwareNotice}
      />
    </>
  );
});
