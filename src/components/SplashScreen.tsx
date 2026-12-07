import { useEffect, useRef, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface SplashScreenProps {
  visible: boolean;
  ready: boolean;
  onStart: () => void;
}

export function SplashScreen({ visible, ready, onStart }: SplashScreenProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const startedRef = useRef(false);

  const triggerStart = () => {
    if (startedRef.current) return;
    startedRef.current = true;
    onStart();
  };

  useEffect(() => {
    if (!visible) return;
    startedRef.current = false;

    const focusTimer = window.requestAnimationFrame(() => {
      buttonRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!visible) return;
      if (e.key === "Enter" || e.key === " " || e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        triggerStart();
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [visible]);

  const handleDragStart = (e: MouseEvent<HTMLDivElement>) => {
    if (
      e.buttons === 1 &&
      typeof window !== "undefined" &&
      "__TAURI_INTERNALS__" in window
    ) {
      void getCurrentWindow().startDragging();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal={visible}
      aria-label="Bienvenida a Klementine"
      aria-hidden={!visible}
      className={`km-shell fixed inset-0 z-50 flex flex-col items-center justify-center px-6 transition-opacity duration-350 ease-out ${
        visible
          ? "pointer-events-auto opacity-100"
          : "pointer-events-none opacity-0"
      }`}
    >
      <div
        data-tauri-drag-region
        onMouseDown={handleDragStart}
        className="absolute inset-x-0 top-0 h-16"
      />

      <div
        className={`flex max-w-[460px] flex-col items-center gap-5 text-center transition-transform duration-350 ease-out ${
          visible ? "translate-y-0 scale-100" : "-translate-y-2 scale-[0.985]"
        }`}
      >
        <h1 className="text-[clamp(3rem,4.8vw,4.4rem)] leading-none font-extralight tracking-[-0.028em] text-[var(--km-text-heading)]">
          Klementine
        </h1>

        <p className="text-[clamp(13px,0.98vw,15px)] leading-relaxed font-normal text-[var(--km-text-secondary)]">
          Tu portátil Linux bajo control: silencioso, fresco y fácil de entender.
        </p>

        <button
          ref={buttonRef}
          type="button"
          onClick={triggerStart}
          className="matte-surface matte-press mt-2 flex cursor-pointer items-center gap-2.5 rounded-full bg-[var(--km-accent)] px-8 py-3 text-[clamp(13px,0.96vw,14.5px)] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
        >
          <span>Empezar</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M3.5 8H12.5M8.75 4.25L12.5 8L8.75 11.75"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        <span className="mt-1 flex items-center gap-2 text-[clamp(10.5px,0.78vw,11.75px)] text-[var(--km-text-faint)]">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full transition-colors duration-300 ${
              ready ? "bg-[var(--km-accent)]" : "bg-[var(--km-dot-inactive)]"
            }`}
          />
          <span>
            {ready
              ? "Sensores listos · Pulsa Enter o Espacio"
              : "Preparando sensores · Pulsa Enter o Espacio"}
          </span>
        </span>
      </div>
    </div>
  );
}
