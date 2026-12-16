import { invoke } from "@tauri-apps/api/core";
import { APP_VERSION, PROJECT_LINKS } from "../../config/appLinks";
import type {
  SystemProfile,
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
} from "../../types/system";
import { formatInvokeError } from "../../utils/errors";
import { MarkdownView } from "../ui/MarkdownView";

interface UpdatesSectionProps {
  profile: SystemProfile | null;
  updateInfo: UpdateCheckResult | null;
  checkingUpdates: boolean;
  installingUpdate: boolean;
  updateProgress: UpdateProgressEvent | null;
  installResult: UpdateInstallResult | null;
  installError: string | null;
  onCheckForUpdates: (manual?: boolean) => Promise<void>;
  onInstallUpdate: () => Promise<void>;
  onRestartApp: () => Promise<void>;
  onHardwareNotice: (message: string | null) => void;
}

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function UpdatesSection({
  profile,
  updateInfo,
  checkingUpdates,
  installingUpdate,
  updateProgress,
  installResult,
  installError,
  onCheckForUpdates,
  onInstallUpdate,
  onRestartApp,
  onHardwareNotice,
}: UpdatesSectionProps) {
  const currentVersion = profile?.appVersion || APP_VERSION;

  const openUrl = async (url: string) => {
    try {
      if (isInTauri()) {
        await invoke("open_external_url", { url });
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      onHardwareNotice(formatInvokeError(err));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Tarjeta principal de versión y búsqueda de actualizaciones */}
      <div className="km-glass-card flex flex-col gap-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <h3 className="m-0 text-[16px] font-semibold text-[var(--km-text-heading)]">
                Klementine
              </h3>
              <span className="font-mono-num km-active-pill rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold">
                v{currentVersion}
              </span>
            </div>
            <p className="m-0 text-[12.5px] leading-relaxed text-[var(--km-text-secondary)]">
              {updateInfo
                ? updateInfo.message
                : "Comprueba si hay una nueva versión publicada en GitHub Releases."}
            </p>
          </div>

          <button
            type="button"
            disabled={checkingUpdates || installingUpdate}
            onClick={() => void onCheckForUpdates(true)}
            className="km-active-pill matte-press-sm flex shrink-0 cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-[12.5px] font-medium disabled:opacity-55"
          >
            <svg
              width="13.5"
              height="13.5"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className={checkingUpdates ? "km-spin" : ""}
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
            <span>
              {checkingUpdates ? "Buscando…" : "Buscar actualizaciones"}
            </span>
          </button>
        </div>

        {/* Progreso de instalación o acciones de actualización disponible */}
        {installingUpdate && updateProgress ? (
          <div className="flex flex-col gap-2 rounded-[14px] border border-[var(--km-border-soft)] bg-black/15 p-3.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--km-text-primary)]">
                {updateProgress.message}
              </span>
              <span className="font-mono-num font-semibold text-[var(--km-accent-text)]">
                {updateProgress.progress}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--km-track)]">
              <div
                className="h-full rounded-full bg-[var(--km-accent)] transition-[width] duration-200"
                style={{ width: `${updateProgress.progress}%` }}
              />
            </div>
          </div>
        ) : null}

        {installError ? (
          <div className="rounded-[14px] border border-[var(--km-danger-border)] bg-[var(--km-danger-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--km-danger)]">
            {installError}
          </div>
        ) : null}

        {installResult?.requiresRestart ? (
          <div className="flex items-center justify-between gap-3 rounded-[14px] border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-4 py-3">
            <span className="text-[12.5px] text-[var(--km-accent-text)]">
              {installResult.message}
            </span>
            <button
              type="button"
              onClick={() => void onRestartApp()}
              className="matte-press-sm shrink-0 cursor-pointer rounded-full bg-white/20 px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-white/30"
            >
              Reiniciar ahora
            </button>
          </div>
        ) : null}

        {updateInfo?.updateAvailable && !installingUpdate ? (
          <div className="flex flex-col gap-3 rounded-[16px] border border-[var(--km-accent-border)] bg-black/15 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13.5px] font-semibold text-[var(--km-text-heading)]">
                Nueva versión v{updateInfo.latestVersion} disponible
              </span>
              <div className="flex items-center gap-2">
                {updateInfo.canAutoUpdate ? (
                  <button
                    type="button"
                    onClick={() => void onInstallUpdate()}
                    className="km-active-pill matte-press-sm cursor-pointer rounded-full px-3.5 py-1.5 text-[12px] font-medium"
                  >
                    Descargar e instalar
                  </button>
                ) : null}
                {updateInfo.releaseUrl ? (
                  <button
                    type="button"
                    onClick={() => void openUrl(updateInfo.releaseUrl!)}
                    className="matte-press-sm cursor-pointer rounded-full border border-[var(--km-border)] bg-white/[0.06] px-3.5 py-1.5 text-[12px] text-[var(--km-text-primary)] hover:bg-white/[0.12]"
                  >
                    Ver en GitHub
                  </button>
                ) : null}
              </div>
            </div>

            {updateInfo.notes ? (
              <div className="matte-scroll max-h-[180px] overflow-y-auto border-t border-[var(--km-divider)] pt-3 text-[12.5px] text-[var(--km-text-secondary)]">
                <MarkdownView content={updateInfo.notes} />
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Enlaces del repositorio */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => void openUrl(PROJECT_LINKS.githubRepo)}
            className="matte-press-sm cursor-pointer rounded-full border border-[var(--km-border)] bg-white/[0.06] px-3.5 py-1.5 text-[12px] font-medium text-[var(--km-text-secondary)] hover:bg-white/[0.12] hover:text-[var(--km-text-primary)]"
          >
            Repositorio en GitHub
          </button>
          <button
            type="button"
            onClick={() => void openUrl(PROJECT_LINKS.githubIssues)}
            className="matte-press-sm cursor-pointer rounded-full border border-[var(--km-border)] bg-white/[0.06] px-3.5 py-1.5 text-[12px] font-medium text-[var(--km-text-secondary)] hover:bg-white/[0.12] hover:text-[var(--km-text-primary)]"
          >
            Reportar un problema
          </button>
        </div>
      </div>

      {/* Tarjeta Más proyectos: Clementine */}
      <div className="km-glass-card flex flex-col gap-3 p-5">
        <span className="text-[11px] font-semibold tracking-[0.06em] text-[var(--km-text-muted)] uppercase">
          Más proyectos
        </span>

        <div className="flex items-center justify-between gap-4 rounded-[16px] border border-[var(--km-border-soft)] bg-black/15 px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[15px] font-semibold text-[var(--km-text-heading)]">
              Clementine
            </span>
            <span className="text-[12.5px] text-[var(--km-text-secondary)]">
              Asistente de escritorio nativo para Linux
            </span>
          </div>

          <button
            type="button"
            onClick={() => void openUrl(PROJECT_LINKS.clementineRepo)}
            className="km-active-pill matte-press-sm flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium"
          >
            <span>Ver en GitHub</span>
            <svg
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.5 2.5H9.5V7.5M9.25 2.75L2.75 9.25"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
