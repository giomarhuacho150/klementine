interface MatteSwitchProps {
  label: string;
  subtitle?: string;
  enabled: boolean;
  disabled?: boolean;
  onToggle: () => void;
  className?: string;
  title?: string;
}

export function MatteSwitch({
  label,
  subtitle,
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
      className={`km-switch-row matte-press flex w-full items-center justify-between gap-2.5 rounded-[15px] px-4 py-2.5 text-left disabled:cursor-not-allowed disabled:opacity-50 ${
        disabled ? "" : "cursor-pointer"
      } ${className}`}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[14px] font-medium text-[var(--km-text-primary)]">
          {label}
        </span>
        {subtitle ? (
          <span className="text-[12px] leading-snug text-[var(--km-text-muted)]">
            {subtitle}
          </span>
        ) : null}
      </span>
      <span
        className={`relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full p-[2.5px] transition-colors duration-200 ${
          enabled ? "bg-[var(--km-accent)]" : "bg-[var(--km-track)]"
        }`}
      >
        <span
          className={`h-[15px] w-[15px] rounded-full shadow-[0_1px_3px_rgba(0,0,0,0.28)] transition-transform duration-200 ease-[cubic-bezier(0.34,1.45,0.64,1)] ${
            enabled
              ? "translate-x-[16px] bg-[var(--km-accent-fg)]"
              : "translate-x-0 bg-[var(--km-switch-knob-off)]"
          }`}
        />
      </span>
    </button>
  );
}
