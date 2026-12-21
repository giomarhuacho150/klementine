export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  title?: string;
  badgeDot?: boolean;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  ariaLabel: string;
  title?: string;
  muted?: boolean;
  disabled?: boolean;
  size?: "xs" | "sm" | "md";
  optionTabIndex?: number;
  className?: string;
}

const SIZE_CLASSES: Record<
  "xs" | "sm" | "md",
  { track: string; thumbInset: string; thumbCalcOffset: number; button: string }
> = {
  xs: {
    track: "p-[2px]",
    thumbInset: "top-[2px] bottom-[2px] left-[2px]",
    thumbCalcOffset: 4,
    button: "h-7.5 px-1.5 text-[12px]",
  },
  sm: {
    track: "p-[3px]",
    thumbInset: "top-[3px] bottom-[3px] left-[3px]",
    thumbCalcOffset: 6,
    button: "h-8 px-2.5 text-[13px]",
  },
  md: {
    track: "p-1",
    thumbInset: "top-1 bottom-1 left-1",
    thumbCalcOffset: 8,
    button: "py-[9px] px-3 text-[14px]",
  },
};

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  title,
  muted = false,
  disabled = false,
  size = "md",
  optionTabIndex,
  className = "",
}: SegmentedControlProps<T>) {
  const count = Math.max(1, options.length);
  const activeIndex = options.findIndex((o) => o.id === value);
  const hasSelection = activeIndex >= 0;
  const spec = SIZE_CLASSES[size];

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      title={title}
      style={{
        gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
      }}
      className={`km-segment-track relative grid items-center rounded-full ${spec.track} ${
        disabled ? "opacity-50" : ""
      } ${className}`}
    >
      {hasSelection ? (
        <span
          aria-hidden="true"
          style={{
            width: `calc((100% - ${spec.thumbCalcOffset}px) / ${count})`,
            transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
          }}
          className={`km-segment-thumb pointer-events-none absolute ${spec.thumbInset} rounded-full ${
            muted ? "km-segment-thumb-muted" : ""
          }`}
        />
      ) : null}
      {options.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            title={item.title ?? title}
            disabled={disabled}
            tabIndex={optionTabIndex}
            aria-checked={active}
            onClick={() => onChange(item.id)}
            className={`km-segment-option matte-press relative z-10 flex items-center justify-center gap-1.5 rounded-full bg-transparent whitespace-nowrap transition-colors ${spec.button} ${
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            } ${
              active
                ? muted
                  ? "font-semibold text-[var(--km-text-primary)]"
                  : "font-semibold text-[var(--km-accent-text)]"
                : "font-medium text-[var(--km-text-secondary)] hover:text-[var(--km-text-heading)]"
            }`}
          >
            <span>{item.label}</span>
            {item.badgeDot ? (
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  active ? "bg-[var(--km-accent-fg)]" : "bg-[var(--km-accent)]"
                }`}
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
