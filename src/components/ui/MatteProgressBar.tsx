interface MatteProgressBarProps {
    value: number;
    size?: "sm" | "md";
    warm?: boolean;
    className?: string;
}

export function MatteProgressBar({ value, size = "md", warm = false, className = "" }: MatteProgressBarProps) {
    const clamped = Math.max(0, Math.min(100, value));
    const visualPct = clamped > 0 ? Math.max(2.5, clamped) : 0;
    const heightClass = size === "sm" ? "h-[3px]" : "h-[5px]";

    return (
        <div
            className={`${heightClass} w-full overflow-hidden rounded-full bg-[var(--km-track)] transition-colors duration-300 ${className}`}
        >
            <div
                className="h-full w-full rounded-full will-change-transform"
                style={{
                    background: warm
                        ? "linear-gradient(90deg, color-mix(in srgb, var(--km-thermal-warm) 82%, transparent), var(--km-thermal-warm))"
                        : "linear-gradient(90deg, color-mix(in srgb, var(--km-accent) 78%, transparent), var(--km-accent))",
                    transform: `translate3d(${visualPct - 100}%, 0, 0)`,
                    transition: "transform 500ms cubic-bezier(0.22, 1, 0.36, 1), background 350ms ease",
                }}
            />
        </div>
    );
}
