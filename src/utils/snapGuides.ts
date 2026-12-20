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
export const WIDGET_STACK_GAP_PX = 10;

interface AxisCandidate {
  snapped: number;
  dist: number;
  guidePos: number;
  key: string;
  kind: "edge" | "center" | "spacing";
}

function horizontalOverlapPx(
  aLeft: number,
  aWidth: number,
  bLeft: number,
  bWidth: number,
): number {
  return Math.min(aLeft + aWidth, bLeft + bWidth) - Math.max(aLeft, bLeft);
}

/**
 * Resuelve en vivo las posiciones finales de los widgets visibles aplicando empuje
 * vertical dinámico (reflow) cuando una tarjeta crece (desplegables de CPU/GPU,
 * deslizador de ventiladores o aumento de escala), garantizando cero solapamientos.
 */
export function resolveReflowedWidgetRects<T extends string>(params: {
  items: {
    id: T;
    desiredLeft: number;
    desiredTop: number;
    width: number;
    height: number;
    orderIndex: number;
  }[];
  canvasWidth: number;
  canvasHeight: number;
  gap?: number;
}): Record<T, { left: number; top: number; width: number; height: number }> {
  const {
    items,
    canvasWidth,
    canvasHeight,
    gap = WIDGET_STACK_GAP_PX,
  } = params;

  const out = {} as Record<
    T,
    { left: number; top: number; width: number; height: number }
  >;
  if (items.length === 0) return out;

  const working = items
    .map((item) => {
      const maxLeft = Math.max(0, canvasWidth - item.width);
      return {
        ...item,
        left: Math.round(Math.max(0, Math.min(maxLeft, item.desiredLeft))),
        top: Math.round(Math.max(0, item.desiredTop)),
      };
    })
    .sort((a, b) => {
      const dy = a.top - b.top;
      if (Math.abs(dy) > 4) return dy;
      return a.orderIndex - b.orderIndex;
    });

  // 1. Empuje vertical hacia abajo (reflow en cascada para tarjetas en la misma columna)
  for (let i = 0; i < working.length; i++) {
    const curr = working[i];
    for (let j = 0; j < i; j++) {
      const prev = working[j];
      if (horizontalOverlapPx(curr.left, curr.width, prev.left, prev.width) > 14) {
        const minAllowedTop = prev.top + prev.height + gap;
        if (curr.top < minAllowedTop) {
          curr.top = minAllowedTop;
        }
      }
    }
  }

  // 2. Si al expandir varias tarjetas el bloque rebasa el borde inferior del lienzo,
  // aprovecha el margen superior disponible manteniendo intacta la separación mínima.
  if (canvasHeight > 0) {
    let maxBottom = 0;
    let minTop = Number.POSITIVE_INFINITY;
    for (const item of working) {
      maxBottom = Math.max(maxBottom, item.top + item.height);
      minTop = Math.min(minTop, item.top);
    }

    if (maxBottom > canvasHeight && minTop > 0 && Number.isFinite(minTop)) {
      const shiftUp = Math.min(minTop, maxBottom - canvasHeight);
      if (shiftUp > 0) {
        for (const item of working) {
          item.top = Math.max(0, Math.round(item.top - shiftUp));
        }
        // Revalida separación mínima tras compactar hacia arriba
        for (let i = 0; i < working.length; i++) {
          const curr = working[i];
          for (let j = 0; j < i; j++) {
            const prev = working[j];
            if (
              horizontalOverlapPx(curr.left, curr.width, prev.left, prev.width) >
              14
            ) {
              const minAllowedTop = prev.top + prev.height + gap;
              if (curr.top < minAllowedTop) {
                curr.top = minAllowedTop;
              }
            }
          }
        }
      }
    }
  }

  for (const item of working) {
    out[item.id] = {
      left: item.left,
      top: item.top,
      width: item.width,
      height: item.height,
    };
  }

  return out;
}

/**
 * Al soltar una tarjeta en modo edición, reordena limpiamente las tarjetas de su misma
 * columna y compacta huecos residuales cuando pertenecen a una pila vertical contigua.
 */
