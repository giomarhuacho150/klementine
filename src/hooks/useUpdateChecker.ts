import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { APP_VERSION, PROJECT_LINKS } from "../config/appLinks";
import type {
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgressEvent,
} from "../types/system";

function isInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function parseSimpleSemver(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^[vV]/, "").split(/[+-]/)[0] ?? "";
  const parts = cleaned.split(".");
  if (parts.length < 2 || parts.length > 3) return null;
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  const patch = parts.length === 3 ? Number(parts[2]) : 0;
  if (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    !Number.isInteger(patch)
  ) {
    return null;
  }
  return [major, minor, patch];
}

function isWebCandidateNewer(current: string, candidate: string): boolean {
  const cur = parseSimpleSemver(current);
  const cand = parseSimpleSemver(candidate);
  if (!cur || !cand) return false;
  for (let i = 0; i < 3; i++) {
    if (cand[i] !== cur[i]) return cand[i] > cur[i];
  }
  return false;
}

function emptyWebResult(
  currentVersion: string,
  status: UpdateCheckResult["status"],
  message: string,
): UpdateCheckResult {
  return {
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: null,
    notes: null,
    status,
    message,
    installKind: "external",
    downloadUrl: null,
    assetName: null,
    assetSize: null,
    canAutoUpdate: false,
  };
}

