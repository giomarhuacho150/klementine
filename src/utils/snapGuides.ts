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
export const WIDGET_STACK_GAP_PX = 12;
export const WIDGET_COMPACT_STACK_GAP_PX = 10;
export const WIDGET_SAFE_TOP_MARGIN_PX = 14;
export const WIDGET_SAFE_BOTTOM_MARGIN_PX = 36;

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
 * vertical dinámico (reflow) por columna independiente, preservando SIEMPRE el
 * orden vertical original y garantizando cero solapamientos.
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
  topSafeMargin?: number;
  bottomSafeMargin?: number;
}): Record<T, { left: number; top: number; width: number; height: number }> {
  const {
    items,
    canvasWidth,
    canvasHeight,
    gap = WIDGET_STACK_GAP_PX,
    topSafeMargin = WIDGET_SAFE_TOP_MARGIN_PX,
    bottomSafeMargin = WIDGET_SAFE_BOTTOM_MARGIN_PX,
  } = params;

  const out = {} as Record<
    T,
    { left: number; top: number; width: number; height: number }
  >;
  if (items.length === 0) return out;

  const minY = Math.max(0, Math.round(topSafeMargin));
  const maxBottomY =
    canvasHeight > 0
      ? Math.max(minY, Math.round(canvasHeight - bottomSafeMargin))
      : Number.POSITIVE_INFINITY;

  // IMPORTANTE: jamás recortar `desiredTop` con `maxBottomY - height` antes de ordenar,
  // ya que tarjetas más altas (p. ej. Sistema) saltarían por encima de tarjetas más bajas (Ventiladores).
  const working = items
    .map((item) => {
      const maxLeft = Math.max(0, canvasWidth - item.width);
      return {
        ...item,
        left: Math.round(Math.max(0, Math.min(maxLeft, item.desiredLeft))),
        top: Math.round(Math.max(minY, item.desiredTop)),
      };
    })
    .sort((a, b) => {
      const dy = a.desiredTop - b.desiredTop;
      if (Math.abs(dy) > 4) return dy;
      return a.orderIndex - b.orderIndex;
    });

  // Agrupa widgets en columnas independientes (componentes conexos con solapamiento horizontal > 14px)
  const n = working.length;
  const visited = new Array<boolean>(n).fill(false);
  const columns: (typeof working)[] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = true;
    const componentIndices: number[] = [];

    while (queue.length > 0) {
      const idx = queue.shift()!;
      componentIndices.push(idx);
      const a = working[idx];
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        const b = working[j];
        if (horizontalOverlapPx(a.left, a.width, b.left, b.width) > 6) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }

    componentIndices.sort((a, b) => a - b);
    columns.push(componentIndices.map((idx) => working[idx]));
  }

  for (const col of columns) {
    // 1. Empuje vertical hacia abajo preservando orden estricto y separación mínima `gap`
    for (let i = 0; i < col.length; i++) {
      const curr = col[i];
      if (curr.top < minY) curr.top = minY;
      for (let j = 0; j < i; j++) {
        const prev = col[j];
        if (
          horizontalOverlapPx(curr.left, curr.width, prev.left, prev.width) > 6
        ) {
          const minAllowedTop = prev.top + prev.height + gap;
          if (curr.top < minAllowedTop) {
            curr.top = minAllowedTop;
          }
        }
      }
    }

    // 2. Si la columna excede `maxBottomY`, comprime huecos vacíos desde abajo hacia arriba
    //    y luego re-valida desde `minY` hacia abajo para garantizar cero solapamientos.
    if (Number.isFinite(maxBottomY)) {
      let colMaxBottom = 0;
      for (const item of col) {
        colMaxBottom = Math.max(colMaxBottom, item.top + item.height);
      }

      if (colMaxBottom > maxBottomY) {
        for (let i = col.length - 1; i >= 0; i--) {
          const curr = col[i];
          let maxAllowedBottom = maxBottomY;
          for (let k = i + 1; k < col.length; k++) {
            const next = col[k];
            if (
              horizontalOverlapPx(curr.left, curr.width, next.left, next.width) >
              6
            ) {
              maxAllowedBottom = Math.min(maxAllowedBottom, next.top - gap);
            }
          }
          if (curr.top + curr.height > maxAllowedBottom) {
            curr.top = Math.round(maxAllowedBottom - curr.height);
          }
        }

        // 3. Re-validación estricta de arriba a abajo: nunca cruza `minY` ni permite solapamientos.
        //    Si la suma de alturas supera `maxBottomY`, el contenedor seguro con scroll absorbe el exceso.
        for (let i = 0; i < col.length; i++) {
          const curr = col[i];
          if (curr.top < minY) {
            curr.top = minY;
          }
          for (let j = 0; j < i; j++) {
            const prev = col[j];
            if (
              horizontalOverlapPx(curr.left, curr.width, prev.left, prev.width) >
              6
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
      top: Math.max(minY, Math.round(item.top)),
      width: item.width,
      height: item.height,
    };
  }

  return out;
}

/**
 * Calcula la altura mínima del escenario interno de widgets para que el scroll
 * seguro encima del dock muestre siempre hasta la última tarjeta con aire inferior.
 */
export function computeSafeStageHeight(
  rects: Partial<Record<string, { top: number; height: number }>>,
  viewportHeight: number,
  bottomSafeMargin = WIDGET_SAFE_BOTTOM_MARGIN_PX,
): number {
  let maxBottom = Math.max(0, Math.round(viewportHeight));
  for (const rect of Object.values(rects)) {
    if (!rect) continue;
    maxBottom = Math.max(
      maxBottom,
      Math.round(rect.top + rect.height + bottomSafeMargin),
    );
  }
  return maxBottom;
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

  const minY = WIDGET_SAFE_TOP_MARGIN_PX;
  const maxBottomY = Math.max(minY, canvasHeight - WIDGET_SAFE_BOTTOM_MARGIN_PX);

  const updated = rectsBeforeDrop.map((r) =>
    r.id === droppedId
      ? {
          ...r,
          left: Math.max(0, Math.min(Math.max(0, canvasWidth - r.width), droppedLeft)),
          top: Math.max(minY, Math.min(Math.max(minY, maxBottomY - r.height), droppedTop)),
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
      let cursorY = Math.max(WIDGET_SAFE_TOP_MARGIN_PX, stackStartTop);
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

  const minY = WIDGET_SAFE_TOP_MARGIN_PX;
  const maxX = Math.max(0, canvasWidth - width);
  const maxY = Math.max(minY, canvasHeight - WIDGET_SAFE_BOTTOM_MARGIN_PX - height);
  const clampedLeft = Math.max(0, Math.min(maxX, rawLeft));
  const clampedTop = Math.max(minY, Math.min(maxY, rawTop));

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
    if (snapped < minY || snapped > maxY) return;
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
