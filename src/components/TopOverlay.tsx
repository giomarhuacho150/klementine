import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useState, type MouseEvent } from "react";

interface TopOverlayProps {
  deviceSubtitle: string;
  updateAvailable?: boolean;
  settingsOpen: boolean;
  editLayoutMode: boolean;
  onToggleEditLayout: () => void;
  onOpenSettings: () => void;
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

export function TopOverlay({
  deviceSubtitle,
  updateAvailable = false,
  settingsOpen,
  editLayoutMode,
  onToggleEditLayout,
  onOpenSettings,
  onOpenCommandPalette,
}: TopOverlayProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  const syncMaximized = useCallback(async () => {
    const appWindow = getSafeWindow();
    if (!appWindow) return;
    try {
      setIsMaximized(await appWindow.isMaximized());
    } catch {
      // Ignorar fuera de Tauri
    }
  }, []);

  useEffect(() => {
    void syncMaximized();
    const appWindow = getSafeWindow();
    if (!appWindow) return;

    let unlistenResize: (() => void) | undefined;
    let unlistenRestored: (() => void) | undefined;

    void appWindow
      .onResized(() => {
        void syncMaximized();
      })
      .then((fn) => {
        unlistenResize = fn;
      })
      .catch(() => {});

    void listen("klementine://window-restored", () => {
      window.setTimeout(() => {
        void syncMaximized();
      }, 120);
    })
      .then((fn) => {
        unlistenRestored = fn;
      })
      .catch(() => {});

    return () => {
      unlistenResize?.();
      unlistenRestored?.();
    };
  }, [syncMaximized]);

  const handleToggleMaximize = useCallback(async () => {
    const appWindow = getSafeWindow();
    if (!appWindow) return;
    try {
      // Usa el comando nativo que desbloquea resizable/maximizable antes de alternar en KWin Wayland
      const nextMaximized = await invoke<boolean>("toggle_window_maximize");
      setIsMaximized(nextMaximized);
    } catch {
      try {
        await appWindow.setResizable(true);
        await appWindow.setMaximizable(true);
        if (await appWindow.isMaximized()) {
          await appWindow.unmaximize();
        } else {
          await appWindow.maximize();
        }
        setIsMaximized(await appWindow.isMaximized());
      } catch {
        // Ignorar
      }
    }
  }, []);

  const handleDragStart = (e: MouseEvent<HTMLElement>) => {
    const appWindow = getSafeWindow();
    if (!appWindow) return;
    if (e.buttons !== 1) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.detail === 2) {
      void handleToggleMaximize();
    } else {
      void appWindow.startDragging();
    }
  };

  const handleMinimize = () => {
    void getSafeWindow()?.minimize();
  };

  const handleClose = () => {
    void getSafeWindow()?.close();
  };

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleDragStart}
      className="pointer-events-auto relative z-30 flex shrink-0 items-start justify-between px-6 pt-5 pb-2"
    >
      {/* Izquierda: título limpio + subtítulo de hardware */}
      <div
        data-tauri-drag-region
        className="pointer-events-none flex min-w-0 flex-col gap-0.5 select-none"
        style={{ textShadow: "0 2px 18px rgba(0, 0, 0, 0.55)" }}
      >
        <h1 className="m-0 text-[21px] leading-tight font-semibold tracking-[-0.02em] text-white/95">
          Klementine
        </h1>
        <span className="truncate text-[12.5px] font-medium tracking-[0.01em] text-white/75">
          {deviceSubtitle}
        </span>
      </div>

      {/* Derecha: editar portada, búsqueda rápida (Ctrl+K), Ajustes y controles mínimos de ventana */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleEditLayout}
          aria-label="Editar portada"
          aria-pressed={editLayoutMode}
          title="Editar portada"
          className={`km-glass-btn flex h-9 w-9 cursor-pointer items-center justify-center rounded-full ${
            editLayoutMode ? "km-active-pill" : ""
          }`}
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
              y="3.5"
              width="7"
              height="7"
              rx="1.8"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <rect
              x="13.5"
              y="3.5"
              width="7"
              height="7"
              rx="1.8"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <rect
              x="3.5"
              y="13.5"
              width="7"
              height="7"
              rx="1.8"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <rect
              x="13.5"
              y="13.5"
              width="7"
              height="7"
              rx="1.8"
              stroke="currentColor"
              strokeWidth="1.75"
            />
          </svg>
        </button>

        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="Buscar acción rápida (Ctrl+K)"
          title="Buscar acción rápida (Ctrl+K)"
          className="km-glass-btn flex h-9 w-9 cursor-pointer items-center justify-center rounded-full"
        >
          <svg
            width="14.5"
            height="14.5"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="11"
              cy="11"
              r="7"
              stroke="currentColor"
              strokeWidth="1.8"
            />
            <path
              d="M20 20L16.35 16.35"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Abrir Ajustes (Ctrl+,)"
          aria-expanded={settingsOpen}
          title={
            updateAvailable
              ? "Ajustes (Ctrl+,) · Nueva versión disponible"
              : "Ajustes (Ctrl+,)"
          }
          className={`km-glass-btn relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-full ${
            settingsOpen ? "km-active-pill" : ""
          }`}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r="3.2"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {updateAvailable ? (
            <span
              aria-label="Nueva versión disponible"
              className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--km-accent)] ring-2 ring-black/40"
            />
          ) : null}
        </button>

        {/* Separador discreto + controles de ventana */}
        <div className="km-glass-pill ml-1 flex h-9 items-center gap-0.5 rounded-full px-1.5">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label="Minimizar ventana"
            title="Minimizar"
            className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
          >
            <svg width="12" height="12" viewBox="0 0 13 13" fill="none" aria-hidden="true">
              <path
                d="M2.5 8.5H10.5"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleMaximize()}
            aria-label={isMaximized ? "Restaurar ventana" : "Maximizar ventana"}
            title={isMaximized ? "Restaurar" : "Maximizar"}
            className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:bg-white/10 hover:text-[var(--km-text-primary)]"
          >
            {isMaximized ? (
              <svg width="12" height="12" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                <rect
                  x="2.2"
                  y="3.8"
                  width="6.8"
                  height="6.8"
                  rx="1.2"
                  stroke="currentColor"
                  strokeWidth="1.25"
                />
                <path
                  d="M4.5 3.8V2.9C4.5 2.4 4.9 2 5.4 2H10.1C10.6 2 11 2.4 11 2.9V7.6C11 8.1 10.6 8.5 10.1 8.5H9.1"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 13 13" fill="none" aria-hidden="true">
                <rect
                  x="2.5"
                  y="2.5"
                  width="8"
                  height="8"
                  rx="1.4"
                  stroke="currentColor"
                  strokeWidth="1.25"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={handleClose}
            aria-label="Cerrar Klementine"
            title="Cerrar"
            className="matte-press-sm flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--km-text-secondary)] transition-colors hover:bg-[var(--km-danger-soft)] hover:text-[var(--km-danger)]"
          >
            <svg width="12" height="12" viewBox="0 0 13 13" fill="none" aria-hidden="true">
              <path
                d="M3 3L10 10M10 3L3 10"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
