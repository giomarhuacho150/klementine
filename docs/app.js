(() => {
    const REPO = "giomarhuacho150/klementine";
    const FALLBACK_VERSION = "v1.2.0";

    // 1. Tema claro / oscuro persistente
    const root = document.documentElement;
    const themeBtn = document.getElementById("theme-toggle");
    const savedTheme = localStorage.getItem("klementine-web-theme");
    if (savedTheme === "light" || savedTheme === "dark") {
        root.setAttribute("data-theme", savedTheme);
    }

    themeBtn?.addEventListener("click", () => {
        const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
        root.setAttribute("data-theme", next);
        localStorage.setItem("klementine-web-theme", next);
    });

    // 2. Visor interactivo de capturas
    const VIEWS = {
        portada: {
            index: "01 / 05",
            src: "screenshots/portada.png?v=1.2.0",
            alt: "Vista de Portada de Klementine v1.2.0",
            caption:
            "Portada a pantalla completa con widgets ajustables, controles directos de CPU, GPU y ventiladores, y barra inferior de perfiles.",
        },
        salud: {
            index: "02 / 05",
            src: "screenshots/salud.png?v=1.2.0",
            alt: "Vista de Salud del PC en Klementine",
            caption:
            "Diagnóstico real de batería, almacenamiento SSD/NVMe, estado térmico y procesos activos en la gráfica dedicada.",
        },
        apariencia: {
            index: "03 / 05",
            src: "screenshots/apariencia.png?v=1.2.0",
            alt: "Vista de Apariencia en Klementine",
            caption:
            "Tema adaptativo al fondo de pantalla, superficie de cristal translúcido o sólido, galería local e inicio en bandeja.",
        },
        componentes: {
            index: "04 / 05",
            src: "screenshots/componentes.png?v=1.2.0",
            alt: "Vista de Componentes en Klementine",
            caption:
            "Activación en vivo de permisos del sistema, controlador de ventiladores y grabación de pantalla sin reiniciar.",
        },
        actualizaciones: {
            index: "05 / 05",
            src: "screenshots/actualizaciones.png?v=1.2.0",
            alt: "Vista de Actualizaciones en Klementine",
            caption:
            "Comprobación directa contra GitHub Releases y acceso rápido a la comunidad y proyectos relacionados.",
        },
    };

    const tabButtons = document.querySelectorAll(".tab-btn[data-view]");
    const showcaseImg = document.getElementById("showcase-img");
    const showcaseCaption = document.getElementById("showcase-caption");
    const showcasePath = document.getElementById("showcase-path");
    const showcaseCounter = document.getElementById("showcase-counter");

    tabButtons.forEach(btn => {
        btn.addEventListener("click", () => {
            const key = btn.getAttribute("data-view");
            const view = key ? VIEWS[key] : null;
            if (!view || !showcaseImg) return;

            tabButtons.forEach(b => {
                const active = b === btn;
                b.classList.toggle("is-active", active);
                b.setAttribute("aria-selected", String(active));
            });

            showcaseImg.classList.add("is-fading");
            setTimeout(() => {
                showcaseImg.src = view.src;
                showcaseImg.alt = view.alt;
                if (showcaseCaption) showcaseCaption.textContent = view.caption;
                if (showcasePath) showcasePath.textContent = view.src;
                if (showcaseCounter) showcaseCounter.textContent = view.index;
                showcaseImg.classList.remove("is-fading");
            }, 130);
        });
    });

    // 3. Pestañas de instalación
    const installTabs = document.querySelectorAll(".install-tab[data-install]");
    const installPanels = document.querySelectorAll(".install-panel[data-panel]");

    installTabs.forEach(tab => {
        tab.addEventListener("click", () => {
            const target = tab.getAttribute("data-install");
            installTabs.forEach(t => {
                const active = t === tab;
                t.classList.toggle("is-active", active);
                t.setAttribute("aria-selected", String(active));
            });
            installPanels.forEach(panel => {
                const active = panel.getAttribute("data-panel") === target;
                panel.hidden = !active;
                panel.classList.toggle("is-active", active);
            });
        });
    });

    // 4. Botones de copiar comando
    document.querySelectorAll(".copy-btn[data-copy-target]").forEach(btn => {
        btn.addEventListener("click", async () => {
            const id = btn.getAttribute("data-copy-target");
            const codeEl = id ? document.getElementById(id) : null;
            if (!codeEl) return;

            try {
                await navigator.clipboard.writeText(codeEl.textContent.trim());
                const original = btn.textContent;
                btn.textContent = "Copiado";
                btn.classList.add("is-copied");
                setTimeout(() => {
                    btn.textContent = original;
                    btn.classList.remove("is-copied");
                }, 1600);
            } catch {
                btn.textContent = "Error";
            }
        });
    });

    // 5. Sincronizar con última Release de GitHub (>= v1.1.1)
    async function syncLatestRelease() {
        try {
            const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
                headers: { Accept: "application/vnd.github+json" },
            });
            if (!res.ok) return;
            const data = await res.json();
            const tag = typeof data.tag_name === "string" ? data.tag_name : FALLBACK_VERSION;
            const assets = Array.isArray(data.assets) ? data.assets : [];

            if (tag.localeCompare(FALLBACK_VERSION, undefined, { numeric: true }) < 0) {
                return;
            }

            const appImage = assets.find(a => /\.AppImage$/i.test(a.name));
            const deb = assets.find(a => /\.deb$/i.test(a.name));

            document.querySelectorAll("[data-release-version]").forEach(el => {
                el.textContent = tag;
            });

            if (appImage?.browser_download_url) {
                document.querySelectorAll("[data-download-appimage]").forEach(el => {
                    el.setAttribute("href", appImage.browser_download_url);
                });
                const cmdApp = document.getElementById("cmd-appimage");
                if (cmdApp) {
                    cmdApp.textContent = `chmod +x ${appImage.name} && ./${appImage.name}`;
                }
            }

            if (deb?.browser_download_url) {
                document.querySelectorAll("[data-download-deb]").forEach(el => {
                    el.setAttribute("href", deb.browser_download_url);
                });
                const cmdDeb = document.getElementById("cmd-deb");
                if (cmdDeb) {
                    cmdDeb.textContent = `sudo apt install ./${deb.name}`;
                }
            }
        } catch {
            // Mantiene los enlaces por defecto de v1.1.1
        }
    }

    syncLatestRelease();

    // 6. Animación de entrada al hacer scroll
    const reveals = document.querySelectorAll(".reveal");
    if ("IntersectionObserver" in window) {
        const observer = new IntersectionObserver(
            entries => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        entry.target.classList.add("is-visible");
                        observer.unobserve(entry.target);
                    }
                });
            },
            { threshold: 0.12 },
        );
        reveals.forEach(el => observer.observe(el));
    } else {
        reveals.forEach(el => el.classList.add("is-visible"));
    }
})();
