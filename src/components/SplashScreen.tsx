import { useEffect, useRef, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useI18n } from "../i18n";

interface SplashScreenProps {
  visible: boolean;
  onStart: () => void;
}

interface FluidBlob {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  fx: number;
  fy: number;
  px: number;
  py: number;
  radiusFrac: number;
  color: [number, number, number];
  alphaDark: number;
  alphaLight: number;
  cursorPull: number;
}

interface FluidParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
  speed: number;
  color: [number, number, number];
  alpha: number;
}

interface LiquidWake {
  x: number;
  y: number;
  birth: number;
  maxRadius: number;
  duration: number;
  color: [number, number, number];
}

const FLUID_BLOBS: FluidBlob[] = [
  // Aguamarina protagonista
  {
    ax: 0.28,
    ay: 0.36,
    bx: 0.16,
    by: 0.14,
    fx: 0.24,
    fy: 0.19,
    px: 0.4,
    py: 1.1,
    radiusFrac: 0.56,
    color: [45, 212, 191],
    alphaDark: 0.34,
    alphaLight: 0.28,
    cursorPull: 0.1,
  },
  // Cian luminoso
  {
    ax: 0.72,
    ay: 0.3,
    bx: 0.15,
    by: 0.16,
    fx: 0.18,
    fy: 0.25,
    px: 2.1,
    py: 0.5,
    radiusFrac: 0.54,
    color: [56, 189, 248],
    alphaDark: 0.32,
    alphaLight: 0.26,
    cursorPull: 0.12,
  },
  // Turquesa profundo
  {
    ax: 0.52,
    ay: 0.74,
    bx: 0.2,
    by: 0.12,
    fx: 0.22,
    fy: 0.17,
    px: 3.8,
    py: 2.4,
    radiusFrac: 0.58,
    color: [6, 182, 212],
    alphaDark: 0.3,
    alphaLight: 0.24,
    cursorPull: 0.09,
  },
  // Ámbar cálido Klementine (evoca el aro naranja del icono)
  {
    ax: 0.66,
    ay: 0.62,
    bx: 0.18,
    by: 0.15,
    fx: 0.16,
    fy: 0.21,
    px: 1.2,
    py: 4.1,
    radiusFrac: 0.42,
    color: [251, 146, 60],
    alphaDark: 0.24,
    alphaLight: 0.22,
    cursorPull: 0.15,
  },
  // Toque dorado cálido secundario
  {
    ax: 0.24,
    ay: 0.68,
    bx: 0.14,
    by: 0.13,
    fx: 0.2,
    fy: 0.14,
    px: 4.8,
    py: 1.9,
    radiusFrac: 0.36,
    color: [245, 158, 11],
    alphaDark: 0.16,
    alphaLight: 0.16,
    cursorPull: 0.11,
  },
  // Reflejo violeta etéreo
  {
    ax: 0.42,
    ay: 0.26,
    bx: 0.17,
    by: 0.14,
    fx: 0.15,
    fy: 0.23,
    px: 5.5,
    py: 3.2,
    radiusFrac: 0.46,
    color: [167, 139, 250],
    alphaDark: 0.2,
    alphaLight: 0.17,
    cursorPull: 0.08,
  },
  // Brillo perlado suave en el centro
  {
    ax: 0.5,
    ay: 0.48,
    bx: 0.11,
    by: 0.09,
    fx: 0.27,
    fy: 0.2,
    px: 2.9,
    py: 5.1,
    radiusFrac: 0.38,
    color: [224, 242, 254],
    alphaDark: 0.12,
    alphaLight: 0.24,
    cursorPull: 0.18,
  },
];

const PARTICLE_PALETTE: [number, number, number][] = [
  [125, 240, 230], // aguamarina claro
  [125, 211, 252], // cian suave
  [253, 186, 116], // ámbar cálido
  [196, 181, 253], // violeta suave
  [240, 249, 255], // luz perlada
];

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return true;
  return (
    document.documentElement.classList.contains("reduce-motion") ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isLightTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.getAttribute("data-theme") === "light";
}

function createParticles(width: number, height: number, count: number): FluidParticle[] {
  const list: FluidParticle[] = [];
  for (let i = 0; i < count; i++) {
    list.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.25,
      vy: (Math.random() - 0.5) * 0.25,
      size: 1.2 + Math.random() * 2.4,
      phase: Math.random() * Math.PI * 2,
      speed: 0.55 + Math.random() * 0.9,
      color: PARTICLE_PALETTE[i % PARTICLE_PALETTE.length],
      alpha: 0.22 + Math.random() * 0.38,
    });
  }
  return list;
}

