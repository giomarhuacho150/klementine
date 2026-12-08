import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { SlideDirection } from "../hooks/useWallpapers";
import type { WallpaperSlide } from "../types/system";

interface WallpaperPanelProps {
    currentSlide: WallpaperSlide | null;
    totalSlides: number;
    slideDirection: SlideDirection;
    slideChangeSeq: number;
    reducedMotion?: boolean;
    folderName: string | null;
    emptyFolderNotice: boolean;
    isDefaultWallpaper: boolean;
    adaptiveHalo?: boolean;
    onPrevious: () => void;
    onNext: () => void;
    onSelectFolder: () => void;
}

export function WallpaperPanel({
    currentSlide,
    totalSlides,
    slideDirection,
    slideChangeSeq,
    reducedMotion = false,
    folderName,
    emptyFolderNotice,
    isDefaultWallpaper,
    adaptiveHalo = false,
    onPrevious,
    onNext,
    onSelectFolder,
}: WallpaperPanelProps) {
    const [transition, setTransition] = useState<{
        outgoing: WallpaperSlide;
        direction: "next" | "prev";
        seq: number;
    } | null>(null);

    const prevSlideRef = useRef<WallpaperSlide | null>(currentSlide);
    const timerRef = useRef<number | null>(null);

    useEffect(() => {
        const prev = prevSlideRef.current;
        if (!currentSlide || !prev || prev.id === currentSlide.id) {
            prevSlideRef.current = currentSlide;
            if (!currentSlide) {
                setTransition(null);
            }
            return;
        }

        prevSlideRef.current = currentSlide;

        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }

        if (reducedMotion || slideDirection === "none") {
            setTransition(null);
            return;
        }

        setTransition({
            outgoing: prev,
            direction: slideDirection,
            seq: slideChangeSeq,
        });

        timerRef.current = window.setTimeout(() => {
            setTransition(null);
            timerRef.current = null;
        }, 300);
    }, [currentSlide, reducedMotion, slideDirection, slideChangeSeq]);

    useEffect(() => {
        return () => {
            if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
            }
        };
    }, []);

    const enterAnimClass =
        transition && !reducedMotion
            ? transition.direction === "next"
                ? "animate-photo-enter-right"
                : "animate-photo-enter-left"
            : "";

    const exitAnimClass =
        transition && !reducedMotion
            ? transition.direction === "next"
                ? "animate-photo-exit-left"
                : "animate-photo-exit-right"
            : "";

    const canNavigate = Boolean(currentSlide) && totalSlides > 1;

    return (
        <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Cabecera limpia de marca sin botones extra */}
            <div className="flex shrink-0 items-center justify-between gap-4">
                <h1 className="text-[clamp(2.35rem,3.5vw,3.65rem)] leading-[1.06] font-light tracking-[-0.02em] text-[var(--km-text-heading)]">
                    Klementine
                </h1>
            </div>

            {/* Subcabecera plana: Galería personal a la izquierda y únicamente carpeta + flechas < > a la derecha */}
            <div className="mt-[clamp(0.65rem,1.35vh,1.25rem)] mb-[clamp(0.55rem,1.1vh,1rem)] flex shrink-0 items-center justify-between gap-3 text-[14px] text-[var(--km-text-secondary)]">
                <span className="truncate text-[14px] font-normal text-[var(--km-text-secondary)]">
                    {isDefaultWallpaper
                        ? "Portada · Predeterminada"
                        : folderName && currentSlide
                          ? `Galería · ${folderName}`
                          : "Galería personal"}
                </span>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={onSelectFolder}
                        aria-label="Elegir carpeta de fotos"
                        title={
                            folderName
                                ? `Carpeta actual: ${folderName} · Haz clic para elegir otra carpeta de fotos`
                                : "Elegir una carpeta local de fotos"
                        }
                        className="matte-surface matte-surface-interactive matte-press-sm flex h-[clamp(28px,2.1vw,32px)] w-[clamp(28px,2.1vw,32px)] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)]"
                    >
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path
                                d="M2 4.5C2 3.67157 2.67157 3 3.5 3H6.17157C6.5694 3 6.95093 3.15804 7.23223 3.43934L8.06066 4.26777C8.34196 4.54907 8.7235 4.70711 9.12132 4.70711H12.5C13.3284 4.70711 14 5.37868 14 6.20711V11.5C14 12.3284 13.3284 13 12.5 13H3.5C2.67157 13 2 12.3284 2 11.5V4.5Z"
                                stroke="currentColor"
                                strokeWidth="1.4"
                                strokeLinejoin="round"
                            />
                        </svg>
                    </button>

                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            disabled={!canNavigate}
                            onClick={onPrevious}
                            aria-label="Foto anterior"
                            title={
                                canNavigate
                                    ? "Foto anterior (Flecha izquierda)"
                                    : "Elige una carpeta con varias fotos para navegar"
                            }
                            className="matte-surface matte-surface-interactive matte-press-sm flex h-[clamp(28px,2.1vw,32px)] w-[clamp(28px,2.1vw,32px)] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            <svg width="12" height="12" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                                <path
                                    d="M6.5 2L3.5 5L6.5 8"
                                    stroke="currentColor"
                                    strokeWidth="1.45"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        </button>

                        <button
                            type="button"
                            disabled={!canNavigate}
                            onClick={onNext}
                            aria-label="Foto siguiente"
                            title={
                                canNavigate
                                    ? "Foto siguiente (Flecha derecha)"
                                    : "Elige una carpeta con varias fotos para navegar"
                            }
                            className="matte-surface matte-surface-interactive matte-press-sm flex h-[clamp(28px,2.1vw,32px)] w-[clamp(28px,2.1vw,32px)] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--km-surface)] text-[var(--km-text-secondary)] hover:bg-[var(--km-surface-hover)] hover:text-[var(--km-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            <svg width="12" height="12" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                                <path
                                    d="M3.5 2L6.5 5L3.5 8"
                                    stroke="currentColor"
                                    strokeWidth="1.45"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </svg>
                        </button>
                    </div>
                </div>
            </div>

            {/* Marco principal: muestra la foto local elegida o la tarjeta acogedora de bienvenida */}
            <div className="relative flex min-h-0 w-full flex-1">
                <div
                    aria-hidden="true"
                    style={{
                        background:
                            "radial-gradient(ellipse 78% 72% at 50% 50%, var(--km-photo-halo) 0%, transparent 74%)",
                        opacity: adaptiveHalo && currentSlide ? 1 : 0,
                    }}
                    className="pointer-events-none absolute -inset-4 -z-0 rounded-[30px] blur-2xl transition-[opacity,background] duration-300 ease-out"
                />

                <div
                    style={{ "--stagger-index": 0 } as CSSProperties}
                    className="matte-card matte-surface-interactive km-stagger relative z-10 flex min-h-0 w-full flex-1 overflow-hidden rounded-[26px] bg-[var(--km-surface)]"
                >
                    {currentSlide ? (
                        <>
                            {transition ? (
                                <img
                                    key={`out-${transition.outgoing.id}-${transition.seq}`}
                                    src={transition.outgoing.src}
                                    alt=""
                                    aria-hidden="true"
                                    draggable={false}
                                    className={`pointer-events-none absolute inset-0 block h-full w-full rounded-[26px] object-cover ${exitAnimClass}`}
                                />
                            ) : null}

                            <img
                                key={`in-${currentSlide.id}-${transition ? transition.seq : "static"}`}
                                src={currentSlide.src}
                                alt={currentSlide.name}
                                draggable={false}
                                className={`absolute inset-0 block h-full w-full rounded-[26px] object-cover ${enterAnimClass}`}
                            />
                        </>
                    ) : (
                        <div className="relative flex h-full w-full flex-col items-center justify-center gap-4 px-8 py-10 text-center">
                            <div
                                aria-hidden="true"
                                style={{
                                    background:
                                        "radial-gradient(circle at 50% 35%, color-mix(in srgb, var(--km-accent) 9%, transparent) 0%, transparent 70%)",
                                }}
                                className="pointer-events-none absolute inset-0"
                            />

                            <div className="matte-surface relative z-10 flex h-13 w-13 items-center justify-center rounded-full bg-[var(--km-surface-subtle)] text-[var(--km-text-secondary)]">
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                    <rect
                                        x="3"
                                        y="4.5"
                                        width="18"
                                        height="15"
                                        rx="3.5"
                                        stroke="currentColor"
                                        strokeWidth="1.5"
                                    />
                                    <circle cx="8.5" cy="9.5" r="1.6" stroke="currentColor" strokeWidth="1.4" />
                                    <path
                                        d="M4 17L9.2 12.2C9.8 11.65 10.7 11.68 11.27 12.25L14.2 15.18L16.35 13.25C16.92 12.74 17.78 12.77 18.31 13.33L20.5 15.65"
                                        stroke="currentColor"
                                        strokeWidth="1.5"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                            </div>

                            <div className="relative z-10 flex max-w-[38ch] flex-col gap-2">
                                <h2 className="text-[clamp(17px,1.28vw,20px)] font-medium text-[var(--km-text-heading)]">
                                    {emptyFolderNotice
                                        ? "No encontramos imágenes en esa carpeta"
                                        : "Haz tuyo este espacio"}
                                </h2>
                                <p className="text-[14px] leading-relaxed text-[var(--km-text-secondary)]">
                                    {emptyFolderNotice
                                        ? "Prueba con otra carpeta que tenga fotos JPG, PNG o WebP. Los colores de Klementine se adaptarán automáticamente a tu imagen."
                                        : "Añade tus fotos o fondos favoritos: los colores de Klementine se adaptarán suavemente a tu imagen."}
                                </p>
                            </div>

                            <button
                                type="button"
                                onClick={onSelectFolder}
                                className="matte-surface matte-press relative z-10 mt-1 flex cursor-pointer items-center gap-2 rounded-full bg-[var(--km-accent)] px-6 py-3 text-[14px] font-medium text-[var(--km-accent-fg)] hover:bg-[var(--km-accent-hover)]"
                            >
                                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                    <path
                                        d="M2 4.5C2 3.67157 2.67157 3 3.5 3H6.17157C6.5694 3 6.95093 3.15804 7.23223 3.43934L8.06066 4.26777C8.34196 4.54907 8.7235 4.70711 9.12132 4.70711H12.5C13.3284 4.70711 14 5.37868 14 6.20711V11.5C14 12.3284 13.3284 13 12.5 13H3.5C2.67157 13 2 12.3284 2 11.5V4.5Z"
                                        stroke="currentColor"
                                        strokeWidth="1.4"
                                        strokeLinejoin="round"
                                    />
                                </svg>
                                <span>Elige tu carpeta de fotos</span>
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </section>
    );
}
