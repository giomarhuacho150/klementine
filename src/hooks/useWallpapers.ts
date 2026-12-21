import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import defaultWallpaperSrc from "../assets/default-wallpaper.jpg";
import type { LocalWallpaper, WallpaperSlide } from "../types/system";
import { hydrateUiState, patchUiState } from "../utils/uiStateStore";

const STORAGE_KEY = "klementine.wallpaperFolder";
export const DEFAULT_WALLPAPER_ID = "klementine-default-wallpaper";

const DEFAULT_WALLPAPER: WallpaperSlide = {
  id: DEFAULT_WALLPAPER_ID,
  name: "Original",
  src: defaultWallpaperSrc,
};

export type SlideDirection = "next" | "prev" | "none";

function extractBasename(pathStr: string): string {
  const cleaned = pathStr.replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] ?? cleaned;
}

function findSavedSlideIndex(
  slides: WallpaperSlide[],
  savedSelected: string | null | undefined,
  savedName: string | null | undefined,
  fallbackIndex = 0,
): number {
  if (savedSelected === "default") {
    return 0;
  }
  if (!savedSelected) {
    return Math.min(fallbackIndex, Math.max(0, slides.length - 1));
  }

  // 1. Coincidencia exacta por ruta completa
  const exactPathIdx = slides.findIndex(
    (s) => s.localPath === savedSelected || s.id === savedSelected,
  );
  if (exactPathIdx >= 0) return exactPathIdx;

  // 2. Coincidencia exacta por nombre de archivo (basename)
  const targetBase = extractBasename(savedSelected).toLowerCase();
  const baseIdx = slides.findIndex(
    (s) =>
      s.localPath && extractBasename(s.localPath).toLowerCase() === targetBase,
  );
  if (baseIdx >= 0) return baseIdx;

  // 3. Coincidencia por nombre (stem) guardado
  if (savedName) {
    const targetName = savedName.trim().toLowerCase();
    const nameIdx = slides.findIndex(
      (s) => s.name.trim().toLowerCase() === targetName,
    );
    if (nameIdx >= 0) return nameIdx;
  }

  return Math.min(fallbackIndex, Math.max(0, slides.length - 1));
}