async function checkUpdatesWebFallback(
  repoUrl: string,
  currentVersion: string,
): Promise<UpdateCheckResult> {
  const match = repoUrl
    .trim()
    .replace(/\/+$/, "")
    .match(/^https:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)/);
  if (!match) {
    return emptyWebResult(
      currentVersion,
      "unavailable",
      "La URL configurada del proyecto debe apuntar a un repositorio en GitHub.",
    );
  }

  const owner = match[1];
  const repo = match[2].replace(/\.git$/, "");
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 5500);

  try {
    const res = await fetch(apiUrl, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });

    if (res.status === 404 || res.status === 401) {
      return emptyWebResult(
        currentVersion,
        "no_releases",
        `Aún no hay versiones publicadas en GitHub Releases. Estás usando v${currentVersion}.`,
      );
    }

    if (res.status === 403 || res.status === 429) {
      return emptyWebResult(
        currentVersion,
        "unavailable",
        "GitHub ha limitado temporalmente las consultas desde esta red. Inténtalo de nuevo en unos minutos.",
      );
    }

    if (!res.ok) {
      return emptyWebResult(
        currentVersion,
        "unavailable",
        "El servicio de actualizaciones no está disponible ahora mismo. Inténtalo más tarde.",
      );
    }

    const payload = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      draft?: boolean;
    };

    const rawTag = (payload.tag_name ?? "").trim().replace(/^[vV]/, "");
    if (!rawTag || payload.draft) {
      return emptyWebResult(
        currentVersion,
        "no_releases",
        `Aún no hay versiones públicas definitivas en el repositorio. Estás usando v${currentVersion}.`,
      );
    }

    const updateAvailable = isWebCandidateNewer(currentVersion, rawTag);
    const notes = payload.body?.trim() || payload.name?.trim() || null;
    const releaseUrl =
      payload.html_url || `https://github.com/${owner}/${repo}/releases/latest`;

    return {
      currentVersion,
      latestVersion: rawTag,
      updateAvailable,
      releaseUrl,
      notes,
      status: updateAvailable ? "update_available" : "up_to_date",
      message: updateAvailable
        ? `Hay una nueva versión disponible: Klementine v${rawTag}.`
        : "Todo está actualizado. Tienes instalada la versión más reciente de Klementine.",
      installKind: "external",
      downloadUrl: null,
      assetName: null,
      assetSize: null,
      canAutoUpdate: false,
    };
  } catch {
    return emptyWebResult(
      currentVersion,
      "offline",
      "No se pudo conectar a internet para comprobar actualizaciones. Revisa tu conexión e inténtalo más tarde.",
    );
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function useUpdateChecker(autoCheckEnabled: boolean) {
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [checkSeq, setCheckSeq] = useState(0);

  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] =
    useState<UpdateProgressEvent | null>(null);
  const [installResult, setInstallResult] =
    useState<UpdateInstallResult | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const hasAutoCheckedRef = useRef(false);
  const inFlightRef = useRef(false);
  const installInFlightRef = useRef(false);

  const checkForUpdates = useCallback(async (manual = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setCheckingUpdates(true);
    setInstallError(null);

    const startedAt = Date.now();
    try {
      const result = isInTauri()
        ? await invoke<UpdateCheckResult>("check_for_updates", {
            repoUrl: PROJECT_LINKS.githubRepo,
          })
        : await checkUpdatesWebFallback(PROJECT_LINKS.githubRepo, APP_VERSION);

      if (manual) {
        const elapsed = Date.now() - startedAt;
        const minVisualMs = 650;
        if (elapsed < minVisualMs) {
          await new Promise((r) => window.setTimeout(r, minVisualMs - elapsed));
        }
      }

      setUpdateInfo(result);
      setLastCheckedAt(Date.now());
      setCheckSeq((seq) => seq + 1);
    } catch {
      setUpdateInfo(
        emptyWebResult(
          APP_VERSION,
          "offline",
          "No se pudo comprobar ahora mismo. Revisa tu conexión e inténtalo más tarde.",
        ),
      );
      setLastCheckedAt(Date.now());
      setCheckSeq((seq) => seq + 1);
    } finally {
      inFlightRef.current = false;
      setCheckingUpdates(false);
    }
  }, []);

  const installUpdate = useCallback(async () => {
    if (
      installInFlightRef.current ||
      !updateInfo?.canAutoUpdate ||
      !updateInfo.downloadUrl
    ) {
      return;
    }
    if (!isInTauri()) return;

    installInFlightRef.current = true;
    setInstallingUpdate(true);
    setInstallError(null);
    setInstallResult(null);
    setUpdateProgress({
      stage: "downloading",
      progress: 3,
      downloadedBytes: 0,
      totalBytes: updateInfo.assetSize ?? 0,
      message: "Preparando descarga segura desde GitHub Releases…",
    });

    let unlisten: UnlistenFn | null = null;
    try {
      unlisten = await listen<UpdateProgressEvent>(
        "klementine://update-progress",
        (event) => {
          setUpdateProgress(event.payload);
        },
      );

      const res = await invoke<UpdateInstallResult>("install_app_update", {
        downloadUrl: updateInfo.downloadUrl,
        assetName: updateInfo.assetName,
        assetSize: updateInfo.assetSize,
      });

      setInstallResult(res);
      setUpdateProgress({
        stage: res.restarted ? "restarting" : "done",
        progress: 100,
        downloadedBytes: updateInfo.assetSize ?? 0,
        totalBytes: updateInfo.assetSize ?? 0,
        message: res.message,
      });
    } catch (err) {
      const msg =
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : "No se pudo completar la actualización automática.";
      setInstallError(msg);
    } finally {
      if (unlisten) {
        unlisten();
      }
      installInFlightRef.current = false;
      setInstallingUpdate(false);
    }
  }, [updateInfo]);

  const restartApp = useCallback(async () => {
    if (!isInTauri()) return;
    try {
      await invoke("restart_application");
    } catch (err) {
      const msg =
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : "No se pudo reiniciar Klementine automáticamente.";
      setInstallError(msg);
    }
  }, []);

  useEffect(() => {
    if (!autoCheckEnabled || hasAutoCheckedRef.current) return;
    hasAutoCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdates(false);
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [autoCheckEnabled, checkForUpdates]);

  return {
    updateInfo,
    checkingUpdates,
    lastCheckedAt,
    checkSeq,
    installingUpdate,
    updateProgress,
    installResult,
    installError,
    checkForUpdates,
    installUpdate,
    restartApp,
  };
}
