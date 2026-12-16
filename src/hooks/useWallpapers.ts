import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import defaultWallpaperSrc from "../assets/default-wallpaper.jpg";
import type { LocalWallpaper, WallpaperSlide } from "../types/system";

const STORAGE_KEY = "klementine.wallpaperFolder";
export const DEFAULT_WALLPAPER_ID = "klementine-default-wallpaper";

const DEFAULT_WALLPAPER: WallpaperSlide = {
  id: DEFAULT_WALLPAPER_ID,
  name: "Portada · Predeterminada",
  src: defaultWallpaperSrc,
};

export type SlideDirection = "next" | "prev" | "none";

export function useWallpapers() {
  const [slides, setSlides] = useState<WallpaperSlide[]>([DEFAULT_WALLPAPER]);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [slideDirection, setSlideDirection] = useState<SlideDirection>("none");
  const [slideChangeSeq, setSlideChangeSeq] = useState<number>(0);
  const [emptyFolderNotice, setEmptyFolderNotice] = useState<boolean>(false);

  const resetToDefault = useCallback(() => {
    setSlides([DEFAULT_WALLPAPER]);
    setCurrentIndex(0);
    setSlideDirection("none");
    setSlideChangeSeq((s) => s + 1);
    setFolderName(null);
    setFolderPath(null);
    setEmptyFolderNotice(false);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignorar
    }
  }, []);

  const loadFolder = useCallback(async (path: string, persist = true) => {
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
        window.localStorage.removeItem(STORAGE_KEY);
        return;
      }

      const mapped: WallpaperSlide[] = files.map((file) => ({
        id: file.path,
        name: file.name,
        src: convertFileSrc(file.path),
        localPath: file.path,
      }));

      setEmptyFolderNotice(false);
      setSlides(mapped);
      setCurrentIndex(0);
      setSlideDirection("none");
      setSlideChangeSeq((s) => s + 1);
      setFolderName(resolvedName);
      setFolderPath(path);

      if (persist) {
        window.localStorage.setItem(STORAGE_KEY, path);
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
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    const savedFolder = window.localStorage.getItem(STORAGE_KEY);
    if (savedFolder) {
      void loadFolder(savedFolder, false);
    }
  }, [loadFolder]);

  const selectUserFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Seleccionar carpeta de fondos",
      });

      if (typeof selected === "string" && selected.trim().length > 0) {
        await loadFolder(selected, true);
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
      setSlideDirection(index >= normalizedIndex ? "next" : "prev");
      setSlideChangeSeq((s) => s + 1);
      setCurrentIndex(index);
    },
    [normalizedIndex, slides.length],
  );

  const goPrevious = useCallback(() => {
    if (slides.length <= 1) return;
    setSlideDirection("prev");
    setSlideChangeSeq((s) => s + 1);
    setCurrentIndex((prev) => prev - 1);
  }, [slides.length]);

  const goNext = useCallback(() => {
    if (slides.length <= 1) return;
    setSlideDirection("next");
    setSlideChangeSeq((s) => s + 1);
    setCurrentIndex((prev) => prev + 1);
  }, [slides.length]);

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
    goPrevious,
    goNext,
    selectSlide,
    selectUserFolder,
    resetToDefault,
  };
}
