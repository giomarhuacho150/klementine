import { useRef, useState } from "react";

const THUMB_DIAMETER_PX = 16;
const THUMB_RADIUS_PX = THUMB_DIAMETER_PX / 2;

export interface KlementineSliderProps {
  id?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  disabled?: boolean;
  dimmed?: boolean;
  ariaLabel?: string;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  className?: string;
}

/**
 * Calcula la posición exacta del centro del control deslizante en CSS
 * usando la misma razón normalizada `t` para la barra de progreso y el círculo.
 */
export function computeSliderPositionCss(
  value: number,
  min: number,
  max: number,
): { ratio: number; centerCss: string; fillWidthCss: string } {
  const safeVal = Number.isFinite(value) ? value : min;
  const clamped = Math.max(min, Math.min(max, safeVal));
  const ratio =
    max > min ? Math.max(0, Math.min(1, (clamped - min) / (max - min))) : 0;
  const offsetPx = THUMB_RADIUS_PX - ratio * THUMB_DIAMETER_PX;
  const centerCss = `calc(${(ratio * 100).toFixed(4)}% + ${offsetPx.toFixed(3)}px)`;
  const fillWidthCss = ratio <= 0 ? "0px" : centerCss;
  return { ratio, centerCss, fillWidthCss };
}

export function KlementineSlider({
  id,
  min,
  max,
  step = 1,
  value,
  disabled = false,
  dimmed = false,
  ariaLabel,
  onChange,
  onCommit,
  className = "",
}: KlementineSliderProps) {
  const [hovered, setHovered] = useState(false);
  const [active, setActive] = useState(false);
  const [focused, setFocused] = useState(false);
  const pointerDownRef = useRef(false);
  const latestValueRef = useRef(value);

  const clamped = Math.max(
    min,
    Math.min(max, Number.isFinite(value) ? value : min),
  );
  latestValueRef.current = clamped;

  const { centerCss, fillWidthCss } = computeSliderPositionCss(
    clamped,
    min,
    max,
  );

  const commitCurrent = (nextVal?: number) => {
    if (!onCommit || disabled) return;
    const raw = nextVal ?? latestValueRef.current;
    const safe = Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : min));
    onCommit(safe);
  };

  return (
    <div
      className={`km-slider relative flex h-5 flex-1 items-center select-none ${
        disabled ? "opacity-55" : ""
      } ${className}`}
      onPointerEnter={() => {
        if (!disabled) setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
    >
      {/* Pista base */}
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-[6px] -translate-y-1/2 overflow-hidden rounded-full bg-[var(--km-track)]">
        {/* Relleno alineado exactamente al centro del círculo */}
        <div
          className="h-full rounded-full bg-[var(--km-accent)]"
          style={{
            width: fillWidthCss,
            opacity: dimmed ? 0.42 : 1,
          }}
        />
      </div>

      {/* Círculo visual centrado exactamente sobre `centerCss` */}
      <span
        aria-hidden="true"
        className="km-slider-thumb pointer-events-none absolute top-1/2 z-10 h-4 w-4 rounded-full"
        style={{
          left: centerCss,
          transform: `translate(-50%, -50%) scale(${
            disabled ? 1 : active || hovered ? 1.12 : 1
          })`,
          boxShadow: focused
            ? "0 0 0 3px var(--km-accent-soft), 0 2px 8px rgba(0, 0, 0, 0.34)"
            : active
              ? "0 0 0 4px var(--km-accent-soft), 0 2px 10px rgba(0, 0, 0, 0.36)"
              : "0 2px 8px rgba(0, 0, 0, 0.32)",
        }}
      />

      {/* Input nativo transparente superpuesto para seguimiento 1:1, teclado y accesibilidad */}
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={clamped}
        aria-label={ariaLabel}
        onChange={(e) => {
          const nextVal = Number(e.target.value);
          latestValueRef.current = nextVal;
          onChange(nextVal);
        }}
        onPointerDown={() => {
          if (disabled) return;
          pointerDownRef.current = true;
          setActive(true);
        }}
        onPointerUp={(e) => {
          setActive(false);
          if (pointerDownRef.current) {
            pointerDownRef.current = false;
            commitCurrent(Number((e.target as HTMLInputElement).value));
          }
        }}
        onPointerCancel={() => {
          setActive(false);
          if (pointerDownRef.current) {
            pointerDownRef.current = false;
            commitCurrent();
          }
        }}
        onKeyUp={(e) => {
          if (
            e.key === "ArrowLeft" ||
            e.key === "ArrowRight" ||
            e.key === "ArrowUp" ||
            e.key === "ArrowDown" ||
            e.key === "Home" ||
            e.key === "End" ||
            e.key === "PageUp" ||
            e.key === "PageDown"
          ) {
            commitCurrent(Number((e.target as HTMLInputElement).value));
          }
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setActive(false);
          pointerDownRef.current = false;
        }}
        className="km-slider-native absolute inset-0 z-20 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
    </div>
  );
}
