import type {
  AdaptiveColorIntensity,
  AppearanceMode,
  AppSettings,
  AutostartStatus,
  WallpaperSlide,
  WindowTransparency,
} from "../../types/system";
import { MatteSwitch } from "../ui/MatteSwitch";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";

interface AppearanceSectionProps {
  settings: AppSettings;
  autostart: AutostartStatus;
  autostartBusy: boolean;
  slides: WallpaperSlide[];
  currentSlideIndex: number;
  folderName: string | null;
  isDefaultWallpaper: boolean;
  onSelectWallpaperFolder: () => void;
  onSelectWallpaperSlide: (index: number) => void;
  onResetWallpaperToDefault: () => void;
  onChangeAppearanceMode: (mode: AppearanceMode) => void;
  onChangeAdaptiveColorIntensity: (intensity: AdaptiveColorIntensity) => void;
  onChangeWindowTransparency: (mode: WindowTransparency) => void;
  onToggleAutostart: (enabled: boolean) => void;
  onToggleStartMinimized: (startMinimized: boolean) => void;
  onToggleMinimizeToTray: (enabled: boolean) => void;
}

const THEME_OPTIONS: SegmentedOption<AppearanceMode>[] = [
  { id: "adaptive", label: "Adaptativo", title: "Color según el fondo" },
  { id: "dark", label: "Oscuro", title: "Tema oscuro" },
  { id: "light", label: "Claro", title: "Tema claro" },
];

const INTENSITY_OPTIONS: SegmentedOption<AdaptiveColorIntensity>[] = [
  { id: "subtle", label: "Sutil" },
  { id: "vivid", label: "Vivo" },
];

const GLASS_OPTIONS: SegmentedOption<WindowTransparency>[] = [
  { id: "ambient", label: "Translúcido", title: "Cristal translúcido" },
  { id: "solid", label: "Sólido", title: "Mayor opacidad" },
];

export function AppearanceSection({
  settings,
  autostart,
  autostartBusy,
  slides,
  currentSlideIndex,
  folderName,
  isDefaultWallpaper,
  onSelectWallpaperFolder,
  onSelectWallpaperSlide,
  onResetWallpaperToDefault,
  onChangeAppearanceMode,
  onChangeAdaptiveColorIntensity,
  onChangeWindowTransparency,
  onToggleAutostart,
  onToggleStartMinimized,
  onToggleMinimizeToTray,
}: AppearanceSectionProps) {
  return (
    <div className="flex flex-col gap-3">
      {/* Tema y superficie de cristal */}
      <div className="km-glass-card flex flex-col gap-2.5 p-4">
        <h3 className="m-0 text-[14.5px] font-semibold text-[var(--km-text-heading)]">
          Estilo visual
        </h3>

        <div className="flex flex-col gap-1">
          <span className="text-[11.5px] text-[var(--km-text-muted)]">Tema</span>
          <SegmentedControl
            options={THEME_OPTIONS}
            value={settings.appearanceMode}
            onChange={onChangeAppearanceMode}
            ariaLabel="Modo de apariencia"
          />
        </div>

        <div
          className={`grid grid-cols-1 gap-2.5 ${
            settings.appearanceMode === "adaptive" ? "sm:grid-cols-2" : ""
          }`}
        >
          {settings.appearanceMode === "adaptive" ? (
            <div className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--km-text-muted)]">
                Intensidad
              </span>
              <SegmentedControl
                options={INTENSITY_OPTIONS}
                value={settings.adaptiveColorIntensity}
                onChange={onChangeAdaptiveColorIntensity}
                ariaLabel="Intensidad del acento"
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <span className="text-[11.5px] text-[var(--km-text-muted)]">
              Transparencia
            </span>
            <SegmentedControl
              options={GLASS_OPTIONS}
              value={settings.windowTransparency}
              onChange={onChangeWindowTransparency}
              ariaLabel="Transparencia"
            />
          </div>
        </div>
      </div>

      {/* Galería de fondos */}
      <div className="km-glass-card flex flex-col gap-2.5 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="m-0 text-[14.5px] font-semibold text-[var(--km-text-heading)]">
              Fondo de pantalla
            </h3>
            <p className="mt-0.5 mb-0 truncate text-[11.5px] text-[var(--km-text-secondary)]">
              {folderName
                ? `${folderName} · ${slides.length} imagen${slides.length === 1 ? "" : "es"}`
                : "Fondo predeterminado"}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!isDefaultWallpaper ? (
              <button
                type="button"
                onClick={onResetWallpaperToDefault}
                className="matte-press-sm cursor-pointer rounded-full border border-[var(--km-border)] bg-white/[0.06] px-3 py-1 text-[11.5px] text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
              >
                Predeterminado
              </button>
            ) : null}
            <button
              type="button"
              onClick={onSelectWallpaperFolder}
              className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3 py-1 text-[11.5px] font-medium"
            >
              Elegir carpeta
            </button>
          </div>
        </div>

        {slides.length > 1 ? (
          <div className="matte-scroll flex gap-2 overflow-x-auto pb-0.5">
            {slides.slice(0, 16).map((slide, idx) => {
              const selected = idx === currentSlideIndex;
              return (
                <button
                  key={slide.id}
                  type="button"
                  onClick={() => onSelectWallpaperSlide(idx)}
                  title={slide.name}
                  className={`relative h-11 w-20 shrink-0 cursor-pointer overflow-hidden rounded-[10px] border-2 transition-all ${
                    selected
                      ? "border-[var(--km-accent)] ring-2 ring-[var(--km-accent-soft)]"
                      : "border-transparent opacity-75 hover:opacity-100"
                  }`}
                >
                  <img
                    src={slide.src}
                    alt={slide.name}
                    draggable={false}
                    className="h-full w-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Sistema y segundo plano: los 3 interruptores esenciales sin scroll */}
      <div className="km-glass-card flex flex-col gap-2 p-4">
        <h3 className="m-0 text-[14.5px] font-semibold text-[var(--km-text-heading)]">
          Inicio y bandeja
        </h3>

        <MatteSwitch
          label="Iniciar con el sistema"
          title="Abrir al iniciar sesión"
          enabled={autostart.enabled}
          disabled={autostartBusy}
          onToggle={() => onToggleAutostart(!autostart.enabled)}
          className="!py-2"
        />

        <MatteSwitch
          label="Minimizar a la bandeja al cerrar"
          title="Seguir en la bandeja al cerrar la ventana"
          enabled={settings.minimizeToTrayOnClose}
          onToggle={() =>
            onToggleMinimizeToTray(!settings.minimizeToTrayOnClose)
          }
          className="!py-2"
        />

        <MatteSwitch
          label="Iniciar minimizado en la bandeja"
          title="Arrancar oculto en la bandeja al iniciar sesión"
          enabled={autostart.enabled && autostart.startMinimized}
          disabled={autostartBusy || !autostart.enabled}
          onToggle={() => onToggleStartMinimized(!autostart.startMinimized)}
          className="!py-2"
        />
      </div>
    </div>
  );
}
