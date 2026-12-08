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
        options.findIndex(o => o.id === value),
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
                    transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
                    border: "1px solid var(--km-control-border)",
                }}
                className="km-active-satin pointer-events-none absolute top-1 bottom-1 left-1 rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
            />
            {options.map(item => {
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
                        className={`matte-press relative z-10 flex items-center justify-center gap-1.5 rounded-full bg-transparent px-2 py-[clamp(7.5px,0.8vh,10px)] text-[clamp(13px,0.92vw,14.5px)] whitespace-nowrap ${
                            disabled ? "cursor-not-allowed" : "cursor-pointer"
                        } ${
                            active
                                ? "font-medium text-[var(--km-text-primary)]"
                                : "font-normal text-[var(--km-text-secondary)] hover:text-[var(--km-text-primary)]"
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
