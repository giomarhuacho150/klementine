export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  title?: string;
  badgeDot?: boolean;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  disabled = false,
  className = "",
}: SegmentedControlProps<T>) {
  const count = Math.max(1, options.length);
  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      style={{
        gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
      }}
      className={`matte-surface matte-surface-interactive relative grid items-center rounded-full bg-[var(--km-surface)] p-1 ${
        disabled ? "opacity-50" : ""
      } ${className}`}
    >
      <span
        aria-hidden="true"
        style={{
          width: `calc((100% - 8px) / ${count})`,
          transform: `translateX(${activeIndex * 100}%)`,
        }}
        className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-full bg-[var(--km-accent)] transition-[transform,background-color] duration-250 ease-out will-change-transform"
      />
      {options.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            title={item.title}
            disabled={disabled}
            aria-checked={active}
            onClick={() => onChange(item.id)}
            className={`matte-press relative z-10 flex items-center justify-center gap-1.5 rounded-full bg-transparent px-1.5 py-[clamp(6px,0.7vh,9px)] text-[clamp(11px,0.84vw,13.5px)] font-normal whitespace-nowrap ${
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            } ${
              active
                ? "text-[var(--km-accent-fg)]"
                : "text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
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
