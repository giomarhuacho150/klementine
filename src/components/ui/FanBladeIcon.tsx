const BLADE_ANGLES = [0, 51.43, 102.86, 154.29, 205.71, 257.14, 308.57];

export function FanBladeIcon({
  rpm = 0,
  size = 16,
  className = "",
}: {
  rpm?: number;
  size?: number;
  className?: string;
}) {
  const isRunning = Number.isFinite(rpm) && rpm > 0;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 transition-opacity duration-200 ${
        isRunning
          ? "text-[var(--km-text-primary)] opacity-95"
          : "text-[var(--km-text-muted)] opacity-55"
      } ${className}`}
    >
      {/* Aro exterior fino de turbina */}
      <circle
        cx="12"
        cy="12"
        r="10.4"
        stroke="currentColor"
        strokeWidth="1.15"
        opacity="0.34"
      />
      {/* 7 aspas curvas de turbina (estáticas, 0% CPU en reposo) */}
      {BLADE_ANGLES.map((angle) => (
        <path
          key={angle}
          d="M12.2 8.7C11.9 6.2 13.1 3.7 15.2 3.1C16.3 2.8 17.1 3.7 16.5 5.1C15.9 6.6 14.3 8.1 12.9 9.1Z"
          fill="currentColor"
          transform={`rotate(${angle} 12 12)`}
        />
      ))}
      {/* Buje central */}
      <circle cx="12" cy="12" r="3.1" fill="currentColor" opacity="0.92" />
      <circle cx="12" cy="12" r="1.25" fill="var(--km-bg)" opacity="0.65" />
    </svg>
  );
}
