/**
 * Sincronización ligera (0% CPU en reposo) de coordenadas del viewport y tarjetas
 * para proyectar `--km-wallpaper-blurred` con alineación exacta en WebKitGTK
 * incluso dentro de contenedores posicionados con `transform: translate3d/scale`.
 *
 * Implementa batching estricto Fase 1 (todas las lecturas de layout) → Fase 2
 * (todas las escrituras de variables CSS) coalescido en un único rAF para eliminar
 * por completo el layout thrashing.
 */

let lastWallpaperAspect = 16 / 9;
let lastWallpaperPosY = 28;
let syncPaused = false;
let pendingRafId = 0;

interface CachedGlassVars {
  x: string;
  y: string;
  s: string;
}

const lastWrittenByEl = new WeakMap<HTMLElement, CachedGlassVars>();

let lastViewportKey = "";

export function setGlassSyncPaused(paused: boolean) {
  syncPaused = paused;
  if (paused && pendingRafId !== 0 && typeof window !== "undefined") {
    window.cancelAnimationFrame(pendingRafId);
    pendingRafId = 0;
  }
}

export function isGlassSyncPaused(): boolean {
  return syncPaused;
}

export function setWallpaperAspectRatio(aspect: number) {
  if (Number.isFinite(aspect) && aspect > 0.2 && aspect < 6) {
    lastWallpaperAspect = aspect;
  }
  syncViewportGlassVars();
}

export function setWallpaperPositionY(posY: number) {
  if (Number.isFinite(posY)) {
    lastWallpaperPosY = Math.max(0, Math.min(100, Math.round(posY)));
  }
  syncViewportGlassVars();
}

export function syncViewportGlassVars() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const vpW = Math.max(1, Math.round(window.innerWidth));
  const vpH = Math.max(1, Math.round(window.innerHeight));
  const vpAspect = vpW / vpH;
  const imgAspect = lastWallpaperAspect;
  const posYRatio = lastWallpaperPosY / 100;

  let bgW: number;
  let bgH: number;
  let bgOx: number;
  let bgOy: number;

  if (vpAspect > imgAspect) {
    bgW = vpW;
    bgH = vpW / imgAspect;
    bgOx = 0;
    bgOy = (vpH - bgH) * posYRatio;
  } else {
    bgW = vpH * imgAspect;
    bgH = vpH;
    bgOx = (vpW - bgW) / 2;
    bgOy = 0;
  }

  const rBgW = Math.round(bgW);
  const rBgH = Math.round(bgH);
  const rBgOx = Math.round(bgOx);
  const rBgOy = Math.round(bgOy);
  const key = `${vpW}|${vpH}|${rBgW}|${rBgH}|${rBgOx}|${rBgOy}|${lastWallpaperPosY}`;
  if (key === lastViewportKey) return;
  lastViewportKey = key;

  const root = document.documentElement.style;
  root.setProperty("--km-vp-w", `${vpW}px`);
  root.setProperty("--km-vp-h", `${vpH}px`);
  root.setProperty("--km-bg-w", `${rBgW}px`);
  root.setProperty("--km-bg-h", `${rBgH}px`);
  root.setProperty("--km-bg-ox", `${rBgOx}px`);
  root.setProperty("--km-bg-oy", `${rBgOy}px`);
  root.setProperty("--km-wallpaper-pos-y", `${lastWallpaperPosY}%`);
}

interface GlassReadRecord {
  el: HTMLElement;
  nextX: string;
  nextY: string;
  nextS: string;
}

function readGlassElement(
  el: HTMLElement,
  explicitScale?: number,
): GlassReadRecord | null {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  let scale = explicitScale;
  if (scale === undefined) {
    const scaleHost = el.closest<HTMLElement>("[data-glass-scale]");
    const parsed = scaleHost ? Number(scaleHost.dataset.glassScale) : 1;
    scale = Number.isFinite(parsed) && parsed > 0.2 ? parsed : 1;
  }

  return {
    el,
    nextX: `${Math.round(rect.left)}px`,
    nextY: `${Math.round(rect.top)}px`,
    nextS: String(Number(scale.toFixed(3))),
  };
}

