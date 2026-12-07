interface MatteSwitchProps {
  label: string;
  enabled: boolean;
  disabled?: boolean;
  onToggle: () => void;
  className?: string;
  title?: string;
}

export function MatteSwitch({
  label,
  enabled,
  disabled = false,
  onToggle,
  className = "",
  title,
}: MatteSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      title={title}
      aria-checked={enabled}
      disabled={disabled}
      onClick={onToggle}
      className={`matte-surface matte-surface-interactive matte-press flex items-center justify-between gap-2 rounded-full bg-[var(--km-surface)] px-[clamp(12px,1.1vw,18px)] py-[clamp(9px,1.1vh,13px)] hover:bg-[var(--km-surface-hover)] disabled:cursor-not-allowed disabled:opacity-50 ${
        disabled ? "" : "cursor-pointer"
      } ${className}`}
    >
      <span className="truncate text-[clamp(12px,0.9vw,14px)] font-normal text-[var(--km-text-strong)]">
        {label}
      </span>
      <span
        className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-250 ${
          enabled ? "bg-[var(--km-accent)]" : "bg-[var(--km-track)]"
        }`}
      >
        <span
          className={`h-[14px] w-[14px] rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-200 ease-out ${
            enabled
              ? "translate-x-[14px] bg-[var(--km-switch-knob-on)]"
              : "translate-x-0 bg-[var(--km-switch-knob-off)]"
          }`}
        />
      </span>
    </button>
  );
}
