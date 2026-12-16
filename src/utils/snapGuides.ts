export interface WidgetRect {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SnapGuideLine {
  key: string;
  orientation: "vertical" | "horizontal";
  pos: number;
  kind: "edge" | "center" | "spacing";
}

export interface SnapResult {
  left: number;
  top: number;
  guides: SnapGuideLine[];
  activeKeys: string[];
}

export const SNAP_THRESHOLD_PX = 8;

interface AxisCandidate {
  snapped: number;
  dist: number;
  guidePos: number;
  key: string;
  kind: "edge" | "center" | "spacing";
}

export function computeMagneticSnap(params: {
  rawLeft: number;
  rawTop: number;
  width: number;
  height: number;
  canvasWidth: number;
  canvasHeight: number;
  others: WidgetRect[];
  threshold?: number;
}): SnapResult {
  const {
    rawLeft,
    rawTop,
    width,
    height,
    canvasWidth,
    canvasHeight,
    others,
    threshold = SNAP_THRESHOLD_PX,
  } = params;

  const maxX = Math.max(0, canvasWidth - width);
  const maxY = Math.max(0, canvasHeight - height);
  const clampedLeft = Math.max(0, Math.min(maxX, rawLeft));
  const clampedTop = Math.max(0, Math.min(maxY, rawTop));

  let bestX: AxisCandidate | null = null;
  let bestY: AxisCandidate | null = null;

  const tryX = (
    snapped: number,
    guidePos: number,
    key: string,
    kind: AxisCandidate["kind"],
  ) => {
    if (snapped < 0 || snapped > maxX) return;
    const dist = Math.abs(clampedLeft - snapped);
    if (dist <= threshold && (!bestX || dist < bestX.dist)) {
      bestX = { snapped, dist, guidePos, key, kind };
    }
  };

  const tryY = (
    snapped: number,
    guidePos: number,
    key: string,
    kind: AxisCandidate["kind"],
  ) => {
    if (snapped < 0 || snapped > maxY) return;
    const dist = Math.abs(clampedTop - snapped);
    if (dist <= threshold && (!bestY || dist < bestY.dist)) {
      bestY = { snapped, dist, guidePos, key, kind };
    }
  };

  // 1. Centros del lienzo seguro
  const canvasCenterX = canvasWidth / 2;
  const canvasCenterY = canvasHeight / 2;
  tryX(canvasCenterX - width / 2, canvasCenterX, "v:canvas-center", "center");
  tryY(canvasCenterY - height / 2, canvasCenterY, "h:canvas-center", "center");

  // 2. Bordes y centros de otros widgets visibles
  for (const o of others) {
    const oRight = o.left + o.width;
    const oBottom = o.top + o.height;
    const oCenterX = o.left + o.width / 2;
    const oCenterY = o.top + o.height / 2;

    // Alineaciones verticales (eje X)
    tryX(o.left, o.left, `v:left:${o.id}`, "edge");
    tryX(oRight - width, oRight, `v:right:${o.id}`, "edge");
    tryX(oRight, oRight, `v:touch-r:${o.id}`, "edge");
    tryX(o.left - width, o.left, `v:touch-l:${o.id}`, "edge");
    tryX(oCenterX - width / 2, oCenterX, `v:center:${o.id}`, "center");

    // Alineaciones horizontales (eje Y)
    tryY(o.top, o.top, `h:top:${o.id}`, "edge");
    tryY(oBottom - height, oBottom, `h:bottom:${o.id}`, "edge");
    tryY(oBottom, oBottom, `h:touch-b:${o.id}`, "edge");
    tryY(o.top - height, o.top, `h:touch-t:${o.id}`, "edge");
    tryY(oCenterY - height / 2, oCenterY, `h:center:${o.id}`, "center");
  }

  // 3. Espaciado equitativo entre widgets adyacentes (vertical y horizontal)
  if (others.length >= 2) {
    const byTop = [...others].sort((a, b) => a.top - b.top);
    for (let i = 0; i < byTop.length - 1; i++) {
      const a = byTop[i];
      const b = byTop[i + 1];
      const gap = b.top - (a.top + a.height);
      if (gap >= 4 && gap <= 200) {
        const belowB = b.top + b.height + gap;
        tryY(belowB, belowB, `h:gap-below:${a.id}:${b.id}`, "spacing");
        const aboveA = a.top - gap - height;
        tryY(aboveA, aboveA + height, `h:gap-above:${a.id}:${b.id}`, "spacing");
      }
      // Punto medio exacto entre dos tarjetas cuando cabe en el hueco
      const spaceBetween = b.top - (a.top + a.height);
      if (spaceBetween >= height + 4) {
        const midTop = a.top + a.height + (spaceBetween - height) / 2;
        tryY(
          midTop,
          midTop + height / 2,
          `h:gap-mid:${a.id}:${b.id}`,
          "spacing",
        );
      }
    }

    const byLeft = [...others].sort((a, b) => a.left - b.left);
    for (let i = 0; i < byLeft.length - 1; i++) {
      const a = byLeft[i];
      const b = byLeft[i + 1];
      const gap = b.left - (a.left + a.width);
      if (gap >= 4 && gap <= 200) {
        const rightOfB = b.left + b.width + gap;
        tryX(rightOfB, rightOfB, `v:gap-right:${a.id}:${b.id}`, "spacing");
        const leftOfA = a.left - gap - width;
        tryX(leftOfA, leftOfA + width, `v:gap-left:${a.id}:${b.id}`, "spacing");
      }
      const spaceBetween = b.left - (a.left + a.width);
      if (spaceBetween >= width + 4) {
        const midLeft = a.left + a.width + (spaceBetween - width) / 2;
        tryX(
          midLeft,
          midLeft + width / 2,
          `v:gap-mid:${a.id}:${b.id}`,
          "spacing",
        );
      }
    }
  }

  const guides: SnapGuideLine[] = [];
  const activeKeys: string[] = [];

  const resolvedX = bestX as AxisCandidate | null;
  const resolvedY = bestY as AxisCandidate | null;

  const finalLeft = resolvedX ? Math.round(resolvedX.snapped) : Math.round(clampedLeft);
  const finalTop = resolvedY ? Math.round(resolvedY.snapped) : Math.round(clampedTop);

  if (resolvedX) {
    guides.push({
      key: resolvedX.key,
      orientation: "vertical",
      pos: Math.round(resolvedX.guidePos),
      kind: resolvedX.kind,
    });
    activeKeys.push(resolvedX.key);
  }

  if (resolvedY) {
    guides.push({
      key: resolvedY.key,
      orientation: "horizontal",
      pos: Math.round(resolvedY.guidePos),
      kind: resolvedY.kind,
    });
    activeKeys.push(resolvedY.key);
  }

  return {
    left: finalLeft,
    top: finalTop,
    guides,
    activeKeys,
  };
}

let sharedAudioCtx: AudioContext | null = null;
let lastTickAtMs = 0;

/**
 * Sintetiza un "tick" acústico mínimo (~18ms) mediante Web Audio API
 * al acoplar una tarjeta a una línea de simetría, sin archivos externos.
 */
export function playSnapTick(): void {
  if (typeof window === "undefined") return;
  const nowMs = performance.now();
  if (nowMs - lastTickAtMs < 48) return;
  lastTickAtMs = nowMs;

  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtor) return;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtor();
    }
    const ctx = sharedAudioCtx;
    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const t0 = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(1480, t0);
    osc.frequency.exponentialRampToValueAtTime(920, t0 + 0.018);

    filter.type = "highpass";
    filter.frequency.setValueAtTime(720, t0);

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.048, t0 + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.018);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(t0);
    osc.stop(t0 + 0.02);
  } catch {
    // Silencioso si no hay dispositivo de audio disponible
  }
}
