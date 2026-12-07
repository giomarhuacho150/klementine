import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { APP_VERSION, PROJECT_LINKS } from "../config/appLinks";
import type { UpdateCheckResult } from "../types/system";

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

async function checkUpdatesWebFallback(
  repoUrl: string,
  currentVersion: string,
): Promise<UpdateCheckResult> {
  const match = repoUrl
    .trim()
    .replace(/\/+$/, "")
    .match(/^https:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)/);
  if (!match) {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      notes: null,
      status: "unavailable",
      message:
        "La URL configurada del proyecto debe apuntar a un repositorio en GitHub.",
    };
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
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        notes: null,
        status: "no_releases",
        message: `Aún no hay versiones publicadas en GitHub Releases (o el repositorio es privado). Estás usando v${currentVersion}.`,
      };
    }

    if (res.status === 403 || res.status === 429) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        notes: null,
        status: "unavailable",
        message:
          "GitHub ha limitado temporalmente las consultas desde esta red. Inténtalo de nuevo en unos minutos.",
      };
    }

    if (!res.ok) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        notes: null,
        status: "unavailable",
        message:
          "El servicio de actualizaciones no está disponible ahora mismo. Inténtalo más tarde.",
      };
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
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        notes: null,
        status: "no_releases",
        message: `Aún no hay versiones públicas definitivas en el repositorio. Estás usando v${currentVersion}.`,
      };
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
        : "Estás al día. Tienes instalada la versión más reciente de Klementine.",
    };
  } catch {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: null,
      notes: null,
      status: "offline",
      message:
        "No se pudo conectar a internet para comprobar actualizaciones. Revisa tu conexión e inténtalo más tarde.",
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function useUpdateChecker(autoCheckEnabled: boolean) {
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const hasAutoCheckedRef = useRef(false);
  const inFlightRef = useRef(false);

  const checkForUpdates = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setCheckingUpdates(true);

    try {
      const result = isInTauri()
        ? await invoke<UpdateCheckResult>("check_for_updates", {
            repoUrl: PROJECT_LINKS.githubRepo,
          })
        : await checkUpdatesWebFallback(PROJECT_LINKS.githubRepo, APP_VERSION);

      setUpdateInfo(result);
      setLastCheckedAt(Date.now());
    } catch {
      setUpdateInfo({
        currentVersion: APP_VERSION,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: null,
        notes: null,
        status: "offline",
        message:
          "No se pudo comprobar ahora mismo. Revisa tu conexión e inténtalo más tarde.",
      });
      setLastCheckedAt(Date.now());
    } finally {
      inFlightRef.current = false;
      setCheckingUpdates(false);
    }
  }, []);

  useEffect(() => {
    if (!autoCheckEnabled || hasAutoCheckedRef.current) return;
    hasAutoCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdates();
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [autoCheckEnabled, checkForUpdates]);

  return {
    updateInfo,
    checkingUpdates,
    lastCheckedAt,
    checkForUpdates,
  };
}
