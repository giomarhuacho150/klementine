interface MatteSwitchProps {
    label: string;
    enabled: boolean;
    disabled?: boolean;
    onToggle: () => void;
    className?: string;
    title?: string;
}

export function MatteSwitch({ label, enabled, disabled = false, onToggle, className = "", title }: MatteSwitchProps) {
    return (
        <button
            type="button"
            role="switch"
            title={title}
            aria-checked={enabled}
            disabled={disabled}
            onClick={onToggle}
            className={`matte-surface matte-surface-interactive matte-press flex items-center justify-between gap-2.5 rounded-full bg-[var(--km-surface)] px-[clamp(14px,1.2vw,18px)] py-[clamp(10px,1.1vh,13px)] hover:bg-[var(--km-surface-hover)] disabled:cursor-not-allowed disabled:opacity-50 ${
                disabled ? "" : "cursor-pointer"
            } ${className}`}
        >
            <span className="truncate text-[clamp(13.5px,0.95vw,14.75px)] font-normal text-[var(--km-text-primary)]">
                {label}
            </span>
            <span
                style={
                    enabled
                        ? {
                              backgroundColor: "color-mix(in srgb, var(--km-accent) 24%, var(--km-surface-elevated))",
                              boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--km-accent) 30%, transparent)",
                          }
                        : undefined
                }
                className={`relative inline-flex h-[19px] w-[34px] shrink-0 items-center rounded-full p-[2.5px] transition-[background-color,box-shadow] duration-300 ${
                    enabled ? "" : "bg-[var(--km-track)]"
                }`}
            >
                <span
                    className={`h-[14px] w-[14px] rounded-full shadow-[0_1px_3px_rgba(0,0,0,0.28)] transition-transform duration-250 ease-[cubic-bezier(0.34,1.45,0.64,1)] ${
                        enabled
                            ? "translate-x-[15px] bg-[var(--km-switch-knob-on)]"
                            : "translate-x-0 bg-[var(--km-switch-knob-off)]"
                    }`}
                />
            </span>
        </button>
    );
}
