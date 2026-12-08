import { useEffect, useMemo, useRef, useState } from "react";
import { formatPresetSummary, isPresetActive } from "../hooks/useUserPresets";
import type {
    AppearanceMode,
    AppSettings,
    CpuLimitMode,
    NavTab,
    SystemMetrics,
    SystemProfile,
    UserPreset,
    WindowTransparency,
} from "../types/system";

interface CommandPaletteProps {
    open: boolean;
    activeTab: NavTab;
    settings: AppSettings;
    metrics: SystemMetrics;
    profile: SystemProfile | null;
    presets: UserPreset[];
    miniPillMode: boolean;
    monitoringPaused: boolean;
    onClose: () => void;
    onSelectTab: (tab: NavTab) => void;
    onRunDeepDiagnostic: () => void;
    onCheckForUpdates: () => void;
    onOpenComponents: () => void;
    onToggleMiniPill: () => void;
    onToggleMonitoringPause: () => void;
    onSetCpuLimit: (mode: Exclude<CpuLimitMode, "custom">) => Promise<void>;
    onSetFanPreset: (mode: "auto" | "breeze" | "turbo") => Promise<void>;
    onToggleBatteryLimiter: () => Promise<void>;
    onApplyUserPreset: (preset: UserPreset) => Promise<void>;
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
    shortcut?: string;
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
    activeTab,
    settings,
    metrics,
    profile,
    presets,
    miniPillMode,
    monitoringPaused,
    onClose,
    onSelectTab,
    onRunDeepDiagnostic,
    onCheckForUpdates,
    onOpenComponents,
    onToggleMiniPill,
    onToggleMonitoringPause,
    onSetCpuLimit,
    onSetFanPreset,
    onToggleBatteryLimiter,
    onApplyUserPreset,
    onChangeAppearanceMode,
    onChangeWindowTransparency,
}: CommandPaletteProps) {
    const [query, setQuery] = useState("");
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const listRef = useRef<HTMLDivElement | null>(null);

    const canControlFans = profile?.capabilities.fanControl ?? metrics.hardware.nitroSenseAvailable;
    const canBatteryLimit = profile?.capabilities.batteryLimiter ?? metrics.hardware.nitroSenseAvailable;

    const commands = useMemo<PaletteCommand[]>(() => {
        const items: PaletteCommand[] = [
            // Ventana y segundo plano
            {
                id: "action-mini-pill",
                group: "Ventana y segundo plano",
                label: miniPillMode ? "Salir de Modo Mini-Píldora" : "Activar Modo Mini-Píldora",
                subtitle: "Cápsula flotante compacta siempre visible con CPU, GPU y perfil",
                keywords: "mini pildora flotante compacto ventana pip always on top",
                active: miniPillMode,
                badge: miniPillMode ? "Activo" : undefined,
                onRun: () => onToggleMiniPill(),
            },
            {
                id: "action-toggle-pause",
                group: "Ventana y segundo plano",
                label: monitoringPaused ? "Reanudar monitoreo en vivo" : "Pausar monitoreo en vivo",
                subtitle: monitoringPaused
                    ? "Reactiva la lectura periódica de sensores inmediatamente"
                    : "Detiene el muestreo de sensores para consumo mínimo",
                keywords: "pausar reanudar monitoreo sensores segundo plano tray",
                active: monitoringPaused,
                badge: monitoringPaused ? "En pausa" : "En vivo",
                onRun: () => onToggleMonitoringPause(),
            },

            // Diagnóstico y actualizaciones
            {
                id: "action-deep-diagnostic",
                group: "Diagnóstico y sistema",
                label: "Ejecutar diagnóstico profundo",
                subtitle: "Revisa temperatura, ventiladores, batería, memoria y gráfica en pocos segundos",
                keywords: "diagnostico profundo test salud auditoria analizar consejos",
                badge: "Local · 3 muestras",
                onRun: () => onRunDeepDiagnostic(),
            },
            {
                id: "action-check-updates",
                group: "Diagnóstico y sistema",
                label: "Buscar actualizaciones de Klementine",
                subtitle: "Abre Ajustes → Actualizaciones y comprueba si hay una nueva versión disponible",
                keywords: "actualizar actualizaciones version release github buscar",
                onRun: () => onCheckForUpdates(),
            },
            {
                id: "action-open-components",
                group: "Diagnóstico y sistema",
                label: "Abrir Centro de Componentes",
                subtitle:
                    "Activa control de hardware, driver linuwu_sense, grabación de pantalla y utilidades en 1 clic",
                keywords: "componentes mini market helper polkit linuwu_sense ffmpeg gpu-screen-recorder instalar",
                onRun: () => onOpenComponents(),
            },

            // Presets rápidos de usuario
            ...presets.map(preset => ({
                id: `preset-${preset.id}`,
                group: "Presets rápidos",
                label: `Preset: ${preset.name}`,
                subtitle: formatPresetSummary(preset),
                keywords: `preset perfil rapido ${preset.name} ${formatPresetSummary(preset)}`,
                active: isPresetActive(preset, metrics.hardware),
                badge: isPresetActive(preset, metrics.hardware) ? "Activo" : undefined,
                onRun: () => onApplyUserPreset(preset),
            })),

            // Navegación (6 vistas)
            ...(
                [
                    ["Portada", "Panel principal, tus fotos y controles rápidos", "Alt+1"],
                    ["Ventiladores", "Velocidad en vivo y control manual", "Alt+2"],
                    ["CPU", "Núcleos potentes y de ahorro, modo de potencia y apps", "Alt+3"],
                    ["GPU", "Gráfica dedicada, ahorro de energía y memoria de vídeo", "Alt+4"],
                    ["Consejos", "Diagnóstico de salud y guía esencial", "Alt+5"],
                    ["Ajustes", "Personalizar, componentes, actualizaciones y comunidad", "Alt+6"],
                ] as [NavTab, string, string][]
            ).map(([tab, subtitle, shortcut]) => ({
                id: `nav-${tab.toLowerCase()}`,
                group: "Navegación",
                label: `Ir a ${tab}`,
                subtitle,
                keywords: `vista pestana navegar ir ${tab} ${subtitle}`,
                shortcut,
                active: activeTab === tab,
                badge: activeTab === tab ? "Actual" : undefined,
                onRun: () => onSelectTab(tab),
            })),

            // Perfiles de CPU
            {
                id: "cpu-eco",
                group: "Procesador (CPU)",
                label: "CPU: Eco (50% sin Turbo)",
                subtitle: "Máximo silencio, menor calor y mayor autonomía",
                keywords: "cpu perfil eco silencio ahorro bateria 50",
                active: metrics.hardware.cpuLimitMode === "eco",
                badge: metrics.hardware.cpuLimitMode === "eco" ? "Activo" : undefined,
                onRun: () => onSetCpuLimit("eco"),
            },
            {
                id: "cpu-gaming",
                group: "Procesador (CPU)",
                label: "CPU: Gaming 90%",
                subtitle: "Equilibrio óptimo entre rendimiento sostenido y bajas temperaturas",
                keywords: "cpu perfil gaming equilibrado 90 juego",
                active: metrics.hardware.cpuLimitMode === "gaming",
                badge: metrics.hardware.cpuLimitMode === "gaming" ? "Activo" : undefined,
                onRun: () => onSetCpuLimit("gaming"),
            },
            {
                id: "cpu-turbo",
                group: "Procesador (CPU)",
                label: "CPU: Turbo 100%",
                subtitle: "Potencia máxima liberada para compilación o renderizado",
                keywords: "cpu perfil turbo maximo 100 rendimiento",
                active: metrics.hardware.cpuLimitMode === "turbo",
                badge: metrics.hardware.cpuLimitMode === "turbo" ? "Activo" : undefined,
                onRun: () => onSetCpuLimit("turbo"),
            },
        ];

        // Ventiladores
        if (canControlFans) {
            items.push(
                {
                    id: "fan-auto",
                    group: "Ventiladores",
                    label: "Ventiladores: Auto",
                    subtitle: "Curva inteligente gestionada automáticamente según temperatura",
                    keywords: "ventiladores fans auto automatico silencio",
                    active: metrics.hardware.fanMode === "auto",
                    badge: metrics.hardware.fanMode === "auto" ? "Activo" : undefined,
                    onRun: () => onSetFanPreset("auto"),
                },
                {
                    id: "fan-breeze",
                    group: "Ventiladores",
                    label: "Ventiladores: Brisa 50%",
                    subtitle: "Flujo constante moderado al 50% en ambas turbinas",
                    keywords: "ventiladores fans brisa 50 medio",
                    active: metrics.hardware.fanMode === "breeze",
                    badge: metrics.hardware.fanMode === "breeze" ? "Activo" : undefined,
                    onRun: () => onSetFanPreset("breeze"),
                },
                {
                    id: "fan-max",
                    group: "Ventiladores",
                    label: "Ventiladores: Max Fan (100%)",
                    subtitle: "Enfriamiento máximo inmediato al 100% en CPU y GPU",
                    keywords: "ventiladores fans max turbo 100 enfriar",
                    active: metrics.hardware.maxFan,
                    badge: metrics.hardware.maxFan ? "Activo" : undefined,
                    onRun: () => onSetFanPreset("turbo"),
                },
            );
        }

        // Batería 80%
        if (canBatteryLimit) {
            items.push({
                id: "battery-80-toggle",
                group: "Batería",
                label: metrics.hardware.batteryLimiter
                    ? "Desactivar límite de batería 80%"
                    : "Activar límite de batería 80%",
                subtitle: metrics.hardware.batteryLimiter
                    ? "Permitir carga completa al 100% (actualmente protegido al 80%)"
                    : "Proteger la vida útil de las celdas limitando la carga al 80%",
                keywords: "bateria limite 80 carga proteger salud activar desactivar",
                active: metrics.hardware.batteryLimiter,
                badge: metrics.hardware.batteryLimiter ? "80% ON" : "OFF",
                onRun: () => onToggleBatteryLimiter(),
            });
        }

        // Apariencia y Estilo de fondo
        items.push(
            {
                id: "theme-dark",
                group: "Apariencia",
                label: "Apariencia: Carbón mate",
                subtitle: "Paleta oscura neutra de alto confort visual",
                keywords: "apariencia tema oscuro carbon mate dark",
                active: settings.appearanceMode === "dark",
                badge: settings.appearanceMode === "dark" ? "Activo" : undefined,
                onRun: () => onChangeAppearanceMode("dark"),
            },
            {
                id: "theme-light",
                group: "Apariencia",
                label: "Apariencia: Claro mate",
                subtitle: "Paleta alabastro clara de alto contraste",
                keywords: "apariencia tema claro alabastro mate light",
                active: settings.appearanceMode === "light",
                badge: settings.appearanceMode === "light" ? "Activo" : undefined,
                onRun: () => onChangeAppearanceMode("light"),
            },
            {
                id: "theme-adaptive",
                group: "Apariencia",
                label: "Apariencia: Adaptativo",
                subtitle: "Acentos cromáticos dinámicos extraídos de la foto de Portada",
                keywords: "apariencia tema adaptativo color dinamico foto",
                active: settings.appearanceMode === "adaptive",
                badge: settings.appearanceMode === "adaptive" ? "Activo" : undefined,
                onRun: () => onChangeAppearanceMode("adaptive"),
            },
            {
                id: "backdrop-solid",
                group: "Estilo de fondo",
                label: "Fondo: Sólido",
                subtitle: "Superficie mate opaca limpia sin desenfoque ambiental",
                keywords: "fondo estilo solido opaco",
                active: settings.windowTransparency === "solid",
                badge: settings.windowTransparency === "solid" ? "Activo" : undefined,
                onRun: () => onChangeWindowTransparency("solid"),
            },
            {
                id: "backdrop-ambient",
                group: "Estilo de fondo",
                label: "Fondo: Cristal ambiental",
                subtitle: "Foto de Portada ultra-desenfocada y oscurecida tras las tarjetas",
                keywords: "fondo estilo cristal ambiental blur vidrio",
                active: settings.windowTransparency === "ambient",
                badge: settings.windowTransparency === "ambient" ? "Activo" : undefined,
                onRun: () => onChangeWindowTransparency("ambient"),
            },
        );

        return items;
    }, [
        activeTab,
        canBatteryLimit,
        canControlFans,
        metrics.hardware,
        miniPillMode,
        monitoringPaused,
        onApplyUserPreset,
        onChangeAppearanceMode,
        onChangeWindowTransparency,
        onCheckForUpdates,
        onOpenComponents,
        onRunDeepDiagnostic,
        onSelectTab,
        onSetCpuLimit,
        onSetFanPreset,
        onToggleBatteryLimiter,
        onToggleMiniPill,
        onToggleMonitoringPause,
        presets,
        settings.appearanceMode,
        settings.windowTransparency,
    ]);

    const filtered = useMemo(() => {
        const q = normalizeSearch(query);
        if (!q) return commands;
        const tokens = q.split(/\s+/).filter(Boolean);
        return commands.filter(cmd => {
            const haystack = normalizeSearch(`${cmd.label} ${cmd.subtitle} ${cmd.group} ${cmd.keywords}`);
            return tokens.every(t => haystack.includes(t));
        });
    }, [commands, query]);

    useEffect(() => {
        if (open) {
            setQuery("");
            setSelectedIndex(0);
            window.requestAnimationFrame(() => {
                inputRef.current?.focus();
            });
        }
    }, [open]);

    useEffect(() => {
        setSelectedIndex(prev => {
            if (filtered.length === 0) return 0;
            return Math.min(prev, filtered.length - 1);
        });
    }, [filtered.length]);

    useEffect(() => {
        if (!open) return;
        const container = listRef.current;
        if (!container) return;
        const activeEl = container.querySelector<HTMLElement>(`[data-palette-index="${selectedIndex}"]`);
        activeEl?.scrollIntoView({ block: "nearest" });
    }, [open, selectedIndex]);

    if (!open) return null;

    const executeCommand = (cmd: PaletteCommand | undefined) => {
        if (!cmd) return;
        onClose();
        void cmd.onRun();
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
        }
        if (e.key === "ArrowDown") {
            e.preventDefault();
            if (filtered.length > 0) {
                setSelectedIndex(prev => (prev + 1) % filtered.length);
            }
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            if (filtered.length > 0) {
                setSelectedIndex(prev => (prev - 1 + filtered.length) % filtered.length);
            }
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            executeCommand(filtered[selectedIndex]);
        }
    };

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Paleta de comandos rápida"
            onKeyDown={handleKeyDown}
            onMouseDown={e => {
                if (e.target === e.currentTarget) {
                    onClose();
                }
            }}
            style={{ backgroundColor: "var(--km-overlay-scrim)" }}
            className="animate-overlay-in fixed inset-0 z-50 flex items-start justify-center px-6 pt-[clamp(4.5rem,11vh,8.5rem)] backdrop-blur-[4px]"
        >
            <div
                style={{
                    backgroundColor: "var(--km-overlay-card)",
                    border: "1px solid var(--km-border-hover)",
                    boxShadow: "var(--km-overlay-shadow)",
                }}
                className="matte-modal flex w-full max-w-[620px] flex-col overflow-hidden rounded-[26px]"
            >
                {/* Barra de búsqueda */}
                <div
                    style={{ borderBottom: "1px solid var(--km-divider)" }}
                    className="flex items-center gap-3 px-5 py-4"
                >
                    <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                        className="shrink-0 text-[var(--km-text-muted)]"
                    >
                        <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.65" />
                        <path d="M20 20L16.35 16.35" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
                    </svg>

                    <input
                        ref={inputRef}
                        type="text"
                        value={query}
                        onChange={e => {
                            setQuery(e.target.value);
                            setSelectedIndex(0);
                        }}
                        placeholder="Buscar vista, perfil CPU, ventiladores, apariencia o diagnóstico…"
                        className="w-full bg-transparent text-[clamp(13px,0.96vw,15px)] font-normal text-[var(--km-text-primary)] placeholder:text-[var(--km-input-placeholder)]"
                    />

                    <kbd className="font-mono-num shrink-0 rounded-full bg-[var(--km-surface-subtle)] px-2.5 py-0.5 text-[10.5px] text-[var(--km-text-muted)]">
                        ESC
                    </kbd>
                </div>

                {/* Lista de acciones */}
                <div
                    ref={listRef}
                    className="matte-scroll flex max-h-[min(56vh,430px)] flex-col gap-1 overflow-y-auto p-2.5"
                >
                    {filtered.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-1 py-10 text-center">
                            <span className="text-[13.5px] text-[var(--km-text-strong)]">
                                Sin coincidencias para «{query}»
                            </span>
                            <span className="text-[12px] text-[var(--km-text-muted)]">
                                Prueba con «diagnóstico», «gaming», «auto», «batería» o «adaptativo»
                            </span>
                        </div>
                    ) : (
                        filtered.map((cmd, idx) => {
                            const isSelected = idx === selectedIndex;
                            const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
                            const showGroupHeader = cmd.group !== prevGroup;

                            return (
                                <div key={cmd.id} className="flex flex-col">
                                    {showGroupHeader ? (
                                        <span className="px-3 pt-2 pb-1 text-[10.5px] font-medium tracking-wider text-[var(--km-text-faint)] uppercase">
                                            {cmd.group}
                                        </span>
                                    ) : null}

                                    <button
                                        type="button"
                                        data-palette-index={idx}
                                        onMouseEnter={() => setSelectedIndex(idx)}
                                        onClick={() => executeCommand(cmd)}
                                        className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-[16px] px-3.5 py-2.5 text-left transition-colors duration-150 ${
                                            isSelected
                                                ? "bg-[var(--km-accent)] text-[var(--km-accent-fg)]"
                                                : "bg-transparent text-[var(--km-text-primary)] hover:bg-[var(--km-surface-subtle)]"
                                        }`}
                                    >
                                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span className="truncate text-[14.5px] font-medium">{cmd.label}</span>
                                            <span
                                                className={`truncate text-[13px] ${
                                                    isSelected ? "opacity-85" : "text-[var(--km-text-secondary)]"
                                                }`}
                                            >
                                                {cmd.subtitle}
                                            </span>
                                        </div>

                                        <div className="flex shrink-0 items-center gap-2">
                                            {cmd.badge ? (
                                                <span
                                                    className={`font-mono-num rounded-full px-2.5 py-0.5 text-[10.5px] ${
                                                        isSelected
                                                            ? "bg-black/15 text-current"
                                                            : cmd.active
                                                              ? "bg-[var(--km-surface-elevated)] text-[var(--km-text-strong)]"
                                                              : "bg-[var(--km-surface-subtle)] text-[var(--km-text-muted)]"
                                                    }`}
                                                >
                                                    {cmd.badge}
                                                </span>
                                            ) : null}
                                            {cmd.shortcut ? (
                                                <span
                                                    className={`font-mono-num text-[10.5px] ${
                                                        isSelected ? "opacity-75" : "text-[var(--km-text-faint)]"
                                                    }`}
                                                >
                                                    {cmd.shortcut}
                                                </span>
                                            ) : null}
                                        </div>
                                    </button>
                                </div>
                            );
                        })
                    )}
                </div>

                {/* Pie discreto con leyenda de teclado */}
                <div
                    style={{ borderTop: "1px solid var(--km-divider)" }}
                    className="flex items-center justify-between gap-3 px-5 py-2.5 text-[11px] text-[var(--km-text-faint)]"
                >
                    <div className="font-mono-num flex items-center gap-3">
                        <span>↑↓ navegar</span>
                        <span>↵ ejecutar</span>
                        <span>Esc cerrar</span>
                    </div>
                    <span className="font-mono-num">{filtered.length} acciones</span>
                </div>
            </div>
        </div>
    );
}