export function SplashScreen({ visible, onStart }: SplashScreenProps) {
  const { t } = useI18n();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const startedRef = useRef(false);

  const pointerRef = useRef({
    targetX: 0.5,
    targetY: 0.5,
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    active: false,
    lastWakeX: -999,
    lastWakeY: -999,
    lastWakeAt: 0,
  });
  const wakesRef = useRef<LiquidWake[]>([]);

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

  // Arte fluido líquido / acuarela luminosa interactiva en canvas a 60fps
  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    let rafId = 0;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let lightMode = isLightTheme();
    let particles: FluidParticle[] = [];
    let lastTime = performance.now();

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      lightMode = isLightTheme();

      if (particles.length === 0) {
        particles = createParticles(width, height, 42);
      } else {
        for (const p of particles) {
          p.x = Math.min(width, Math.max(0, p.x));
          p.y = Math.min(height, Math.max(0, p.y));
        }
      }
    };

    resize();

    const drawFrame = (now: number, dt: number, staticMode: boolean) => {
      const t = staticMode ? 4.2 : now * 0.001;
      const diag = Math.hypot(width, height);
      const ptr = pointerRef.current;

      // Suavizado elástico de la posición y velocidad del cursor
      if (!staticMode) {
        const smooth = Math.min(1, dt * 6.5);
        const prevX = ptr.x;
        const prevY = ptr.y;
        ptr.x += (ptr.targetX - ptr.x) * smooth;
        ptr.y += (ptr.targetY - ptr.y) * smooth;
        ptr.vx = (ptr.x - prevX) * width;
        ptr.vy = (ptr.y - prevY) * height;
      }

      const px = ptr.x * width;
      const py = ptr.y * height;

      // 1. Lienzo base profundo o perlado según tema
      ctx.globalCompositeOperation = "source-over";
      const baseGrad = ctx.createLinearGradient(0, 0, width, height);
      if (lightMode) {
        baseGrad.addColorStop(0, "#eef6f9");
        baseGrad.addColorStop(0.5, "#e6f2f6");
        baseGrad.addColorStop(1, "#edf2f7");
      } else {
        baseGrad.addColorStop(0, "#07131a");
        baseGrad.addColorStop(0.48, "#091922");
        baseGrad.addColorStop(1, "#0b1420");
      }
      ctx.fillStyle = baseGrad;
      ctx.fillRect(0, 0, width, height);

      // 2. Capas orgánicas de acuarela luminosa / fluido líquido
      ctx.globalCompositeOperation = lightMode ? "multiply" : "screen";

      for (let i = 0; i < FLUID_BLOBS.length; i++) {
        const b = FLUID_BLOBS[i];
        let cx =
          width *
          (b.ax +
            b.bx * Math.sin(t * b.fx + b.px) +
            b.bx * 0.35 * Math.cos(t * b.fy * 1.3 + b.py));
        let cy =
          height *
          (b.ay +
            b.by * Math.cos(t * b.fy + b.py) +
            b.by * 0.35 * Math.sin(t * b.fx * 1.2 + b.px));

        if (!staticMode && ptr.active) {
          cx += (px - width * 0.5) * b.cursorPull;
          cy += (py - height * 0.5) * b.cursorPull;
        }

        const breath = 1 + 0.08 * Math.sin(t * 0.45 + b.px * 1.7);
        const radius = diag * b.radiusFrac * breath;
        const alpha = lightMode ? b.alphaLight : b.alphaDark;
        const [r, g, bl] = b.color;

        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${bl}, ${alpha.toFixed(3)})`);
        grad.addColorStop(
          0.42,
          `rgba(${r}, ${g}, ${bl}, ${(alpha * 0.48).toFixed(3)})`,
        );
        grad.addColorStop(
          0.76,
          `rgba(${r}, ${g}, ${bl}, ${(alpha * 0.12).toFixed(3)})`,
        );
        grad.addColorStop(1, `rgba(${r}, ${g}, ${bl}, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      // Reflejo líquido interactivo siguiendo suavemente el cursor
      if (!staticMode && ptr.active) {
        const cursorR = diag * 0.24;
        const cGrad = ctx.createRadialGradient(px, py, 0, px, py, cursorR);
        if (lightMode) {
          cGrad.addColorStop(0, "rgba(56, 189, 248, 0.16)");
          cGrad.addColorStop(0.5, "rgba(251, 146, 60, 0.08)");
          cGrad.addColorStop(1, "rgba(56, 189, 248, 0)");
        } else {
          cGrad.addColorStop(0, "rgba(103, 232, 249, 0.22)");
          cGrad.addColorStop(0.45, "rgba(251, 146, 60, 0.1)");
          cGrad.addColorStop(1, "rgba(45, 212, 191, 0)");
        }
        ctx.fillStyle = cGrad;
        ctx.beginPath();
        ctx.arc(px, py, cursorR, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. Corrientes sedosas de luz cáustica (velos líquidos curvos)
      ctx.globalCompositeOperation = lightMode ? "source-over" : "lighter";
      const ribbonCount = 3;
      for (let ri = 0; ri < ribbonCount; ri++) {
        const baseY = height * (0.34 + ri * 0.18);
        const amp = height * (0.065 + ri * 0.018);
        const speed = (ri % 2 === 0 ? 1 : -1) * (0.28 + ri * 0.07);
        const phase = ri * 2.15;

        ctx.beginPath();
        const step = Math.max(24, Math.round(width / 42));
        for (let x = -step; x <= width + step; x += step) {
          const nx = x / width;
          let y =
            baseY +
            Math.sin(nx * Math.PI * 2.2 + t * speed + phase) * amp +
            Math.cos(nx * Math.PI * 3.8 - t * speed * 0.7 + phase) *
              (amp * 0.38);

          if (!staticMode && ptr.active) {
            const dx = x - px;
            const dy = y - py;
            const dist = Math.hypot(dx, dy);
            if (dist < 260) {
              const influence = Math.pow(1 - dist / 260, 2);
              y += Math.sin(dist * 0.035 - t * 3.2) * influence * 22;
            }
          }

          if (x === -step) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
        }

        const rGrad = ctx.createLinearGradient(0, baseY - amp, width, baseY + amp);
        if (ri === 0) {
          rGrad.addColorStop(0, "rgba(45, 212, 191, 0)");
          rGrad.addColorStop(0.35, lightMode ? "rgba(14, 165, 233, 0.14)" : "rgba(94, 234, 212, 0.13)");
          rGrad.addColorStop(0.7, lightMode ? "rgba(249, 115, 22, 0.11)" : "rgba(251, 146, 60, 0.1)");
          rGrad.addColorStop(1, "rgba(56, 189, 248, 0)");
        } else if (ri === 1) {
          rGrad.addColorStop(0, "rgba(56, 189, 248, 0)");
          rGrad.addColorStop(0.45, lightMode ? "rgba(6, 182, 212, 0.14)" : "rgba(125, 211, 252, 0.14)");
          rGrad.addColorStop(0.8, lightMode ? "rgba(139, 92, 246, 0.1)" : "rgba(196, 181, 253, 0.1)");
          rGrad.addColorStop(1, "rgba(167, 139, 250, 0)");
        } else {
          rGrad.addColorStop(0, "rgba(251, 146, 60, 0)");
          rGrad.addColorStop(0.35, lightMode ? "rgba(251, 146, 60, 0.11)" : "rgba(253, 186, 116, 0.09)");
          rGrad.addColorStop(0.75, lightMode ? "rgba(20, 184, 166, 0.13)" : "rgba(45, 212, 191, 0.12)");
          rGrad.addColorStop(1, "rgba(45, 212, 191, 0)");
        }

        ctx.strokeStyle = rGrad;
        ctx.lineWidth = 42 + ri * 14;
        ctx.lineCap = "round";
        ctx.stroke();

        // Filamento fino de brillo sobre la corriente
        ctx.strokeStyle = lightMode
          ? "rgba(255, 255, 255, 0.24)"
          : "rgba(224, 242, 254, 0.09)";
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      // 4. Estelas suaves del cursor (ondas líquidas translúcidas)
      if (!staticMode && wakesRef.current.length > 0) {
        ctx.globalCompositeOperation = lightMode ? "source-over" : "screen";
        const nextWakes: LiquidWake[] = [];
        for (const w of wakesRef.current) {
          const age = now - w.birth;
          if (age >= w.duration) continue;
          nextWakes.push(w);

          const prog = age / w.duration;
          const eased = 1 - Math.pow(1 - prog, 2.6);
          const rad = 14 + eased * w.maxRadius;
          const fade = Math.pow(1 - prog, 2) * (lightMode ? 0.2 : 0.26);
          const [r, g, bl] = w.color;

          const wg = ctx.createRadialGradient(w.x, w.y, rad * 0.45, w.x, w.y, rad);
          wg.addColorStop(0, `rgba(${r}, ${g}, ${bl}, 0)`);
          wg.addColorStop(0.75, `rgba(${r}, ${g}, ${bl}, ${(fade * 0.55).toFixed(3)})`);
          wg.addColorStop(1, `rgba(${r}, ${g}, ${bl}, 0)`);
          ctx.fillStyle = wg;
          ctx.beginPath();
          ctx.arc(w.x, w.y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
        wakesRef.current = nextWakes;
      }

      // 5. Partículas luminosas muy sutiles que fluyen con la corriente y el cursor
      ctx.globalCompositeOperation = lightMode ? "source-over" : "lighter";
      const stepDt = Math.min(0.05, Math.max(0.008, dt));

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        if (!staticMode) {
          const angle =
            Math.sin(p.x * 0.0028 + t * 0.35 + p.phase) * Math.PI +
            Math.cos(p.y * 0.0028 - t * 0.28) * Math.PI * 0.6;
          p.vx += Math.cos(angle) * 0.025 * p.speed;
          p.vy += Math.sin(angle) * 0.025 * p.speed - 0.006;

          if (ptr.active) {
            const dx = p.x - px;
            const dy = p.y - py;
            const distSq = dx * dx + dy * dy;
            const influenceR = 175;
            if (distSq < influenceR * influenceR && distSq > 1) {
              const dist = Math.sqrt(distSq);
              const force = (1 - dist / influenceR) * 0.32;
              p.vx += (dx / dist) * force + ptr.vx * 0.015;
              p.vy += (dy / dist) * force + ptr.vy * 0.015;
            }
          }

          p.vx *= 0.965;
          p.vy *= 0.965;
          p.x += p.vx * stepDt * 60;
          p.y += p.vy * stepDt * 60;

          if (p.x < -16) p.x = width + 16;
          if (p.x > width + 16) p.x = -16;
          if (p.y < -16) p.y = height + 16;
          if (p.y > height + 16) p.y = -16;
        }

        const twinkle = 0.58 + 0.42 * Math.sin(t * 1.4 * p.speed + p.phase);
        const alpha = p.alpha * twinkle * (lightMode ? 0.65 : 0.85);
        const [r, g, bl] = p.color;

        const pg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size * 3.2);
        pg.addColorStop(0, `rgba(${r}, ${g}, ${bl}, ${alpha.toFixed(3)})`);
        pg.addColorStop(
          0.4,
          `rgba(${r}, ${g}, ${bl}, ${(alpha * 0.35).toFixed(3)})`,
        );
        pg.addColorStop(1, `rgba(${r}, ${g}, ${bl}, 0)`);

        ctx.fillStyle = pg;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // 6. Viñeta atmosférica muy sutil para enmarcar el centro y garantizar contraste
      ctx.globalCompositeOperation = "source-over";
      const vig = ctx.createRadialGradient(
        width * 0.5,
        height * 0.5,
        diag * 0.14,
        width * 0.5,
        height * 0.5,
        diag * 0.68,
      );
      if (lightMode) {
        vig.addColorStop(0, "rgba(255, 255, 255, 0.12)");
        vig.addColorStop(1, "rgba(186, 212, 226, 0.22)");
      } else {
        vig.addColorStop(0, "rgba(7, 19, 26, 0.08)");
        vig.addColorStop(1, "rgba(4, 10, 16, 0.54)");
      }
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, width, height);
    };

    const reduced = prefersReducedMotion();
    if (reduced) {
      drawFrame(performance.now(), 0.016, true);
    } else {
      const tick = (now: number) => {
        const dt = (now - lastTime) * 0.001;
        lastTime = now;
        drawFrame(now, dt, false);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    const handleResize = () => {
      resize();
      if (prefersReducedMotion()) {
        drawFrame(performance.now(), 0.016, true);
      }
    };

    const observer = new MutationObserver(() => {
      lightMode = isLightTheme();
      if (prefersReducedMotion()) {
        drawFrame(performance.now(), 0.016, true);
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });

    window.addEventListener("resize", handleResize);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
      observer.disconnect();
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

  const handlePointerMove = (e: MouseEvent<HTMLDivElement>) => {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    const ptr = pointerRef.current;
    ptr.targetX = e.clientX / w;
    ptr.targetY = e.clientY / h;
    ptr.active = true;

    const now = performance.now();
    const dx = e.clientX - ptr.lastWakeX;
    const dy = e.clientY - ptr.lastWakeY;
    if (now - ptr.lastWakeAt > 90 && dx * dx + dy * dy > 1100) {
      ptr.lastWakeAt = now;
      ptr.lastWakeX = e.clientX;
      ptr.lastWakeY = e.clientY;
      if (wakesRef.current.length < 10) {
        const useWarm = wakesRef.current.length % 3 === 0;
        wakesRef.current.push({
          x: e.clientX,
          y: e.clientY,
          birth: now,
          maxRadius: 115,
          duration: 1850,
          color: useWarm ? [251, 146, 60] : [56, 189, 248],
        });
      }
    }
  };

  const handlePointerLeave = () => {
    pointerRef.current.active = false;
  };

  const handleBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    if (wakesRef.current.length < 12) {
      wakesRef.current.push({
        x: e.clientX,
        y: e.clientY,
        birth: performance.now(),
        maxRadius: 180,
        duration: 2100,
        color: [45, 212, 191],
      });
    }
  };

  const lightMode = isLightTheme();

  return (
    <div
      role="dialog"
      aria-modal={visible}
      aria-label={t("splash.ariaLabel")}
      aria-hidden={!visible}
      onMouseMove={handlePointerMove}
      onMouseLeave={handlePointerLeave}
      onClick={handleBackdropClick}
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden px-6 transition-[opacity,transform] duration-500 ease-out ${
        visible
          ? "pointer-events-auto scale-100 opacity-100"
          : "pointer-events-none scale-[1.02] opacity-0"
      }`}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      <div
        data-tauri-drag-region
        onMouseDown={handleDragStart}
        className="absolute inset-x-0 top-0 z-10 h-16"
      />

      <div
        className={`relative z-10 flex flex-col items-center gap-10 text-center transition-transform duration-500 ease-out ${
          visible ? "translate-y-0 scale-100" : "-translate-y-3 scale-[0.97]"
        }`}
      >
        <h1
          style={{
            fontFamily: "'Pacifico', cursive",
            textShadow: lightMode
              ? "0 4px 28px rgba(14, 165, 233, 0.22), 0 1px 0 rgba(255, 255, 255, 0.85)"
              : "0 0 38px rgba(103, 232, 249, 0.34), 0 0 72px rgba(251, 146, 60, 0.16), 0 6px 24px rgba(0, 0, 0, 0.35)",
          }}
          className={`select-none px-4 py-2 text-[clamp(4.4rem,8.8vw,7.8rem)] leading-[1.12] font-normal tracking-[0.005em] ${
            lightMode ? "text-[#0f2938]" : "text-[#f7fbff]"
          }`}
        >
          Klementine
        </h1>

        <button
          ref={buttonRef}
          type="button"
          onClick={triggerStart}
          style={{
            background: lightMode
              ? "linear-gradient(135deg, rgba(255, 255, 255, 0.68) 0%, rgba(240, 249, 255, 0.48) 100%)"
              : "linear-gradient(135deg, rgba(255, 255, 255, 0.18) 0%, rgba(255, 255, 255, 0.08) 100%)",
            border: lightMode
              ? "1px solid rgba(255, 255, 255, 0.9)"
              : "1px solid rgba(255, 255, 255, 0.32)",
            boxShadow: lightMode
              ? "inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 12px 32px -10px rgba(14, 116, 144, 0.25)"
              : "inset 0 1px 0 rgba(255, 255, 255, 0.42), 0 16px 38px -12px rgba(0, 0, 0, 0.48), 0 0 28px -6px rgba(56, 189, 248, 0.28)",
          }}
          className={`group matte-press flex cursor-pointer items-center gap-3 rounded-full px-11 py-3.5 text-[clamp(15px,1.12vw,17px)] font-medium transition-all duration-200 hover:-translate-y-0.5 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300 ${
            lightMode ? "text-[#0e2a39]" : "text-white"
          }`}
        >
          <span>{t("splash.start")}</span>
          <svg
            width="17"
            height="17"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className="transition-transform duration-200 group-hover:translate-x-1"
          >
            <path
              d="M3.5 8H12.5M8.75 4.25L12.5 8L8.75 11.75"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
}
