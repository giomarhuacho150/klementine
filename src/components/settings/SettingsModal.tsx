import { useEffect } from "react";
import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  AppSettings,
  AutostartStatus,
  HardwareState,
  SettingsSection,
  SystemMetrics,
  SystemProfile,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
  WallpaperSlide,
  WindowTransparency,
} from "../../types/system";
import { AppearanceSection } from "./AppearanceSection";
import { ComponentsSection } from "./ComponentsSection";
import { HealthSection } from "./HealthSection";
import { UpdatesSection } from "./UpdatesSection";

interface SettingsModalProps {
  open: boolean;
  activeSection: SettingsSection;
  onChangeSection: (section: SettingsSection) => void;
  onClose: () => void;
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  settings: AppSettings;
  autostart: AutostartStatus;
  autostartBusy: boolean;
  slides: WallpaperSlide[];
  currentSlideIndex: number;
  folderName: string | null;
  isDefaultWallpaper: boolean;
  autoRunDiagnosticSeq: number;
  updateInfo: UpdateCheckResult | null;
  checkingUpdates: boolean;
  installingUpdate: boolean;
  updateProgress: UpdateProgressEvent | null;
  installResult: UpdateInstallResult | null;
  installError: string | null;
  onSyncHardwareState: (hw: HardwareState) => void;
  onSyncProfile: (profile: SystemProfile) => void;
  onClearActivePreset: () => void;
  onRefreshMetrics: () => Promise<void>;
  onSelectWallpaperFolder: () => void;
  onSelectWallpaperSlide: (index: number) => void;
  onResetWallpaperToDefault: () => void;
  onChangeAppearanceMode: (mode: AppearanceMode) => void;
  onChangeAdaptiveColorIntensity: (intensity: AdaptiveColorIntensity) => void;
  onChangeWindowTransparency: (mode: WindowTransparency) => void;
  onToggleAutostart: (enabled: boolean) => void;
  onToggleStartMinimized: (startMinimized: boolean) => void;
  onToggleMinimizeToTray: (enabled: boolean) => void;
  onCheckForUpdates: (manual?: boolean) => Promise<void>;
  onInstallUpdate: () => Promise<void>;
  onRestartApp: () => Promise<void>;
  onHardwareNotice: (message: string | null) => void;
}

const SECTIONS: SettingsSection[] = [
  "Salud del PC",
  "Apariencia",
  "Componentes",
  "Actualizaciones",
];

function SectionIcon({ section }: { section: SettingsSection }) {
  switch (section) {
    case "Salud del PC":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M3.5 12H7.5L10 6.5L13.5 17.5L16 12H20.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "Apariencia":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
    case "Componentes":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3L4 7.5L12 12L20 7.5L12 3Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M4 12.5L12 17L20 12.5M4 17L12 21.5L20 17"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "Actualizaciones":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3.5V14.5M12 14.5L7.5 10M12 14.5L16.5 10"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M4.5 17.5V19C4.5 19.83 5.17 20.5 6 20.5H18C18.83 20.5 19.5 19.83 19.5 19V17.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

export function SettingsModal(props: SettingsModalProps) {
  const { open, activeSection, onChangeSection, onClose, updateInfo } = props;

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div
        aria-hidden="true"
        onMouseDown={onClose}
        className="km-modal-backdrop"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Ajustes de Klementine"
        className="km-settings-modal"
      >
        {/* Barra lateral izquierda estilo Clementine (4 pestañas puras de configuración) */}
        <aside className="km-settings-sidebar" aria-label="Secciones de ajustes">
          <div className="km-settings-sidebar-brand px-3 pt-0.5 pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--km-text-muted)] uppercase select-none">
            Ajustes
          </div>

          <nav className="flex flex-row gap-1 md:flex-col">
            {SECTIONS.map((section) => {
              const isActive = section === activeSection;
              const hasUpdateDot =
                section === "Actualizaciones" &&
                Boolean(updateInfo?.updateAvailable);

              return (
                <button
                  key={section}
                  type="button"
                  onClick={() => onChangeSection(section)}
                  aria-current={isActive ? "page" : undefined}
                  className={`km-settings-nav-item ${isActive ? "active" : ""}`}
                >
                  <span className="shrink-0 opacity-80">
                    <SectionIcon section={section} />
                  </span>
                  <span className="flex-1 truncate">{section}</span>
                  {hasUpdateDot ? (
                    <span
                      aria-label="Nueva actualización disponible"
                      className="h-2 w-2 shrink-0 rounded-full bg-[var(--km-accent)]"
                    />
                  ) : null}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Panel derecho con cabecera fija y cuerpo desplazable */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--km-border-soft)] px-6 py-4">
            <h2 className="m-0 text-[16.5px] font-semibold tracking-[-0.015em] text-[var(--km-text-heading)]">
              {activeSection}
            </h2>

            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar ajustes"
              title="Cerrar (Esc)"
              className="matte-press-sm flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--km-border)] bg-white/[0.07] text-[var(--km-text-secondary)] transition-colors hover:bg-white/[0.15] hover:text-[var(--km-text-primary)]"
            >
              <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                <path
                  d="M2.75 2.75L10.25 10.25M10.25 2.75L2.75 10.25"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>

          <div className="matte-scroll flex-1 overflow-y-auto px-6 py-5">
            {activeSection === "Salud del PC" ? (
              <HealthSection
                metrics={props.metrics}
                autoRunSeq={props.autoRunDiagnosticSeq}
                onSyncHardwareState={props.onSyncHardwareState}
                onClearActivePreset={props.onClearActivePreset}
                onReturnToPortada={onClose}
                onRefreshMetrics={props.onRefreshMetrics}
                onHardwareNotice={props.onHardwareNotice}
              />
            ) : activeSection === "Apariencia" ? (
              <AppearanceSection
                settings={props.settings}
                autostart={props.autostart}
                autostartBusy={props.autostartBusy}
                slides={props.slides}
                currentSlideIndex={props.currentSlideIndex}
                folderName={props.folderName}
                isDefaultWallpaper={props.isDefaultWallpaper}
                onSelectWallpaperFolder={props.onSelectWallpaperFolder}
                onSelectWallpaperSlide={props.onSelectWallpaperSlide}
                onResetWallpaperToDefault={props.onResetWallpaperToDefault}
                onChangeAppearanceMode={props.onChangeAppearanceMode}
                onChangeAdaptiveColorIntensity={
                  props.onChangeAdaptiveColorIntensity
                }
                onChangeWindowTransparency={props.onChangeWindowTransparency}
                onToggleAutostart={props.onToggleAutostart}
                onToggleStartMinimized={props.onToggleStartMinimized}
                onToggleMinimizeToTray={props.onToggleMinimizeToTray}
              />
            ) : activeSection === "Componentes" ? (
              <ComponentsSection
                onSyncHardwareState={props.onSyncHardwareState}
                onSyncProfile={props.onSyncProfile}
                onHardwareNotice={props.onHardwareNotice}
              />
            ) : (
              <UpdatesSection
                profile={props.profile}
                updateInfo={props.updateInfo}
                checkingUpdates={props.checkingUpdates}
                installingUpdate={props.installingUpdate}
                updateProgress={props.updateProgress}
                installResult={props.installResult}
                installError={props.installError}
                onCheckForUpdates={props.onCheckForUpdates}
                onInstallUpdate={props.onInstallUpdate}
                onRestartApp={props.onRestartApp}
                onHardwareNotice={props.onHardwareNotice}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}
