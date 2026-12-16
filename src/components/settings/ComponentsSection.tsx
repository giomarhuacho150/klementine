import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type {
  ComponentActionResult,
  ComponentItem,
  ComponentsOverview,
  HardwareState,
  SystemProfile,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";

interface ComponentsSectionProps {
  onSyncHardwareState: (hw: HardwareState) => void;
  onSyncProfile: (profile: SystemProfile) => void;
  onHardwareNotice: (message: string | null) => void;
}

const VISIBLE_COMPONENT_IDS = new Set([
  "hardware_helper",
  "linuwu_sense",
  "screen_recorder",
]);

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function copyCmd(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback
  }
  return false;
}

function formatComponentName(item: ComponentItem): string {
  if (item.id === "hardware_helper") return "Permisos del sistema";
  if (item.id === "linuwu_sense") return "Controlador de ventiladores";
  if (item.id === "screen_recorder") return "Grabación de pantalla";
  return item.name;
}

export function ComponentsSection({
  onSyncHardwareState,
  onSyncProfile,
  onHardwareNotice,
}: ComponentsSectionProps) {
  const [overview, setOverview] = useState<ComponentsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadComponents = useCallback(async () => {
    setLoading(true);
    try {
      if (isInTauri()) {
        const data = await invoke<ComponentsOverview>("get_components_status");
        setOverview(data);
      } else {
        setOverview(null);
      }
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    } finally {
      setLoading(false);
    }
  }, [onHardwareNotice]);

  useEffect(() => {
    void loadComponents();
  }, [loadComponents]);

  const handleRunAction = async (item: ComponentItem) => {
    if (!item.actionKind || busyId) return;

    if (item.actionKind === "open_url" && item.actionUrl) {
      try {
        if (isInTauri()) {
          await invoke("open_external_url", { url: item.actionUrl });
        } else {
          window.open(item.actionUrl, "_blank", "noopener,noreferrer");
        }
      } catch (err) {
        onHardwareNotice(formatInvokeError(err));
      }
      return;
    }

    const commandMap: Record<string, string> = {
      install_helper: "install_hardware_helper",
      install_linuwu: "install_linuwu_sense",
      install_recorder: "install_screen_recorder_stack",
    };

    const cmd = commandMap[item.actionKind];
    if (!cmd) return;

    setBusyId(item.id);
    try {
      const result = await invoke<ComponentActionResult>(cmd);
      setOverview(result.overview);
      onSyncHardwareState(result.hardware);
      onSyncProfile(result.profile);
      onHardwareNotice(result.message);
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const visibleItems = (overview?.components ?? []).filter((item) =>
    VISIBLE_COMPONENT_IDS.has(item.id),
  );

  return (
    <div className="km-glass-card flex flex-col p-5">
      {/* Cabecera integrada discreta */}
      <div className="flex items-center justify-between gap-3 pb-3">
        <h3 className="m-0 text-[15px] font-semibold text-[var(--km-text-heading)]">
          Módulos
        </h3>

        <button
          type="button"
          disabled={loading || Boolean(busyId)}
          onClick={() => void loadComponents()}
          title="Comprobar de nuevo"
          aria-label="Actualizar estado de componentes"
          className="matte-press-sm flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--km-border)] bg-white/[0.06] px-3 text-[12px] font-medium text-[var(--km-text-secondary)] hover:bg-white/[0.12] hover:text-[var(--km-text-primary)] disabled:opacity-50"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className={loading ? "km-spin" : ""}
          >
            <path
              d="M21 12a9 9 0 1 1-2.64-6.36"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M21 4v5h-5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>Actualizar</span>
        </button>
      </div>

      {/* Lista compacta de 3 filas */}
      {loading && !overview ? (
        <div className="border-t border-[var(--km-divider)] py-6 text-center text-[12.5px] text-[var(--km-text-secondary)]">
          Comprobando componentes…
        </div>
      ) : !overview ? (
        <div className="border-t border-[var(--km-divider)] py-6 text-center text-[12.5px] text-[var(--km-text-secondary)]">
          Disponible únicamente en la aplicación de escritorio.
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-[var(--km-divider)] border-t border-[var(--km-divider)]">
          {visibleItems.map((item) => {
            const isBusy = busyId === item.id;
            const badgeStyle =
              item.status === "installed"
                ? "km-active-pill"
                : item.status === "action_required"
                  ? "border border-amber-400/35 bg-amber-400/12 text-[var(--km-thermal-warm)]"
                  : "border border-[var(--km-border)] bg-white/[0.05] text-[var(--km-text-muted)]";

            return (
              <div key={item.id} className="flex flex-col gap-2 py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="truncate text-[13.5px] font-medium text-[var(--km-text-heading)]">
                      {formatComponentName(item)}
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badgeStyle}`}
                    >
                      {item.statusLabel}
                    </span>
                  </div>

                  {item.actionLabel && item.actionKind ? (
                    <button
                      type="button"
                      disabled={Boolean(busyId)}
                      onClick={() => void handleRunAction(item)}
                      className="km-active-pill matte-press-sm shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
                    >
                      {isBusy ? "Aplicando…" : item.actionLabel}
                    </button>
                  ) : null}
                </div>

                {item.status !== "installed" && item.guidanceCommand ? (
                  <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--km-border-soft)] bg-black/25 px-3 py-1.5">
                    <code className="font-mono-num min-w-0 flex-1 overflow-x-auto text-[11px] text-[var(--km-text-secondary)]">
                      {item.guidanceCommand}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyCmd(item.guidanceCommand!)) {
                          setCopiedId(item.id);
                          window.setTimeout(() => setCopiedId(null), 2000);
                        }
                      }}
                      className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-[var(--km-text-primary)] hover:bg-white/15"
                    >
                      {copiedId === item.id ? "Copiado" : "Copiar"}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