export function settleDroppedColumnLayout<T extends string>(params: {
  droppedId: T;
  droppedLeft: number;
  droppedTop: number;
  rectsBeforeDrop: {
    id: T;
    left: number;
    top: number;
    width: number;
    height: number;
    orderIndex: number;
  }[];
  canvasWidth: number;
  canvasHeight: number;
  gap?: number;
}): {
  positions: Record<T, { left: number; top: number }>;
  nextOrder: T[];
} {
  const {
    droppedId,
    droppedLeft,
    droppedTop,
    rectsBeforeDrop,
    canvasWidth,
    canvasHeight,
    gap = WIDGET_STACK_GAP_PX,
  } = params;

  const updated = rectsBeforeDrop.map((r) =>
    r.id === droppedId
      ? {
          ...r,
          left: Math.max(0, Math.min(Math.max(0, canvasWidth - r.width), droppedLeft)),
          top: Math.max(0, Math.min(Math.max(0, canvasHeight - r.height), droppedTop)),
        }
      : { ...r },
  );

  const droppedItem = updated.find((r) => r.id === droppedId);
  if (!droppedItem) {
    const positions = {} as Record<T, { left: number; top: number }>;
    for (const r of updated) positions[r.id] = { left: r.left, top: r.top };
    return {
      positions,
      nextOrder: updated.map((r) => r.id),
    };
  }

  // Identifica compañeros que comparten la misma columna vertical con la tarjeta soltada
  const columnPeers = updated.filter(
    (r) =>
      horizontalOverlapPx(
        r.left,
        r.width,
        droppedItem.left,
        droppedItem.width,
      ) >
      Math.min(r.width, droppedItem.width) * 0.45,
  );

  if (columnPeers.length >= 2) {
    const nonDroppedPeers = columnPeers
      .filter((r) => r.id !== droppedId)
      .sort((a, b) => a.top - b.top);

    // Comprueba si los compañeros formaban una pila compacta (sin huecos grandes intencionales)
    let wasContiguousStack = nonDroppedPeers.length >= 1;
    for (let i = 0; i < nonDroppedPeers.length - 1; i++) {
      const gapBetween =
        nonDroppedPeers[i + 1].top -
        (nonDroppedPeers[i].top + nonDroppedPeers[i].height);
      if (gapBetween > 56) {
        wasContiguousStack = false;
        break;
      }
    }

    const droppedCenterY = droppedItem.top + droppedItem.height / 2;
    columnPeers.sort((a, b) => {
      const ca = a.id === droppedId ? droppedCenterY : a.top + a.height / 2;
      const cb = b.id === droppedId ? droppedCenterY : b.top + b.height / 2;
      return ca - cb;
    });

    if (wasContiguousStack) {
      const stackStartTop = Math.min(
        droppedItem.top,
        nonDroppedPeers[0]?.top ?? droppedItem.top,
      );
      let cursorY = Math.max(0, stackStartTop);
      for (const peer of columnPeers) {
        peer.top = cursorY;
        cursorY += peer.height + gap;
      }
    }
  }

  // Orden global actualizado por posición vertical real
  const sortedForOrder = [...updated].sort((a, b) => {
    const ca = a.top + a.height / 2;
    const cb = b.top + b.height / 2;
    if (Math.abs(ca - cb) > 6) return ca - cb;
    return a.left - b.left;
  });

  const reflowed = resolveReflowedWidgetRects({
    items: sortedForOrder.map((item, idx) => ({
      id: item.id,
      desiredLeft: item.left,
      desiredTop: item.top,
      width: item.width,
      height: item.height,
      orderIndex: idx,
    })),
    canvasWidth,
    canvasHeight,
    gap,
  });

  const positions = {} as Record<T, { left: number; top: number }>;
  for (const item of sortedForOrder) {
    const resolved = reflowed[item.id];
    positions[item.id] = {
      left: resolved.left,
      top: resolved.top,
    };
  }

  return {
    positions,
    nextOrder: sortedForOrder.map((r) => r.id),
  };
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

  // 1. Bordes seguros y centros del lienzo
  const canvasCenterX = canvasWidth / 2;
  const canvasCenterY = canvasHeight / 2;
  tryX(0, 0, "v:canvas-left", "edge");
  tryX(maxX, canvasWidth, "v:canvas-right", "edge");
  tryX(canvasCenterX - width / 2, canvasCenterX, "v:canvas-center", "center");
  tryY(canvasCenterY - height / 2, canvasCenterY, "h:canvas-center", "center");

  // 2. Bordes, separación estándar (10px) y centros de otros widgets visibles
  for (const o of others) {
    const oRight = o.left + o.width;
    const oBottom = o.top + o.height;
    const oCenterX = o.left + o.width / 2;
    const oCenterY = o.top + o.height / 2;

    tryX(o.left, o.left, `v:left:${o.id}`, "edge");
    tryX(oRight - width, oRight, `v:right:${o.id}`, "edge");
    tryX(oRight + WIDGET_STACK_GAP_PX, oRight + WIDGET_STACK_GAP_PX / 2, `v:gap-r:${o.id}`, "spacing");
    tryX(o.left - width - WIDGET_STACK_GAP_PX, o.left - WIDGET_STACK_GAP_PX / 2, `v:gap-l:${o.id}`, "spacing");
    tryX(oCenterX - width / 2, oCenterX, `v:center:${o.id}`, "center");

    tryY(o.top, o.top, `h:top:${o.id}`, "edge");
    tryY(oBottom - height, oBottom, `h:bottom:${o.id}`, "edge");
    tryY(oBottom + WIDGET_STACK_GAP_PX, oBottom + WIDGET_STACK_GAP_PX / 2, `h:stack-b:${o.id}`, "spacing");
    tryY(o.top - height - WIDGET_STACK_GAP_PX, o.top - WIDGET_STACK_GAP_PX / 2, `h:stack-t:${o.id}`, "spacing");
    tryY(oCenterY - height / 2, oCenterY, `h:center:${o.id}`, "center");
  }

  // 3. Espaciado equitativo entre widgets adyacentes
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
