/**
 * URL oficial del repositorio de Klementine.
 * Cambia esta única constante para actualizar todos los enlaces y la API de GitHub Releases.
 */
const GITHUB_REPO_URL = "https://github.com/klementine-app/klementine";

(() => {
  "use strict";

  const REPO_URL = GITHUB_REPO_URL.replace(/\/+$/, "");

  const SCENES = {
    cyan: {
      label: "Escena Cian",
      themeColor: "#0b0e11",
      accent: "#5ce1e6",
    },
    violet: {
      label: "Escena Violeta",
      themeColor: "#0d0b12",
      accent: "#c084fc",
    },
    amber: {
      label: "Escena Ámbar",
      themeColor: "#100e09",
      accent: "#f6d55c",
    },
  };

  function parseGitHubRepo(url) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname !== "github.com") return null;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length < 2) return null;
      return {
        owner: parts[0],
        repo: parts[1].replace(/\.git$/i, ""),
      };
    } catch {
      return null;
    }
  }

  function applyRepositoryLinks() {
    const links = {
      repo: REPO_URL,
      releases: `${REPO_URL}/releases`,
      issues: `${REPO_URL}/issues`,
      changelog: `${REPO_URL}/blob/main/CHANGELOG.md`,
    };

    document.querySelectorAll("[data-repo-link]").forEach((anchor) => {
      const key = anchor.getAttribute("data-repo-link");
      if (key && links[key]) {
        anchor.setAttribute("href", links[key]);
      }
    });

    const helperCode = document.getElementById("code-helper");
    if (helperCode) {
      helperCode.textContent =
        `git clone ${REPO_URL}.git\n` +
        "cd klementine\n" +
        "sudo ./scripts/install-helper.sh";
    }
  }

  function updateFavicon(accentHex) {
    const link = document.querySelector('link[rel="icon"]');
    if (!link) return;
    const encoded = encodeURIComponent(accentHex);
    link.setAttribute(
      "href",
      `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='18' fill='%23111317'/%3E%3Ccircle cx='32' cy='32' r='16' fill='none' stroke='${encoded}' stroke-width='4.5'/%3E%3Ccircle cx='32' cy='32' r='6' fill='${encoded}'/%3E%3C/svg%3E`,
    );
  }

  function initAdaptiveThemeDemo() {
    const buttons = Array.from(document.querySelectorAll("[data-scene-btn]"));
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    const sceneLabel = document.getElementById("mock-scene-label");

    function setScene(sceneKey, persist) {
      const key = Object.prototype.hasOwnProperty.call(SCENES, sceneKey) ? sceneKey : "cyan";
      const meta = SCENES[key];

      document.documentElement.dataset.scene = key;

      buttons.forEach((btn) => {
        const isActive = btn.getAttribute("data-scene-btn") === key;
        btn.classList.toggle("is-active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
      });

      if (metaTheme) {
        metaTheme.setAttribute("content", meta.themeColor);
      }

      if (sceneLabel) {
        sceneLabel.textContent = meta.label;
      }

      updateFavicon(meta.accent);

      if (persist) {
        try {
          window.localStorage.setItem("klementine.web.scene", key);
        } catch {
          // Modo privado o almacenamiento bloqueado
        }
      }
    }

    let initialScene = "cyan";
    try {
      const saved = window.localStorage.getItem("klementine.web.scene");
      if (saved && Object.prototype.hasOwnProperty.call(SCENES, saved)) {
        initialScene = saved;
      }
    } catch {
      // Sin acceso a localStorage
    }

    setScene(initialScene, false);

    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-scene-btn");
        if (key) setScene(key, true);
      });
    });
  }

  async function initLatestRelease() {
    const repoInfo = parseGitHubRepo(REPO_URL);
    if (!repoInfo) return;

    const appImageLink = document.getElementById("download-appimage");
    const debLink = document.getElementById("download-deb");
    const badgeText = document.getElementById("release-badge-text");
    const versionSpans = document.querySelectorAll("[data-release-version]");
    const releasesFallback = `${REPO_URL}/releases`;

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);

    try {
      const apiUrl = `https://api.github.com/repos/${repoInfo.owner}/${repoInfo.repo}/releases/latest`;
      const response = await fetch(apiUrl, {
        headers: { Accept: "application/vnd.github+json" },
        signal: controller.signal,
      });

      if (!response.ok) {
        return;
      }

      const release = await response.json();
      const tag = typeof release.tag_name === "string" ? release.tag_name.trim() : "";
      const releasePage =
        typeof release.html_url === "string" && release.html_url
          ? release.html_url
          : releasesFallback;
      const assets = Array.isArray(release.assets) ? release.assets : [];

      const appImageAsset = assets.find(
        (asset) =>
          typeof asset.name === "string" &&
          /\.appimage$/i.test(asset.name) &&
          typeof asset.browser_download_url === "string",
      );

      const debAsset = assets.find(
        (asset) =>
          typeof asset.name === "string" &&
          /\.deb$/i.test(asset.name) &&
          typeof asset.browser_download_url === "string",
      );

      if (appImageLink) {
        appImageLink.setAttribute(
          "href",
          appImageAsset ? appImageAsset.browser_download_url : releasePage,
        );
      }

      if (debLink) {
        debLink.setAttribute(
          "href",
          debAsset ? debAsset.browser_download_url : releasePage,
        );
      }

      if (tag) {
        const displayVersion = tag.startsWith("v") ? tag : `v${tag}`;
        if (badgeText) {
          badgeText.textContent = `Última versión · ${displayVersion}`;
        }
        versionSpans.forEach((el) => {
          el.textContent = displayVersion;
        });
      }
    } catch {
      // Fallback silencioso a la página de Releases si no hay publicación o no hay red
    } finally {
      window.clearTimeout(timer);
    }
  }

  function initScreenshotFallbacks() {
    const slots = document.querySelectorAll("[data-screenshot-slot]");

    slots.forEach((slot) => {
      const img = slot.querySelector("[data-screenshot-img]");
      if (!img) return;

      const showFallback = () => slot.classList.add("is-fallback");
      const showImage = () => slot.classList.remove("is-fallback");

      img.addEventListener("error", showFallback);
      img.addEventListener("load", () => {
        if (img.naturalWidth > 0) {
          showImage();
        } else {
          showFallback();
        }
      });

      if (img.complete) {
        if (img.naturalWidth > 0) {
          showImage();
        } else {
          showFallback();
        }
      }
    });
  }

  function initGalleryTabs() {
    const tabs = Array.from(document.querySelectorAll("[data-gallery-tab]"));
    const panels = Array.from(document.querySelectorAll("[data-gallery-panel]"));

    if (!tabs.length || !panels.length) return;

    function activateTab(tabKey, focusTab) {
      tabs.forEach((tab) => {
        const isSelected = tab.getAttribute("data-gallery-tab") === tabKey;
        tab.classList.toggle("is-active", isSelected);
        tab.setAttribute("aria-selected", String(isSelected));
        tab.setAttribute("tabindex", isSelected ? "0" : "-1");
        if (isSelected && focusTab) {
          tab.focus();
        }
      });

      panels.forEach((panel) => {
        const isActive = panel.getAttribute("data-gallery-panel") === tabKey;
        panel.classList.toggle("is-active", isActive);
        panel.hidden = !isActive;
      });
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => {
        const key = tab.getAttribute("data-gallery-tab");
        if (key) activateTab(key, false);
      });

      tab.addEventListener("keydown", (event) => {
        let nextIndex = -1;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
        if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
        if (event.key === "Home") nextIndex = 0;
        if (event.key === "End") nextIndex = tabs.length - 1;

        if (nextIndex !== -1) {
          event.preventDefault();
          const nextKey = tabs[nextIndex].getAttribute("data-gallery-tab");
          if (nextKey) activateTab(nextKey, true);
        }
      });
    });
  }

  function initCopyButtons() {
    const buttons = document.querySelectorAll("[data-copy-target]");

    async function copyText(text) {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }

    buttons.forEach((button) => {
      let resetTimer = null;

      button.addEventListener("click", async () => {
        const targetId = button.getAttribute("data-copy-target");
        const codeEl = targetId ? document.getElementById(targetId) : null;
        if (!codeEl) return;

        try {
          await copyText(codeEl.textContent || "");
          button.textContent = "Copiado";
          button.classList.add("is-copied");
          if (resetTimer) window.clearTimeout(resetTimer);
          resetTimer = window.setTimeout(() => {
            button.textContent = "Copiar";
            button.classList.remove("is-copied");
          }, 1800);
        } catch {
          button.textContent = "Error";
          if (resetTimer) window.clearTimeout(resetTimer);
          resetTimer = window.setTimeout(() => {
            button.textContent = "Copiar";
          }, 1800);
        }
      });
    });
  }

  function initMobileMenu() {
    const toggle = document.getElementById("nav-menu-toggle");
    const drawer = document.getElementById("mobile-drawer");
    if (!toggle || !drawer) return;

    function setOpen(open) {
      drawer.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute(
        "aria-label",
        open ? "Cerrar menú de navegación" : "Abrir menú de navegación",
      );
    }

    toggle.addEventListener("click", () => {
      setOpen(drawer.hidden);
    });

    drawer.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setOpen(false));
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !drawer.hidden) {
        setOpen(false);
        toggle.focus();
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 720 && !drawer.hidden) {
        setOpen(false);
      }
    });
  }

  function initScrollReveal() {
    const elements = document.querySelectorAll(".reveal");
    if (!elements.length) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion || typeof IntersectionObserver === "undefined") {
      elements.forEach((el) => el.classList.add("is-visible"));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -36px 0px" },
    );

    elements.forEach((el) => observer.observe(el));
  }

  function initCardSpotlight() {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    document.querySelectorAll(".km-spotlight").forEach((card) => {
      card.addEventListener("pointermove", (event) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--spot-x", `${event.clientX - rect.left}px`);
        card.style.setProperty("--spot-y", `${event.clientY - rect.top}px`);
      });
    });
  }

  applyRepositoryLinks();
  initAdaptiveThemeDemo();
  initScreenshotFallbacks();
  initGalleryTabs();
  initCopyButtons();
  initMobileMenu();
  initScrollReveal();
  initCardSpotlight();
  initLatestRelease();
})();
