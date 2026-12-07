import {
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";

export const MATTE_BORDER: CSSProperties = {
  border: "1px solid var(--km-border)",
};

interface SurfaceCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  interactive?: boolean;
  radius?: "card" | "inner";
  spotlight?: boolean;
  staggerIndex?: number;
}

export function SurfaceCard({
  children,
  className = "",
  interactive = false,
  radius = "card",
  spotlight = true,
  staggerIndex,
  style,
  onMouseMove,
  onMouseLeave,
  ...rest
}: SurfaceCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    onMouseMove?.(e);
    if (!spotlight) return;
    const el = cardRef.current;
    if (
      !el ||
      (typeof document !== "undefined" &&
        document.documentElement.classList.contains("reduce-motion"))
    ) {
      return;
    }
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--km-spot-x", `${(e.clientX - rect.left).toFixed(1)}px`);
    el.style.setProperty("--km-spot-y", `${(e.clientY - rect.top).toFixed(1)}px`);
    el.style.setProperty("--km-spot-opacity", "1");
  };

  const handleMouseLeave = (e: MouseEvent<HTMLDivElement>) => {
    onMouseLeave?.(e);
    if (!spotlight) return;
    const el = cardRef.current;
    if (el) {
      el.style.setProperty("--km-spot-opacity", "0");
    }
  };

  const radiusClass = radius === "inner" ? "rounded-[18px]" : "rounded-[26px]";
  const mergedStyle =
    staggerIndex !== undefined
      ? ({ ...style, "--stagger-index": staggerIndex } as CSSProperties)
      : style;

  return (
    <div
      ref={cardRef}
      {...rest}
      style={mergedStyle}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={`matte-card relative ${radiusClass} bg-[var(--km-surface)] ${
        interactive ? "matte-surface-interactive" : ""
      } ${spotlight ? "km-spotlight" : ""} ${
        staggerIndex !== undefined ? "km-stagger" : ""
      } ${className}`}
    >
      {children}
    </div>
  );
}

interface PillCapsuleProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  elevated?: boolean;
  interactive?: boolean;
}

export function PillCapsule({
  children,
  className = "",
  elevated = false,
  interactive = false,
  ...rest
}: PillCapsuleProps) {
  return (
    <div
      {...rest}
      className={`matte-surface rounded-full ${
        elevated
          ? "bg-[var(--km-surface-elevated)]"
          : "bg-[var(--km-surface)]"
      } ${interactive ? "matte-surface-interactive" : ""} ${className}`}
    >
      {children}
    </div>
  );
}
