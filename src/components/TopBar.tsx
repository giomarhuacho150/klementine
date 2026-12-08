import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { NavTab } from "../types/system";

const NAV_ITEMS: NavTab[] = ["Portada", "Ventiladores", "CPU", "GPU", "Consejos", "Ajustes"];

interface TopBarProps {
    activeTab: NavTab;
    updateAvailable?: boolean;
    onSelectTab: (tab: NavTab) => void;
    onOpenCommandPalette: () => void;
}

function getSafeWindow() {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
        return null;
    }
    try {
        return getCurrentWindow();
    } catch {
        return null;
    }
}

export function TopBar({ activeTab, updateAvailable = false, onSelectTab, onOpenCommandPalette }: TopBarProps) {
    const navRef = useRef<HTMLElement | null>(null);
    const tabRefs = useRef<Record<NavTab, HTMLButtonElement | null>>({
        Portada: null,
        Ventiladores: null,
        CPU: null,
        GPU: null,
        Consejos: null,
        Ajustes: null,
    });

    const [isMaximized, setIsMaximized] = useState(false);

    const [indicator, setIndicator] = useState<{
        left: number;
        width: number;
        ready: boolean;
    }>({
        left: 4,
        width: 88,
        ready: false,
    });

    const updateIndicator = useCallback(() => {
        const el = tabRefs.current[activeTab];
        if (!el) return;
        setIndicator({
            left: el.offsetLeft,
            width: el.offsetWidth,
            ready: true,
        });
    }, [activeTab, updateAvailable]);

    useLayoutEffect(() => {
        updateIndicator();
    }, [updateIndicator]);

    useEffect(() => {
        window.addEventListener("resize", updateIndicator);
        if ("fonts" in document) {
            void document.fonts.ready.then(updateIndicator);
        }

        let ro: ResizeObserver | undefined;
        if (navRef.current && typeof ResizeObserver !== "undefined") {
            ro = new ResizeObserver(() => {
                updateIndicator();
            });
            ro.observe(navRef.current);
        }

        const appWindow = getSafeWindow();
        const syncMaximized = async () => {
            if (!appWindow) return;
            try {
                setIsMaximized(await appWindow.isMaximized());
            } catch {
                // Ignore outside Tauri runtime
            }
        };
        void syncMaximized();

        let unlistenResize: (() => void) | undefined;
        if (appWindow) {
            void appWindow
                .onResized(() => {
                    void syncMaximized();
                })
                .then(fn => {
                    unlistenResize = fn;
                })
                .catch(() => {});
        }

        return () => {
            window.removeEventListener("resize", updateIndicator);
            ro?.disconnect();
            unlistenResize?.();
        };
    }, [updateIndicator]);

    const handleDragStart = (e: MouseEvent<HTMLElement>) => {
        const appWindow = getSafeWindow();
        if (!appWindow) return;
        if (e.buttons === 1 && e.target === e.currentTarget) {
            if (e.detail === 2) {
                void handleToggleMaximize();
            } else {
                void appWindow.startDragging();
            }
        }
    };

    const handleMinimize = () => {
        void getSafeWindow()?.minimize();
    };

    const handleToggleMaximize = async () => {
        const appWindow = getSafeWindow();
        if (!appWindow) return;
        try {
            if (await appWindow.isMaximized()) {
                await appWindow.unmaximize();
            } else {
                await appWindow.maximize();
            }
            setIsMaximized(await appWindow.isMaximized());
        } catch {
            // Ignore
        }
    };

    const handleClose = () => {
        void getSafeWindow()?.close();
    };

    return (
        <header
            data-tauri-drag-region
            onMouseDown={handleDragStart}
            className="relative z-30 flex h-[clamp(3.6rem,6vh,4.6rem)] shrink-0 items-center justify-center px-[clamp(1.25rem,2.4vw,2.75rem)] pt-2.5"
        >
            {/* Botón circular minimalista de búsqueda rápida (Ctrl+K) coherente con controles de ventana */}
            <div className="absolute top-1/2 left-[clamp(1.35rem,2.5vw,2.5rem)] flex -translate-y-1/2 items-center pt-2.5">
                <button
                    type="button"
                    onClick={onOpenCommandPalette}
                    aria-label="Buscar acción rápida (Ctrl+K)"
                    title="Buscar acción rápida (Ctrl+K)"
                    style={{
                        border: "1px solid var(--km-nav-border)",
                        backgroundColor: "var(--km-nav-bg)",
                    }}
                    className="matte-press-sm flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-full text-[var(--km-text-muted)] backdrop-blur-md transition-colors hover:text-[var(--km-text-primary)]"
                >
                    <svg
                        width="13.5"
                        height="13.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                        className="shrink-0"
                    >
                        <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="1.75" />
                        <path d="M20 20L16.35 16.35" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
                    </svg>
                </button>
            </div>

            {/* Isla superior translúcida con 6 pestañas y resplandor animado */}
            <nav
                ref={navRef}
                aria-label="Navegación principal"
                style={{
                    border: "1px solid var(--km-nav-border)",
                    backgroundColor: "var(--km-nav-bg)",
                    boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 10px 28px -14px rgba(0, 0, 0, 0.45)",
                }}
                className="relative flex items-center overflow-hidden rounded-full p-1 backdrop-blur-xl transition-[background-color,border-color] duration-300"
            >
                {/* Halo difuso interno que se funde hacia las pestañas vecinas */}
                <span
                    aria-hidden="true"
                    style={{
                        left: 0,
                        width: `${indicator.width + 150}px`,
                        transform: `translate3d(${indicator.left - 75}px, -50%, 0)`,
                        background: "var(--km-nav-halo)",
                        transition: indicator.ready
                            ? "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), width 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease"
                            : "none",
                    }}
                    className="pointer-events-none absolute top-1/2 h-20 rounded-full blur-xl will-change-transform"
                />

                {/* Píldora activa deslizante (GPU-composited con transform + width) */}
                <span
                    aria-hidden="true"
                    style={{
                        left: 0,
                        width: `${indicator.width}px`,
                        transform: `translate3d(${indicator.left}px, 0, 0)`,
                        boxShadow: "var(--km-nav-pill-shadow)",
                        transition: indicator.ready
                            ? "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), width 280ms cubic-bezier(0.22, 1, 0.36, 1), background-color 260ms ease, box-shadow 260ms ease"
                            : "none",
                    }}
                    className="km-active-satin pointer-events-none absolute top-1 bottom-1 rounded-full will-change-transform"
                />

                {NAV_ITEMS.map(item => {
                    const isActive = item === activeTab;
                    const showUpdateDot = item === "Ajustes" && updateAvailable;
                    return (
                        <button
                            key={item}
                            ref={node => {
                                tabRefs.current[item] = node;
                            }}
                            type="button"
                            onClick={() => onSelectTab(item)}
                            aria-current={isActive ? "page" : undefined}
                            title={showUpdateDot ? "Ajustes · Nueva actualización disponible" : undefined}
                            className={`matte-press relative z-10 flex cursor-pointer items-center gap-1.5 rounded-full bg-transparent px-[clamp(14px,1.25vw,22px)] py-[clamp(6.5px,0.7vh,9px)] text-[clamp(13px,0.94vw,14.75px)] ${
                                isActive
                                    ? "font-medium text-[var(--km-text-primary)]"
                                    : "font-normal text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
                            }`}
                        >
                            <span>{item}</span>
                            {showUpdateDot ? (
                                <span
                                    aria-label="Nueva versión disponible"
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                        isActive ? "bg-[var(--km-accent-fg)]" : "bg-[var(--km-accent)]"
                                    }`}
                                />
                            ) : null}
                        </button>
                    );
                })}
            </nav>

            {/* Controles de ventana */}
            <div className="absolute top-1/2 right-[clamp(1.35rem,2.5vw,2.5rem)] flex -translate-y-1/2 items-center gap-2.5 pt-2.5">
                <button
                    type="button"
                    onClick={handleMinimize}
                    aria-label="Minimizar ventana"
                    title="Minimizar"
                    className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center bg-transparent text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                >
                    <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                        <path d="M2 10H11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                    </svg>
                </button>

                <button
                    type="button"
                    onClick={() => void handleToggleMaximize()}
                    aria-label={isMaximized ? "Restaurar ventana" : "Maximizar ventana"}
                    title={isMaximized ? "Restaurar" : "Maximizar"}
                    className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center bg-transparent text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                >
                    {isMaximized ? (
                        <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                            <rect
                                x="2.2"
                                y="3.8"
                                width="7"
                                height="7"
                                rx="1.1"
                                stroke="currentColor"
                                strokeWidth="1.2"
                            />
                            <path
                                d="M4.4 3.8V2.8C4.4 2.36 4.76 2 5.2 2H10.2C10.64 2 11 2.36 11 2.8V7.8C11 8.24 10.64 8.6 10.2 8.6H9.2"
                                stroke="currentColor"
                                strokeWidth="1.2"
                                strokeLinecap="round"
                            />
                        </svg>
                    ) : (
                        <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                            <rect
                                x="2.5"
                                y="2.5"
                                width="8"
                                height="8"
                                rx="1.25"
                                stroke="currentColor"
                                strokeWidth="1.2"
                            />
                        </svg>
                    )}
                </button>

                <button
                    type="button"
                    onClick={handleClose}
                    aria-label="Cerrar aplicación"
                    title="Cerrar"
                    className="matte-press-sm flex h-6 w-6 cursor-pointer items-center justify-center bg-transparent text-[var(--km-text-muted)] hover:text-[var(--km-text-primary)]"
                >
                    <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                        <path
                            d="M2.75 2.75L10.25 10.25M10.25 2.75L2.75 10.25"
                            stroke="currentColor"
                            strokeWidth="1.2"
                            strokeLinecap="round"
                        />
                    </svg>
                </button>
            </div>
        </header>
    );
}
