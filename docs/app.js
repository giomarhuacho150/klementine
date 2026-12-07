const GITHUB_OWNER = "giomarhuacho150";
const GITHUB_REPO = "klementine";
const RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

const VIEWS = {
  portada: {
    index: "01 / 05",
    src: "screenshots/portada.png",
    alt: "Vista Portada de Klementine con galería local, CPU, GPU, ventiladores y batería",
    caption:
    "<strong>Portada:</strong> resumen instantáneo de CPU, GPU, RPM, presets rápidos, límite de batería al 80% y galería personal con extracción cromática.",
  },
  ventiladores: {
    index: "02 / 05",
    src: "screenshots/ventiladores.png",
    alt: "Vista Ventiladores de Klementine con gráficas en vivo de RPM",
    caption:
    "<strong>Ventiladores:</strong> gráficas en vivo de RPM para CPU y GPU con control Auto, Brisa 50%, Turbo o ajuste manual.",
  },
  cpu: {
    index: "03 / 05",
    src: "screenshots/cpu.png",
    alt: "Vista CPU de Klementine mostrando actividad por núcleo y consumo RAPL",
    caption:
    "<strong>CPU:</strong> actividad por núcleo de rendimiento y ahorro, frecuencias en vivo, consumo energético RAPL y límite de potencia.",
  },
  gpu: {
    index: "04 / 05",
    src: "screenshots/gpu.png",
    alt: "Vista GPU de Klementine con detección híbrida y respeto a D3cold",
    caption:
    "<strong>GPU:</strong> detección de topologías híbridas iGPU + dGPU respetando el estado D3cold para no despertar la gráfica dedicada innecesariamente.",
  },
  diagnostico: {
    index: "05 / 05",
    src: "screenshots/diagnostico.png",
    alt: "Vista Consejos y diagnóstico local de Klementine",
    caption:
    "<strong>Consejos y diagnóstico:</strong> auditoría 100% local en Rust sobre 5 áreas con puntuación 0–100 y acciones directas.",
  },
};

/* 1. Selector de tema (Carbón / Ámbar / Claro) */
const themeButtons = document.querySelectorAll("[data-theme-set]");
const savedTheme = localStorage.getItem("klementine-web-theme");

function applyTheme(theme) {
  if (!["carbon", "amber", "light"].includes(theme)) return;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("klementine-web-theme", theme);
  themeButtons.forEach((btn) => {
    const active = btn.dataset.themeSet === theme;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

if (savedTheme) applyTheme(savedTheme);
themeButtons.forEach((btn) => {
  btn.addEventListener("click", () => applyTheme(btn.dataset.themeSet));
});

/* 2. Selector interactivo de capturas */
const viewButtons = document.querySelectorAll("[data-view]");
const showcaseImg = document.getElementById("showcase-img");
const showcaseCaption = document.getElementById("showcase-caption");
const showcaseFile = document.getElementById("showcase-file");
const viewCounter = document.getElementById("view-counter");

viewButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.dataset.view;
    const item = VIEWS[key];
    if (!item || !showcaseImg) return;

    viewButtons.forEach((b) => {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });

    showcaseImg.classList.add("is-switching");
    setTimeout(() => {
      showcaseImg.src = item.src;
      showcaseImg.alt = item.alt;
      showcaseCaption.innerHTML = item.caption;
      showcaseFile.textContent = item.src;
      viewCounter.textContent = item.index;
      showcaseImg.classList.remove("is-switching");
    }, 110);
  });
});

/* 3. Botones de copiar comandos */
document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const target = document.getElementById(btn.dataset.copy);
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.textContent.trim());
      const prev = btn.textContent;
      btn.textContent = "Copiado";
      btn.classList.add("is-copied");
      setTimeout(() => {
        btn.textContent = prev;
        btn.classList.remove("is-copied");
      }, 1600);
    } catch {
      btn.textContent = "Error";
    }
  });
});

/* 4. Sincronización automática con la última Release real de tu GitHub */
async function syncLatestRelease() {
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return;
    const data = await res.json();
    const tag = data.tag_name;
    const assets = Array.isArray(data.assets) ? data.assets : [];

    if (tag) {
      const versionLabel = document.getElementById("version-label");
      if (versionLabel) versionLabel.textContent = tag;
      document.querySelectorAll("[data-version-tag]").forEach((el) => {
        el.textContent = tag;
      });
    }

    const appImage = assets.find((a) => a.name.endsWith(".AppImage"));
    const deb = assets.find((a) => a.name.endsWith(".deb"));
    const btnAppImage = document.getElementById("btn-appimage");
    const btnDeb = document.getElementById("btn-deb");

    if (appImage?.browser_download_url && btnAppImage) {
      btnAppImage.href = appImage.browser_download_url;
    }
    if (deb?.browser_download_url && btnDeb) {
      btnDeb.href = deb.browser_download_url;
    }
  } catch {
    // Mantiene los enlaces directos a v1.1.0 como respaldo seguro
  }
}

syncLatestRelease();
