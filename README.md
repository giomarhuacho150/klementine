<div align="center">

<img src="docs/assets/klementine-icon.png" alt="Klementine" width="108" height="108" />

# Klementine

**Centro de control térmico, monitor de hardware y grabador de pantalla nativo para Linux**

<sub>v1.1.1 · Wayland y X11 · Rust + Tauri v2 · Licencia MIT</sub>

<p>
  <a href="https://giomarhuacho150.github.io/klementine/"><strong>Web oficial</strong></a> ·
  <a href="https://github.com/giomarhuacho150/klementine/releases/latest"><strong>Descargar v1.1.1</strong></a> ·
  <a href="#instalación"><strong>Instalación</strong></a> ·
  <a href="#complementos-y-hardware"><strong>Complementos</strong></a> ·
  <a href="docs/ARCHITECTURE.md"><strong>Arquitectura</strong></a>
</p>

</div>

---

## Vista previa

<div align="center">
  <img src="docs/screenshots/carrusel.gif" alt="Recorrido visual de Klementine v1.1.1" width="94%" />
  <p><sub>Recorrido por las seis vistas de Klementine v1.1.1. Haz clic en cualquier captura inferior para abrirla a tamaño completo o prueba el <a href="https://giomarhuacho150.github.io/klementine/">visor en la web oficial</a>.</sub></p>
</div>

| Portada | Ventiladores | CPU |
| :---: | :---: | :---: |
| <a href="docs/screenshots/portada.png"><img src="docs/screenshots/portada.png" alt="Portada" width="100%" /></a> | <a href="docs/screenshots/ventiladores.png"><img src="docs/screenshots/ventiladores.png" alt="Ventiladores" width="100%" /></a> | <a href="docs/screenshots/cpu.png"><img src="docs/screenshots/cpu.png" alt="CPU" width="100%" /></a> |

| GPU | Consejos | Ajustes |
| :---: | :---: | :---: |
| <a href="docs/screenshots/gpu.png"><img src="docs/screenshots/gpu.png" alt="GPU" width="100%" /></a> | <a href="docs/screenshots/consejos.png"><img src="docs/screenshots/consejos.png" alt="Consejos" width="100%" /></a> | <a href="docs/screenshots/ajustes.png"><img src="docs/screenshots/ajustes.png" alt="Ajustes" width="100%" /></a> |

---

## Instalación

### Universal en 1 paso (AppImage)

Funciona en Arch Linux, CachyOS, Fedora, openSUSE, Ubuntu y la mayoría de distribuciones x86_64. Descarga la última versión en `$HOME/.local/bin/Klementine.AppImage`, extrae el icono y crea el acceso en tu menú de aplicaciones:

```bash
curl -fsSL [https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh](https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh) | bash
```

<details>
<summary><strong>Debian, Ubuntu y Linux Mint (.deb)</strong></summary>
<br />

Descarga `Klementine_1.1.1_amd64.deb` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest) e instálalo:

```bash
sudo apt install ./Klementine_1.1.1_amd64.deb
```

</details>

<details>
<summary><strong>AppImage manual (sin script)</strong></summary>
<br />

Descarga `Klementine_1.1.1_amd64.AppImage` desde [GitHub Releases](https://github.com/giomarhuacho150/klementine/releases/latest), dale permisos y ejecútalo:

```bash
chmod +x Klementine_1.1.1_amd64.AppImage
./Klementine_1.1.1_amd64.AppImage
```

Si usas Gear Lever, puedes arrastrar el `.AppImage` directamente para integrarlo en el menú.

</details>

---

## Complementos y hardware

Klementine funciona de serie en cualquier distribución Linux para telemetría en vivo, diagnóstico local, grabador de pantalla y temas.

Las funciones de control de hardware y grabación se gestionan desde **Ajustes → Componentes** dentro de la propia aplicación, mediante ventana gráfica de contraseña y sin usar la terminal.

| Complemento | Función | Activación |
| :--- | :--- | :--- |
| `klementine-helper` + Polkit | Cambia perfiles térmicos, límites de CPU y ventiladores sin pedir contraseña cada vez. | 1 clic en *Ajustes → Componentes* |
| `linuwu_sense` | Driver de kernel para control de ventiladores y límite de batería al 80% en portátiles compatibles (Acer Nitro / Predator). | 1 clic en *Ajustes → Componentes* |
| `gpu-screen-recorder` + `ffmpeg` | Grabación de pantalla por hardware en MP4 (pantalla, audio del sistema, micrófono o ambos) y exportación a GIF. | 1 clic en *Ajustes → Componentes* |
| `nvidia-smi` *(opcional)* | Lectura de temperatura, VRAM, frecuencias y procesos en gráficas NVIDIA respetando el reposo `D3cold`. | Incluido con el driver NVIDIA |

---

## Qué incluye

<details open>
<summary><strong>Estética Calma Satinada y Portada</strong></summary>
<br />

- Modos **Carbón mate**, **Claro mate** y **Adaptativo** según tu fondo de pantalla, con superficies translúcidas y cifras tabulares.
- Galería local de portadas con fondo predeterminado integrado offline.
- Control rápido de perfiles (`Silencio`, `Equilibrado`, `Turbo`), límite de batería al 80%, `Max Fan` y **Combinaciones** personalizadas de procesador y ventiladores.

</details>

<details>
<summary><strong>Ventiladores, CPU y GPU</strong></summary>
<br />

- **Ventiladores:** modos `Auto`, `Brisa 50%`, `Turbo 100%` y `Manual` (independiente o enlazado) con lectura RPM e historial en vivo.
- **CPU:** perfiles `Eco`, `Gaming 90%`, `Turbo 100%` y `Manual`, actividad por núcleo (potentes y de ahorro), consumo en vatios y Top 4 de procesos.
- **GPU:** selector dGPU / iGPU para equipos con doble gráfica, soporte para gráfica única y respeto al estado `D3cold`.

</details>

<details>
<summary><strong>Grabador GPU, Modo Píldora, Consejos y Actualizador</strong></summary>
<br />

- **Grabador de pantalla:** captura acelerada por hardware con pausa y acceso rápido a la carpeta desde Portada y desde el **Modo Píldora**.
- **Consejos:** auditoría local multi-muestra en cinco áreas (*Térmica, Ventilación, Batería, Memoria/Disco y GPU*) con puntuación sobre 100 e informe copiable.
- **Actualizador:** comprobación directa frente a GitHub Releases desde *Ajustes → Actualizaciones*.

</details>

<details>
<summary><strong>Compilar desde el código fuente</strong></summary>
<br />

Requisitos: Rust estable, Node.js 20+, `pnpm` y dependencias de sistema de [Tauri v2 para Linux](https://v2.tauri.app/start/prerequisites/).

```bash
git clone [https://github.com/giomarhuacho150/klementine.git](https://github.com/giomarhuacho150/klementine.git)
cd klementine
pnpm install

# Desarrollo
pnpm tauri dev

# Tests unitarios de Rust y verificación de frontend
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build

# Empaquetar instaladores (.AppImage y .deb)
NO_STRIP=true pnpm tauri build --bundles deb,appimage
```

</details>

---

<div align="center">
  Distribuido bajo licencia <a href="LICENSE">MIT</a> · <a href="https://github.com/giomarhuacho150">Giomar Huacho</a>
</div>
