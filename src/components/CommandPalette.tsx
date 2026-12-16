import { useEffect, useMemo, useRef, useState } from "react";
import { formatPresetSummary } from "../hooks/useUserPresets";
import type {
  AppearanceMode,
  AppSettings,
  PowerModeId,
  SettingsSection,
  SystemMetrics,
  SystemProfile,
  UserPreset,
  WindowTransparency,
} from "../types/system";

interface CommandPaletteProps {
  open: boolean;
  settings: AppSettings;
  metrics: SystemMetrics;
  profile: SystemProfile | null;
  presets: UserPreset[];
  activePresetId: string | null;
  miniPillMode: boolean;
  monitoringPaused: boolean;
  onClose: () => void;
  onOpenSettingsSection: (section: SettingsSection) => void;
  onRunDeepDiagnostic: () => void;
  onCheckForUpdates: () => void;
  onToggleMiniPill: () => void;
  onToggleMonitoringPause: () => void;
  onSelectPowerMode: (mode: PowerModeId) => Promise<void>;
  onSetFanPreset: (mode: "auto" | "breeze" | "turbo") => Promise<void>;
  onToggleBatteryLimiter: () => Promise<void>;
  onToggleUserPreset: (preset: UserPreset) => Promise<void>;
  onChangeAppearanceMode: (mode: AppearanceMode) => void;
  onChangeWindowTransparency: (mode: WindowTransparency) => void;
}

interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  subtitle: string;
  keywords: string;
  badge?: string;
  active?: boolean;
  onRun: () => void | Promise<void>;
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function CommandPalette({
  open,
  settings,
  metrics,
  profile,
  presets,
  activePresetId,
  miniPillMode,
  monitoringPaused,
  onClose,
  onOpenSettingsSection,
  onRunDeepDiagnostic,
  onCheckForUpdates,
  onToggleMiniPill,
  onToggleMonitoringPause,
  onSelectPowerMode,
  onSetFanPreset,
  onToggleBatteryLimiter,
  onToggleUserPreset,
  onChangeAppearanceMode,
  onChangeWindowTransparency,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const canControlFans =
    profile?.capabilities.fanControl ?? metrics.hardware.nitroSenseAvailable;
  const canBatteryLimit =
    profile?.capabilities.batteryLimiter ?? metrics.hardware.nitroSenseAvailable;

  const commands = useMemo<PaletteCommand[]>(() => {
    const items: PaletteCommand[] = [
      {
        id: "action-mini-pill",
        group: "Ventana",
        label: miniPillMode ? "Salir de Modo Píldora" : "Activar Modo Píldora",
        subtitle: "Barra flotante compacta siempre visible con sensores y grabador",
        keywords: "pildora mini flotante compacto ventana",
        active: miniPillMode,
        badge: miniPillMode ? "Activo" : undefined,
        onRun: () => onToggleMiniPill(),
      },
      {
        id: "action-toggle-pause",
        group: "Ventana",
        label: monitoringPaused
          ? "Reanudar lectura de sensores"
          : "Pausar lectura de sensores",
        subtitle: monitoringPaused
          ? "Reactiva la telemetría en vivo al instante"
          : "Detiene las lecturas periódicas para consumo mínimo",
        keywords: "pausar reanudar monitoreo sensores bandeja",
        active: monitoringPaused,
        badge: monitoringPaused ? "En pausa" : "En vivo",
        onRun: () => onToggleMonitoringPause(),
      },
      {
        id: "action-deep-diagnostic",
        group: "Diagnóstico y sistema",
        label: "Escanear Salud del PC",
        subtitle: "Comprueba batería, disco, térmica y procesos de GPU",
        keywords: "salud diagnostico analizar pc bateria ssd gpu",
        onRun: () => onRunDeepDiagnostic(),
      },
      {
        id: "action-check-updates",
        group: "Diagnóstico y sistema",
        label: "Buscar actualizaciones",
        subtitle: "Comprueba si hay una nueva versión de Klementine",
        keywords: "actualizar actualizaciones version github",
        onRun: () => onCheckForUpdates(),
      },
      ...(
        [
          ["Salud del PC", "Escaneo real de batería, disco, térmica y GPU"],
          ["Apariencia", "Tema, cristal, fondos de pantalla e inicio con el sistema"],
          ["Componentes", "Permisos del sistema, controlador de ventiladores y grabación"],
          ["Actualizaciones", "Versión instalada, novedades y más proyectos"],
        ] as [SettingsSection, string][]
      ).map(([section, subtitle]) => ({
        id: `settings-${section}`,
        group: "Ajustes",
        label: `Abrir ${section}`,
        subtitle,
        keywords: `ajustes configuracion ${section} ${subtitle}`,
        onRun: () => onOpenSettingsSection(section),
      })),
      ...presets.map((preset) => {
        const isActive = activePresetId === preset.id;
        return {
          id: `preset-${preset.id}`,
          group: "Perfiles rápidos",
          label: isActive
            ? `Desactivar «${preset.name}»`
            : `Activar «${preset.name}»`,
          subtitle: isActive
            ? "Volver a Equilibrado y ventiladores en Auto"
            : formatPresetSummary(preset),
          keywords: `perfil rapido preset ${preset.name} ${formatPresetSummary(preset)}`,
          active: isActive,
          badge: isActive ? "Activo" : undefined,
          onRun: () => onToggleUserPreset(preset),
        };
      }),
      {
        id: "power-quiet",
        group: "Rendimiento",
        label: "Perfil: Silencio",
        subtitle: "Menor consumo, menor temperatura y máximo silencio",
        keywords: "silencio eco bateria ahorro 50",
        active: metrics.hardware.powerMode === "quiet",
        badge: metrics.hardware.powerMode === "quiet" ? "Activo" : undefined,
        onRun: () => onSelectPowerMode("quiet"),
      },
      {
        id: "power-balanced",
        group: "Rendimiento",
        label: "Perfil: Equilibrado",
        subtitle: "Fluidez óptima diaria y en juegos con temperaturas frescas",
        keywords: "equilibrado gaming normal 90",
        active: metrics.hardware.powerMode === "balanced",
        badge: metrics.hardware.powerMode === "balanced" ? "Activo" : undefined,
        onRun: () => onSelectPowerMode("balanced"),
      },
      {
        id: "power-turbo",
        group: "Rendimiento",
        label: "Perfil: Turbo",
        subtitle: "Máxima potencia para compilación, renderizado o juegos exigentes",
        keywords: "turbo maximo 100 rendimiento",
        active: metrics.hardware.powerMode === "turbo",
        badge: metrics.hardware.powerMode === "turbo" ? "Activo" : undefined,
        onRun: () => onSelectPowerMode("turbo"),
      },
    ];

    if (canControlFans) {
      items.push(
        {
          id: "fan-auto",
          group: "Ventiladores",
          label: "Ventiladores: Auto",
          subtitle: "Velocidad automática según la temperatura",
          keywords: "ventiladores auto automatico silencio",
          active: metrics.hardware.fanMode === "auto",
          badge: metrics.hardware.fanMode === "auto" ? "Activo" : undefined,
          onRun: () => onSetFanPreset("auto"),
        },
        {
          id: "fan-breeze",
          group: "Ventiladores",
          label: "Ventiladores: Brisa (50%)",
          subtitle: "Flujo suave constante al 50%",
          keywords: "ventiladores brisa 50",
          active: metrics.hardware.fanMode === "breeze",
          badge: metrics.hardware.fanMode === "breeze" ? "Activo" : undefined,
          onRun: () => onSetFanPreset("breeze"),
        },
        {
          id: "fan-max",
          group: "Ventiladores",
          label: "Ventiladores: Max Fan (100%)",
          subtitle: "Enfriamiento máximo inmediato",
          keywords: "ventiladores max fan turbo 100 enfriar",
          active: metrics.hardware.maxFan,
          badge: metrics.hardware.maxFan ? "Activo" : undefined,
          onRun: () => onSetFanPreset("turbo"),
        },
      );
    }

    if (canBatteryLimit) {
      items.push({
        id: "battery-80",
        group: "Batería",
        label: metrics.hardware.batteryLimiter
          ? "Desactivar Batería 80%"
          : "Activar Batería 80%",
        subtitle: metrics.hardware.batteryLimiter
          ? "Permitir carga completa al 100%"
          : "Limitar la carga al 80% para cuidar la batería",
        keywords: "bateria limite 80 proteger carga",
        active: metrics.hardware.batteryLimiter,
        badge: metrics.hardware.batteryLimiter ? "Activo" : "Inactivo",
        onRun: () => onToggleBatteryLimiter(),
      });
    }

    items.push(
      {
        id: "theme-adaptive",
        group: "Apariencia",
        label: "Tema: Adaptativo",
        subtitle: "Acentos dinámicos extraídos del fondo de pantalla",
        keywords: "tema apariencia adaptativo color",
        active: settings.appearanceMode === "adaptive",
        badge: settings.appearanceMode === "adaptive" ? "Activo" : undefined,
        onRun: () => onChangeAppearanceMode("adaptive"),
      },
      {
        id: "theme-dark",
        group: "Apariencia",
        label: "Tema: Oscuro",
        subtitle: "Cristal esmerilado oscuro neutro",
        keywords: "tema apariencia oscuro",
        active: settings.appearanceMode === "dark",
        badge: settings.appearanceMode === "dark" ? "Activo" : undefined,
        onRun: () => onChangeAppearanceMode("dark"),
      },
      {
        id: "theme-light",
        group: "Apariencia",
        label: "Tema: Claro",
        subtitle: "Cristal esmerilado luminoso",
        keywords: "tema apariencia claro",
        active: settings.appearanceMode === "light",
        badge: settings.appearanceMode === "light" ? "Activo" : undefined,
        onRun: () => onChangeAppearanceMode("light"),
      },
      {
        id: "glass-translucent",
        group: "Apariencia",
        label: "Cristal: Translúcido",
        subtitle: "Superficies ligeras que dejan respirar el fondo",
        keywords: "cristal translucido vidrio",
        active: settings.windowTransparency === "ambient",
        badge: settings.windowTransparency === "ambient" ? "Activo" : undefined,
        onRun: () => onChangeWindowTransparency("ambient"),
      },
      {
        id: "glass-solid",
        group: "Apariencia",
        label: "Cristal: Sólido",
        subtitle: "Mayor opacidad para máxima legibilidad",
        keywords: "cristal solido opaco",
        active: settings.windowTransparency === "solid",
        badge: settings.windowTransparency === "solid" ? "Activo" : undefined,
        onRun: () => onChangeWindowTransparency("solid"),
      },
    );

    return items;
  }, [
    activePresetId,
    canBatteryLimit,
    canControlFans,
    metrics.hardware,
    miniPillMode,
    monitoringPaused,
    onChangeAppearanceMode,
    onChangeWindowTransparency,
    onCheckForUpdates,
    onOpenSettingsSection,
    onRunDeepDiagnostic,
    onSelectPowerMode,
    onSetFanPreset,
    onToggleBatteryLimiter,
    onToggleMiniPill,
    onToggleMonitoringPause,
    onToggleUserPreset,
    presets,
    settings.appearanceMode,
    settings.windowTransparency,
  ]);

  const filtered = useMemo(() => {
    const q = normalizeSearch(query);
    if (!q) return commands;
    const tokens = q.split(/\s+/).filter(Boolean);
    return commands.filter((cmd) => {
      const hay = normalizeSearch(
        `${cmd.label} ${cmd.subtitle} ${cmd.group} ${cmd.keywords}`,
      );
      return tokens.every((t) => hay.includes(t));
    });
  }, [commands, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex((prev) =>
      filtered.length === 0 ? 0 : Math.min(prev, filtered.length - 1),
    );
  }, [filtered.length]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex]);

  if (!open) return null;

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    onClose();
    void cmd.onRun();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(filtered[selectedIndex]);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Buscador rápido de acciones"
      onKeyDown={handleKeyDown}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="km-modal-backdrop flex items-start justify-center px-6 pt-[clamp(4.5rem,11vh,8rem)]"
    >
      <div
        style={{
          background: "var(--km-glass-modal-bg)",
          backdropFilter: "var(--km-glass-blur-modal)",
          WebkitBackdropFilter: "var(--km-glass-blur-modal)",
          border: "1px solid var(--km-border)",
          boxShadow: "var(--km-shadow-modal)",
        }}
        className="flex w-full max-w-[580px] flex-col overflow-hidden rounded-[26px]"
      >
        <div className="flex items-center gap-3 border-b border-[var(--km-border-soft)] px-5 py-4">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="shrink-0 text-[var(--km-text-muted)]"
          >
            <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.75" />
            <path d="M20 20L16.35 16.35" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          </svg>

          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Buscar perfil, ventiladores, salud del PC o ajuste…"
            className="w-full bg-transparent text-[14.5px] text-[var(--km-text-primary)] placeholder:text-[var(--km-input-placeholder)]"
          />

          <kbd className="font-mono-num shrink-0 rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[10.5px] text-[var(--km-text-muted)]">
            Esc
          </kbd>
        </div>

        <div
          ref={listRef}
          className="matte-scroll flex max-h-[min(54vh,400px)] flex-col gap-1 overflow-y-auto p-2.5"
        >
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 py-10 text-center">
              <span className="text-[13.5px] text-[var(--km-text-strong)]">
                Sin resultados para «{query}»
              </span>
              <span className="text-[12px] text-[var(--km-text-muted)]">
                Prueba con «silencio», «ventiladores», «batería» o «salud»
              </span>
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const isSelected = idx === selectedIndex;
              const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
              const showHeader = cmd.group !== prevGroup;

              return (
                <div key={cmd.id} className="flex flex-col">
                  {showHeader ? (
                    <span className="px-3 pt-2 pb-1 text-[10.5px] font-semibold tracking-wider text-[var(--km-text-muted)] uppercase">
                      {cmd.group}
                    </span>
                  ) : null}

                  <button
                    type="button"
                    data-palette-index={idx}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => execute(cmd)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] px-3.5 py-2.5 text-left transition-colors ${
                      isSelected
                        ? "km-active-pill"
                        : "bg-transparent text-[var(--km-text-primary)] hover:bg-white/[0.07]"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium">
                        {cmd.label}
                      </div>
                      <div className="truncate text-[12px] text-[var(--km-text-secondary)]">
                        {cmd.subtitle}
                      </div>
                    </div>

                    {cmd.badge ? (
                      <span className="font-mono-num shrink-0 rounded-full bg-black/20 px-2.5 py-0.5 text-[10.5px] text-[var(--km-text-primary)]">
                        {cmd.badge}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--km-border-soft)] px-5 py-2.5 text-[11px] text-[var(--km-text-muted)]">
          <div className="font-mono-num flex items-center gap-3">
            <span>↑↓ mover</span>
            <span>↵ ejecutar</span>
            <span>Esc cerrar</span>
          </div>
          <span className="font-mono-num">{filtered.length} acciones</span>
        </div>
      </div>
    </div>
  );
}
