<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="116" height="116" />

# Klementine

**Centro de control térmico, monitor de hardware y grabador de pantalla nativo para Linux**

*Estética **Calma Satinada** · Pensado para Wayland y X11*

<p>
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest">
    <img src="https://img.shields.io/github/v/release/giomarhuacho150/klementine?style=for-the-badge&color=C9A96E&labelColor=18181B&label=Versi%C3%B3n" alt="Versión" />
  </a>
  <a href="https://github.com/giomarhuacho150/klementine/releases">
    <img src="https://img.shields.io/github/downloads/giomarhuacho150/klementine/total?style=for-the-badge&color=8B5CF6&labelColor=18181B&label=Descargas" alt="Descargas" />
  </a>
  <img src="https://img.shields.io/badge/Linux-Wayland_%7C_X11-3B82F6?style=for-the-badge&logo=linux&logoColor=white&labelColor=18181B" alt="Linux Wayland y X11" />
  <img src="https://img.shields.io/badge/Tauri_v2-Rust_%2B_React-F97316?style=for-the-badge&logo=tauri&logoColor=white&labelColor=18181B" alt="Tauri v2" />
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/giomarhuacho150/klementine?style=for-the-badge&color=22C55E&labelColor=18181B&label=Licencia" alt="Licencia MIT" />
  </a>
</p>

<p>
  <a href="https://giomarhuacho150.github.io/klementine/"><strong>🌐 Web oficial (visor interactivo)</strong></a> ·
  <a href="#-instalación"><strong>📦 Instalar</strong></a> ·
  <a href="#-complementos-y-hardware"><strong>🧩 Complementos</strong></a> ·
  <a href="#-qué-incluye"><strong>✨ Qué incluye</strong></a> ·
  <a href="docs/ARCHITECTURE.md"><strong>🏗️ Arquitectura</strong></a>
</p>

</div>

---

## 🖼️ Galería en vivo

<div align="center">
  <img src="docs/screenshots/carrusel.gif" alt="Recorrido visual de Klementine v1.1.1" width="92%" />
  <p><sub>Recorrido automático por las 6 vistas de <b>Klementine v1.1.1</b> · Haz clic en cualquier captura inferior para ampliarla o abre el <a href="https://giomarhuacho150.github.io/klementine/">visor interactivo en la web oficial</a>.</sub></p>
</div>

| Portada | Ventiladores | CPU |
| :---: | :---: | :---: |
| <a href="docs/screenshots/portada.png"><img src="docs/screenshots/portada.png" alt="Portada" width="100%" /></a> | <a href="docs/screenshots/ventiladores.png"><img src="docs/screenshots/ventiladores.png" alt="Ventiladores" width="100%" /></a> | <a href="docs/screenshots/cpu.png"><img src="docs/screenshots/cpu.png" alt="CPU" width="100%" /></a> |

| GPU (Doble gráfica / D3cold) | Consejos y diagnóstico | Ajustes y temas |
| :---: | :---: | :---: |
| <a href="docs/screenshots/gpu.png"><img src="docs/screenshots/gpu.png" alt="GPU" width="100%" /></a> | <a href="docs/screenshots/consejos.png"><img src="docs/screenshots/consejos.png" alt="Consejos" width="100%" /></a> | <a href="docs/screenshots/ajustes.png"><img src="docs/screenshots/ajustes.png" alt="Ajustes" width="100%" /></a> |

---

## 📦 Instalación

### ⚡ Opción recomendada — Universal en 1 paso *(Arch, CachyOS, Fedora, openSUSE, Ubuntu…)*

Descarga la última versión AppImage en `$HOME/.local/bin/Klementine.AppImage`, extrae el icono y crea automáticamente el acceso directo en tu menú de aplicaciones:

```bash
curl -fsSL [https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh](https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh) | bash
```

<details>
<summary><b>🐧 Debian, Ubuntu y Linux Mint (paquete <code>.deb</code>)</b></summary>
<br />

1. Descarga `Klementine_1.1.1_amd64.deb` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest).
2. Instálalo desde tu terminal o con el gestor de paquetes gráfico:

```bash
sudo apt install ./Klementine_1.1.1_amd64.deb
```

</details>

<details>
<summary><b>📁 AppImage manual (sin script)</b></summary>
<br />

Descarga `Klementine_1.1.1_amd64.AppImage` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest), dale permisos y ábrelo:

