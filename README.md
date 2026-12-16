<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="108" height="108" />

# Klementine

**Centro de control de hardware, telemetría y grabación de pantalla nativo para Linux**

<sub>v1.2.0 · Portátiles y sobremesa · Wayland y X11 · Rust + Tauri v2 · Licencia MIT</sub>

<p>
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest"><strong>Descargar v1.2.0</strong></a> ·
  <a href="#instalación"><strong>Instalación</strong></a> ·
  <a href="#qué-ofrece-v120"><strong>Novedades</strong></a> ·
  <a href="#módulos-y-compatibilidad"><strong>Compatibilidad</strong></a> ·
  <a href="CHANGELOG.md"><strong>Historial de cambios</strong></a>
</p>

</div>

---

## Capturas

<p align="center">
  <img src="docs/screenshots/portada.png" alt="Portada de Klementine v1.2.0 con controles directos de CPU, GPU y ventiladores" width="100%" />
</p>

<details>
<summary>Ver panel de Ajustes (Salud del PC, Apariencia, Componentes y Actualizaciones)</summary>

| Salud del PC | Apariencia |
| :---: | :---: |
| ![Salud del PC](docs/screenshots/salud.png) | ![Apariencia](docs/screenshots/apariencia.png) |

| Componentes | Actualizaciones |
| :---: | :---: |
| ![Componentes](docs/screenshots/componentes.png) | ![Actualizaciones](docs/screenshots/actualizaciones.png) |

</details>

---

## Qué ofrece v1.2.0

Klementine reúne el control térmico, la telemetría esencial y la grabación de pantalla en una interfaz limpia de cristal esmerilado sobre tu propio fondo de pantalla, pensada tanto para portátiles Linux (incluyendo equipos con doble gráfica) como para ordenadores de sobremesa.

- **Portada a pantalla completa:** tu galería local de fondos ocupa toda la ventana de borde a borde, con tarjetas flotantes de cristal esmerilado legibles incluso sobre imágenes claras.
- **Widgets arrastrables y escalables:** activa **Editar portada** para mostrar u ocultar tarjetas (`CPU`, `GPU`, `Ventiladores`, `Sistema`, `Control CPU`, `Reloj`), recolocarlas libremente con guías magnéticas de simetría y ajustar el tamaño de cada una sin perder sus posiciones al cambiar de resolución.
- **Control directo sin salir de Portada:**
  - **CPU desplegable:** consumo, temperatura y acceso directo a `Silencio 50%`, `Equilibrado 90%`, `Turbo 100%` y `Modo Turbo`.
  - **GPU desplegable:** telemetría unificada para gráfica dedicada e integrada (VRAM, consumo, frecuencias y estado), respetando el reposo profundo `D3cold` en portátiles híbridos y adaptándose limpiamente a equipos con una sola GPU.
  - **Ventiladores interactivos:** lectura RPM en vivo y cambio inmediato entre `Auto`, `Brisa`, `Turbo` y `Manual` con deslizador en la propia tarjeta.
  - **Barra inferior con perfiles rápidos:** perfiles de energía, límite de batería al 80%, `Max Fan`, menú flotante de **Perfiles rápidos** editables y botón de grabación.
- **Modo Píldora flotante:** cápsula translúcida siempre visible con CPU, GPU, RPM, cambio de perfil y control de grabación en un clic.
- **Ajustes en 4 secciones:**
  - **Salud del PC:** escaneo real en vivo de batería, almacenamiento SSD/NVMe, estado térmico y procesos en GPU dedicada.
  - **Apariencia:** modo `Adaptativo`, `Oscuro` o `Claro`, galería local de fondos y opciones esenciales de inicio y bandeja del sistema.
  - **Componentes:** activación y actualización en 1 clic de permisos del sistema, controlador de ventiladores y grabación de pantalla sin reiniciar la app.
  - **Actualizaciones:** comprobación directa frente a GitHub Releases.

---

## Instalación

### Universal en 1 paso (AppImage)

Compatible con Arch Linux, CachyOS, Fedora, openSUSE, Ubuntu y la mayoría de distribuciones x86_64. Instala la última versión en `$HOME/.local/bin/Klementine.AppImage`, extrae el icono y crea el acceso en tu menú de aplicaciones:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

<details>
<summary><strong>Debian, Ubuntu y Linux Mint (.deb)</strong></summary>
<br />

Descarga `Klementine_1.2.0_amd64.deb` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) e instálalo:

```bash
sudo apt install ./Klementine_1.2.0_amd64.deb
```

</details>

<details>
<summary><strong>AppImage manual (sin script)</strong></summary>
<br />

Descarga `Klementine_1.2.0_amd64.AppImage` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest), dale permisos de ejecución y ábrelo:

```bash
chmod +x Klementine_1.2.0_amd64.AppImage
./Klementine_1.2.0_amd64.AppImage
```

Si utilizas Gear Lever, puedes arrastrar el `.AppImage` directamente para integrarlo en tu escritorio.

</details>

---

## Módulos y compatibilidad

Klementine funciona de serie en cualquier equipo Linux (sobremesa o portátil, Wayland o X11) para telemetría en vivo, diagnóstico de salud, personalización de portada y bandeja del sistema.

Si el equipo no dispone de controlador de ventiladores o gráfica dedicada, la interfaz se adapta automáticamente sin errores ni controles rotos. Los módulos opcionales se activan desde **Ajustes → Componentes** con diálogo gráfico de contraseña:

| Módulo | Función | Activación |
| :--- | :--- | :--- |
| **Permisos del sistema** (`klementine-helper` + Polkit) | Aplica perfiles de energía, límites de CPU y ventiladores sin ejecutar la interfaz como `root`, con detección automática de actualizaciones del asistente. | 1 clic en *Ajustes → Componentes* |
| **Controlador de ventiladores** (`linuwu_sense`) | Control manual de curvas de ventilador y límite de carga de batería al 80% en portátiles con soporte de kernel. | 1 clic en *Ajustes → Componentes* |
| **Grabación de pantalla** (`gpu-screen-recorder` + `ffmpeg`) | Captura acelerada por hardware en MP4 compatible (`h264`, `yuv420p`) con pausa, audio del sistema o micrófono y acceso rápido a grabaciones. | 1 clic en *Ajustes → Componentes* |

---

## Compilar desde el código fuente

Requisitos: Rust estable, Node.js 20+, `pnpm` y dependencias de sistema de [Tauri v2 para Linux](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/giomarhuacho150/klementine.git
cd klementine
pnpm install

# Desarrollo
pnpm tauri dev

# Verificación de frontend y tests de Rust
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml

# Empaquetar instaladores para Linux (.deb y .AppImage)
NO_STRIP=true pnpm tauri build --bundles deb,appimage
```

---

<div align="center">
  Distribuido bajo licencia <a href="LICENSE">MIT</a> · Otros proyectos: <a href="https://github.com/giomarhuacho150/Clementine">Clementine</a>
</div>
