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

    // 2. Visor interactivo de capturas (v1.2.0)
    const VIEWS = {
        portada: {
            title: "Portada",
            src: "screenshots/portada.png?v=1.2.0",
            alt: "Portada de Klementine v1.2.0 con widgets de hardware y dock inferior",
            caption:
                "Fondo a pantalla completa con widgets redimensionables de CPU, GPU, ventiladores y sistema, junto al dock inferior de perfiles, grabador y Modo Píldora.",
        },
        salud: {
            title: "Salud del PC",
            src: "screenshots/salud.png?v=1.2.0",
            alt: "Panel de Ajustes en Salud del PC de Klementine v1.2.0",
            caption:
                "Diagnóstico local de batería, desgaste y espacio SSD/NVMe, estado térmico, memoria y procesos activos en la gráfica dedicada.",
        },
        apariencia: {
            title: "Apariencia",
            src: "screenshots/apariencia.png?v=1.2.0",
            alt: "Panel de Ajustes en Apariencia de Klementine v1.2.0",
            caption:
                "Tema adaptativo al fondo de pantalla, superficie de cristal translúcido o sólido, galería de fondos e inicio minimizado en bandeja.",
        },
        componentes: {
            title: "Componentes",
            src: "screenshots/componentes.png?v=1.2.0",
            alt: "Panel de Ajustes en Componentes de Klementine v1.2.0",
            caption:
                "Activación en 1 clic de permisos del sistema por Polkit, controlador de ventiladores linuwu_sense y dependencias de grabación.",
        },
        actualizaciones: {
            title: "Actualizaciones",
            src: "screenshots/actualizaciones.png?v=1.2.0",
            alt: "Panel de Ajustes en Actualizaciones de Klementine v1.2.0",
            caption:
                "Comprobación directa contra GitHub Releases para paquetes AppImage y .deb, junto a enlaces al repositorio y Clementine.",
        },
    };

    const segButtons = Array.from(document.querySelectorAll(".seg-btn[data-view]"));
    const showcaseImg = document.getElementById("showcase-img");
    const showcaseTitle = document.getElementById("showcase-title");
    const showcaseCaption = document.getElementById("showcase-caption");
    let fadeTimer = null;

    // Precarga discreta del resto de capturas para cambios inmediatos
    Object.values(VIEWS).forEach((view, idx) => {
        if (idx === 0) return;
        const img = new Image();
        img.src = view.src;
    });

    function selectView(btn) {
        const key = btn.getAttribute("data-view");
        const view = key ? VIEWS[key] : null;
        if (!view || !showcaseImg) return;

        segButtons.forEach(b => {
            const active = b === btn;
            b.classList.toggle("is-active", active);
            b.setAttribute("aria-selected", String(active));
        });

        if (fadeTimer) clearTimeout(fadeTimer);
        showcaseImg.classList.add("is-fading");

        fadeTimer = setTimeout(() => {
            showcaseImg.src = view.src;
            showcaseImg.alt = view.alt;
            if (showcaseTitle) showcaseTitle.textContent = view.title;
            if (showcaseCaption) showcaseCaption.textContent = view.caption;
            showcaseImg.classList.remove("is-fading");
        }, 100);
    }

    segButtons.forEach((btn, index) => {
        btn.addEventListener("click", () => selectView(btn));
        btn.addEventListener("keydown", event => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            event.preventDefault();
            const delta = event.key === "ArrowRight" ? 1 : -1;
            const nextBtn = segButtons[(index + delta + segButtons.length) % segButtons.length];
            nextBtn.focus();
            selectView(nextBtn);
        });
    });

    // 3. Pestañas de instalación
    const installTabs = Array.from(document.querySelectorAll(".install-tab[data-install]"));
    const installPanels = Array.from(document.querySelectorAll(".install-panel[data-panel]"));

    function selectInstallTab(tab) {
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
    }

    installTabs.forEach((tab, index) => {
        tab.addEventListener("click", () => selectInstallTab(tab));
        tab.addEventListener("keydown", event => {
            if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
            event.preventDefault();
            const delta = event.key === "ArrowRight" ? 1 : -1;
            const nextTab = installTabs[(index + delta + installTabs.length) % installTabs.length];
            nextTab.focus();
            selectInstallTab(nextTab);
        });
    });

    // 4. Botones de copiar comando
    async function copyText(text) {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return;
        }
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
    }

    document.querySelectorAll(".copy-btn[data-copy-target]").forEach(btn => {
        let resetTimer = null;
        btn.addEventListener("click", async () => {
            const id = btn.getAttribute("data-copy-target");
            const codeEl = id ? document.getElementById(id) : null;
            if (!codeEl) return;

            try {
                await copyText(codeEl.textContent.trim());
                btn.textContent = "Copiado";
                btn.classList.add("is-copied");
                if (resetTimer) clearTimeout(resetTimer);
                resetTimer = setTimeout(() => {
                    btn.textContent = "Copiar";
                    btn.classList.remove("is-copied");
                }, 1600);
            } catch {
                btn.textContent = "Error";
            }
        });
    });

    // 5. Sincronizar enlaces con la última Release de GitHub (>= v1.2.0)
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
            // Mantiene los enlaces por defecto de v1.2.0
        }
    }

    syncLatestRelease();
})();