export function useWallpapers() {
  const [slides, setSlides] = useState<WallpaperSlide[]>([DEFAULT_WALLPAPER]);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [slideDirection, setSlideDirection] = useState<SlideDirection>("none");
  const [slideChangeSeq, setSlideChangeSeq] = useState<number>(0);
  const [emptyFolderNotice, setEmptyFolderNotice] = useState<boolean>(false);

  const folderPathRef = useRef<string | null>(null);
  folderPathRef.current = folderPath;

  const persistWallpaper = useCallback(
    (selected: string, selectedName: string | null, folder: string | null) => {
      try {
        if (folder) {
          window.localStorage.setItem(STORAGE_KEY, folder);
        } else {
          window.localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // Ignorar
      }
      patchUiState(
        {
          wallpaper: {
            selected,
            selectedName,
            folderPath: folder,
          },
        },
        true,
      );
    },
    [],
  );

  const resetToDefault = useCallback(() => {
    setCurrentIndex(0);
    setSlideDirection("prev");
    setSlideChangeSeq((s) => s + 1);
    persistWallpaper("default", null, folderPathRef.current);
  }, [persistWallpaper]);

  const loadFolder = useCallback(
    async (
      path: string,
      options: {
        persist?: boolean;
        preferredSelected?: string | null;
        preferredName?: string | null;
      } = {},
    ) => {
      const { persist = true, preferredSelected = null, preferredName = null } =
        options;
      try {
        const files = await invoke<LocalWallpaper[]>("list_local_images", {
          folderPath: path,
        });

        const parts = path.replace(/\/+$/, "").split("/");
        const resolvedName = parts[parts.length - 1] || path;

        if (files.length === 0) {
          setSlides([DEFAULT_WALLPAPER]);
          setCurrentIndex(0);
          setSlideDirection("none");
          setFolderName(null);
          setFolderPath(null);
          setEmptyFolderNotice(true);
          persistWallpaper("default", null, null);
          return;
        }

        const mapped: WallpaperSlide[] = files.map((file) => ({
          id: file.path,
          name: file.name,
          src: convertFileSrc(file.path),
          localPath: file.path,
        }));

        // Conserva siempre el fondo integrado «Original» como primer elemento seleccionable
        const combined: WallpaperSlide[] = [DEFAULT_WALLPAPER, ...mapped];
        const fallbackIdx = preferredSelected === "default" ? 0 : 1;
        const restoredIdx = findSavedSlideIndex(
          combined,
          preferredSelected,
          preferredName,
          fallbackIdx,
        );
        const activeSlide = combined[restoredIdx] ?? combined[0];

        setEmptyFolderNotice(false);
        setSlides(combined);
        setCurrentIndex(restoredIdx);
        setSlideDirection("none");
        setSlideChangeSeq((s) => s + 1);
        setFolderName(resolvedName);
        setFolderPath(path);

        if (persist) {
          persistWallpaper(
            activeSlide?.localPath ?? "default",
            activeSlide?.localPath ? activeSlide.name : null,
            path,
          );
        }
      } catch (err) {
        console.warn(
          "Se usará la portada predeterminada porque la carpeta de fondos no está disponible.",
          err,
        );
        setSlides([DEFAULT_WALLPAPER]);
        setCurrentIndex(0);
        setSlideDirection("none");
        setFolderName(null);
        setFolderPath(null);
        setEmptyFolderNotice(false);
        persistWallpaper("default", null, null);
      }
    },
    [persistWallpaper],
  );

  // Hidrata carpeta y fondo exacto desde ~/.config/klementine/ui-state.json al arrancar
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let cancelled = false;

    void hydrateUiState().then((disk) => {
      if (cancelled) return;
      const savedFolder = disk.wallpaper.folderPath;
      const savedSelected = disk.wallpaper.selected;
      const savedName = disk.wallpaper.selectedName;

      if (savedFolder) {
        void loadFolder(savedFolder, {
          persist: false,
          preferredSelected: savedSelected,
          preferredName: savedName,
        });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [loadFolder]);

  const selectUserFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Seleccionar carpeta de fondos",
      });

      if (typeof selected === "string" && selected.trim().length > 0) {
        await loadFolder(selected, { persist: true });
      }
    } catch (err) {
      console.error("Error al abrir el selector de carpeta:", err);
    }
  }, [loadFolder]);

  const normalizedIndex = useMemo(() => {
    const count = slides.length;
    if (count === 0) return 0;
    return ((currentIndex % count) + count) % count;
  }, [slides.length, currentIndex]);

  const currentSlide = useMemo<WallpaperSlide | null>(() => {
    return slides[normalizedIndex] ?? null;
  }, [slides, normalizedIndex]);

  const isDefaultWallpaper = currentSlide?.id === DEFAULT_WALLPAPER_ID;

  const selectSlide = useCallback(
    (index: number) => {
      if (index < 0 || index >= slides.length) return;
      const target = slides[index];
      setSlideDirection(index >= normalizedIndex ? "next" : "prev");
      setSlideChangeSeq((s) => s + 1);
      setCurrentIndex(index);
      if (target) {
        persistWallpaper(
          target.localPath ?? "default",
          target.localPath ? target.name : null,
          folderPathRef.current,
        );
      }
    },
    [normalizedIndex, persistWallpaper, slides],
  );

  return {
    slides,
    currentSlide,
    currentIndex: normalizedIndex,
    slideDirection,
    slideChangeSeq,
    folderName,
    folderPath,
    emptyFolderNotice,
    isDefaultWallpaper,
    totalSlides: slides.length,
    selectSlide,
    selectUserFolder,
    resetToDefault,
  };
}
