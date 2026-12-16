export function computeFanSpinDuration(rpm: number): string | undefined {
  if (!Number.isFinite(rpm) || rpm <= 0) return undefined;
  const stepped = Math.max(480, Math.min(7200, Math.round(rpm / 120) * 120));
  const seconds = Math.max(0.34, Math.min(2.6, 2650 / stepped));
  return `${seconds.toFixed(2)}s`;
}

export function FanBladeIcon({
  rpm = 0,
  size = 15,
  className = "",
}: {
  rpm?: number;
  size?: number;
  className?: string;
}) {
  const spinDuration = computeFanSpinDuration(rpm);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      style={spinDuration ? { animationDuration: spinDuration } : undefined}
      className={`shrink-0 text-[var(--km-text-primary)] ${spinDuration ? "fan-spin" : ""} ${className}`}
    >
      <path
        d="M12 10.2C10.9 6.6 11.7 3 14.3 3C16.5 3 17.8 5.2 16.4 7.7C15.5 9.3 14.1 10.1 12 10.2Z"
        fill="currentColor"
      />
      <path
        d="M13.8 12C17.4 10.9 21 11.7 21 14.3C21 16.5 18.8 17.8 16.3 16.4C14.7 15.5 13.9 14.1 13.8 12Z"
        fill="currentColor"
      />
      <path
        d="M12 13.8C13.1 17.4 12.3 21 9.7 21C7.5 21 6.2 18.8 7.6 16.3C8.5 14.7 9.9 13.9 12 13.8Z"
        fill="currentColor"
      />
      <path
        d="M10.2 12C6.6 13.1 3 12.3 3 9.7C3 7.5 5.2 6.2 7.7 7.6C9.3 8.5 10.1 9.9 10.2 12Z"
        fill="currentColor"
      />
      <circle cx="12" cy="12" r="2.1" fill="currentColor" opacity="0.35" />
    </svg>
  );
}
