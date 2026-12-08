interface MatteSliderProps {
  label: string;
  value: number;
  valueLabel?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
}

export function MatteSlider({
  label,
  value,
  valueLabel,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  onChange,
  onCommit,
}: MatteSliderProps) {
  const clamped = Math.max(min, Math.min(max, Math.round(value)));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;

  return (
    <div className={`flex flex-col gap-2.5 ${disabled ? "opacity-45" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[clamp(13.5px,0.95vw,14.5px)] font-normal text-[var(--km-text-strong)]">
          {label}
        </span>
        <span className="font-mono-num text-[clamp(13.5px,0.98vw,15px)] font-medium text-[var(--km-text-heading)]">
          {valueLabel ?? `${clamped}%`}
        </span>
      </div>

      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none absolute inset-x-0 h-1.5 overflow-hidden rounded-full bg-[var(--km-track)] transition-colors duration-300">
          <div
            className="h-full rounded-full bg-[var(--km-accent)] transition-colors duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          value={clamped}
          aria-label={label}
          onChange={(e) => onChange(Number(e.target.value))}
          onPointerUp={(e) =>
            onCommit?.(Number((e.target as HTMLInputElement).value))
          }
          onKeyUp={(e) =>
            onCommit?.(Number((e.target as HTMLInputElement).value))
          }
          className="matte-slider relative z-10 h-4 w-full"
        />
      </div>
    </div>
  );
}
