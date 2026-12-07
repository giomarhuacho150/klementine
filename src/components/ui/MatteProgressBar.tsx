interface MatteProgressBarProps {
  value: number;
  size?: "sm" | "md";
  warm?: boolean;
  className?: string;
}

export function MatteProgressBar({
  value,
  size = "md",
  warm = false,
  className = "",
}: MatteProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const visualPct = clamped > 0 ? Math.max(2.5, clamped) : 0;
  const heightClass = size === "sm" ? "h-1" : "h-1.5";

  return (
    <div
      className={`${heightClass} w-full overflow-hidden rounded-full bg-[var(--km-track)] transition-colors duration-300 ${className}`}
    >
      <div
        className="h-full w-full rounded-full will-change-transform"
        style={{
          backgroundColor: warm ? "var(--km-thermal-warm)" : "var(--km-accent)",
          transform: `translateX(${visualPct - 100}%)`,
          transition:
            "transform 450ms cubic-bezier(0.22, 1, 0.36, 1), background-color 350ms ease",
        }}
      />
    </div>
  );
}