function writeGlassRecord(rec: GlassReadRecord) {
  const prev = lastWrittenByEl.get(rec.el);
  if (
    prev &&
    prev.x === rec.nextX &&
    prev.y === rec.nextY &&
    prev.s === rec.nextS
  ) {
    return;
  }

  const style = rec.el.style;
  if (!prev || prev.x !== rec.nextX) {
    style.setProperty("--km-card-x", rec.nextX);
  }
  if (!prev || prev.y !== rec.nextY) {
    style.setProperty("--km-card-y", rec.nextY);
  }
  if (!prev || prev.s !== rec.nextS) {
    style.setProperty("--km-card-scale", rec.nextS);
  }

  lastWrittenByEl.set(rec.el, {
    x: rec.nextX,
    y: rec.nextY,
    s: rec.nextS,
  });
}

export function syncGlassElement(el: HTMLElement, explicitScale?: number) {
  const rec = readGlassElement(el, explicitScale);
  if (rec) writeGlassRecord(rec);
}

/**
 * Fase 1 (solo lecturas `getBoundingClientRect`) → Fase 2 (solo escrituras CSS).
 * Cero lecturas intercaladas con escrituras.
 */
export function syncGlassWithin(root: ParentNode = document) {
  if (typeof document === "undefined" || syncPaused) return;
  const nodes = root.querySelectorAll<HTMLElement>(
    ".km-glass, .km-glass-pill, .km-glass-btn",
  );
  if (nodes.length === 0) return;

  // Fase 1: Todas las lecturas de geometría juntas
  const records: GlassReadRecord[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const rec = readGlassElement(nodes[i]);
    if (rec) records.push(rec);
  }

  // Fase 2: Todas las escrituras de variables CSS juntas
  for (let i = 0; i < records.length; i++) {
    writeGlassRecord(records[i]);
  }
}

/** Ejecución inmediata en lote (usar cuando ya estás dentro de un rAF o tras settle). */
export function syncAllGlassSurfacesNow() {
  if (typeof document === "undefined" || syncPaused) return;
  // Fase 1: lecturas de viewport + lecturas de todos los elementos glass
  const vpW = Math.max(1, Math.round(window.innerWidth));
  const vpH = Math.max(1, Math.round(window.innerHeight));
  const nodes = document.querySelectorAll<HTMLElement>(
    ".km-glass, .km-glass-pill, .km-glass-btn",
  );
  const records: GlassReadRecord[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const rec = readGlassElement(nodes[i]);
    if (rec) records.push(rec);
  }

  // Fase 2: todas las escrituras de viewport + elementos
  const vpAspect = vpW / vpH;
  const imgAspect = lastWallpaperAspect;
  const posYRatio = lastWallpaperPosY / 100;
  let bgW: number;
  let bgH: number;
  let bgOx: number;
  let bgOy: number;
  if (vpAspect > imgAspect) {
    bgW = vpW;
    bgH = vpW / imgAspect;
    bgOx = 0;
    bgOy = (vpH - bgH) * posYRatio;
  } else {
    bgW = vpH * imgAspect;
    bgH = vpH;
    bgOx = (vpW - bgW) / 2;
    bgOy = 0;
  }
  const rBgW = Math.round(bgW);
  const rBgH = Math.round(bgH);
  const rBgOx = Math.round(bgOx);
  const rBgOy = Math.round(bgOy);
  const key = `${vpW}|${vpH}|${rBgW}|${rBgH}|${rBgOx}|${rBgOy}|${lastWallpaperPosY}`;
  if (key !== lastViewportKey) {
    lastViewportKey = key;
    const root = document.documentElement.style;
    root.setProperty("--km-vp-w", `${vpW}px`);
    root.setProperty("--km-vp-h", `${vpH}px`);
    root.setProperty("--km-bg-w", `${rBgW}px`);
    root.setProperty("--km-bg-h", `${rBgH}px`);
    root.setProperty("--km-bg-ox", `${rBgOx}px`);
    root.setProperty("--km-bg-oy", `${rBgOy}px`);
    root.setProperty("--km-wallpaper-pos-y", `${lastWallpaperPosY}%`);
  }

  for (let i = 0; i < records.length; i++) {
    writeGlassRecord(records[i]);
  }
}

/** Coalesce múltiples solicitudes en un único `requestAnimationFrame`. */
export function syncAllGlassSurfaces() {
  if (typeof window === "undefined" || typeof document === "undefined" || syncPaused) {
    return;
  }
  if (pendingRafId !== 0) return;
  pendingRafId = window.requestAnimationFrame(() => {
    pendingRafId = 0;
    syncAllGlassSurfacesNow();
  });
}