```bash
chmod +x Klementine_1.1.1_amd64.AppImage
./Klementine_1.1.1_amd64.AppImage
```

> [!TIP]
> Si usas **Gear Lever**, puedes arrastrar el `.AppImage` directamente para integrarlo con actualizaciones e icono en tu escritorio.

</details>

---

## 🧩 Complementos y hardware

Klementine funciona de serie en **cualquier distribución Linux** para telemetría en vivo, diagnóstico local, grabador de pantalla y personalización visual.

> [!NOTE]
> No necesitas configurar nada en la terminal: abre **Ajustes → Componentes** dentro de Klementine para instalar, activar o reparar cada complemento en un clic con ventana gráfica de contraseña.

| Complemento | Qué desbloquea | Activación |
| :--- | :--- | :--- |
| **`klementine-helper` + Polkit** | Cambia perfiles térmicos, límites de CPU y ventiladores sin pedir contraseña cada vez. | **1 clic** en *Ajustes → Componentes* |
| **`linuwu_sense`** | Driver de kernel para control de ventiladores y límite de batería al 80% en portátiles compatibles (Acer Nitro / Predator). | **1 clic** en *Ajustes → Componentes* |
| **`gpu-screen-recorder` + `ffmpeg`** | Grabación fluida por hardware en MP4 universal (pantalla, audio del sistema, micrófono o ambos) y exportación a GIF. | **1 clic** en *Ajustes → Componentes* |
| **`nvidia-smi`** *(opcional)* | Telemetría detallada de temperatura, VRAM, relojes y procesos en gráficas NVIDIA respetando reposo `D3cold`. | Incluido con el driver NVIDIA |

---

## ✨ Qué incluye

Haz clic en cada sección para explorar los detalles:

<details open>
<summary><b>🎨 Estética Calma Satinada y Portada personalizable</b></summary>
<br />

- Tres modos de apariencia de baja fatiga visual: **Carbón mate**, **Claro mate** y **Adaptativo** según tu fondo de pantalla.
- Superficies translúcidas con textura satinada, cifras estables (`tabular-nums`) y bienvenida minimalista.
- Galería de portadas locales con fondo predeterminado integrado offline y creador visual de **Combinaciones** (procesador + ventiladores).

</details>

<details>
<summary><b>🌀 Control térmico, CPU por núcleo y GPU dual</b></summary>
<br />

- **Ventiladores:** modos `Auto`, `Brisa 50%`, `Turbo 100%` y `Manual` independiente o enlazado, con RPM e historial en vivo.
- **CPU:** perfiles `Eco`, `Gaming 90%`, `Turbo 100%` y `Manual`, actividad por núcleo (potentes y de ahorro), consumo en vatios y Top 4 de procesos.
- **GPU:** selector integrado para equipos con doble gráfica (dGPU / iGPU), soporte para gráfica única y respeto total al estado `D3cold`.

</details>

<details>
<summary><b>🎬 Grabador GPU, Modo Píldora HUD y Consejos</b></summary>
<br />

- **Grabador de pantalla:** captura acelerada por hardware con pausa, acceso directo a carpeta y controles en Portada y en la cápsula flotante **Modo Píldora**.
- **Consejos:** auditoría local multi-muestra en 5 áreas (*Térmica, Ventilación, Batería, Memoria/Disco y GPU*) con puntuación sobre 100 e informe copiable.
- **Actualizador integrado:** comprobación frente a GitHub Releases desde *Ajustes → Actualizaciones* con notas renderizadas en Markdown.

</details>

---

<details>
<summary><b>🛠️ Compilar desde el código fuente (desarrolladores)</b></summary>
<br />

Requisitos previos: **Rust** (estable), **Node.js 20+**, **pnpm** y dependencias de sistema de [Tauri v2 para Linux](https://v2.tauri.app/start/prerequisites/).

```bash
git clone [https://github.com/giomarhuacho150/klementine.git](https://github.com/giomarhuacho150/klementine.git)
cd klementine
pnpm install

# Desarrollo
pnpm tauri dev

# Tests unitarios de Rust y build del frontend
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build

# Generar instaladores (.AppImage y .deb)
NO_STRIP=true pnpm tauri build --bundles deb,appimage
```

Consulta la documentación interna en [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

</details>

---

<div align="center">

Distribuido bajo licencia **[MIT](LICENSE)** · Creado por **[Giomar Huacho](https://github.com/giomarhuacho150)**

</div>
