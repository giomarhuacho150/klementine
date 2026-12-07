# Klementine

**Centro de control y monitor de hardware minimalista para Linux.**

[**Web oficial**](https://giomarhuacho150.github.io/klementine/) · [**Descargar última versión**](https://github.com/giomarhuacho150/klementine/releases/latest) · [**Reportar un fallo**](https://github.com/giomarhuacho150/klementine/issues)

Klementine es una aplicación de escritorio ligera construida con **Tauri v2 (Rust)** y **React + TypeScript** diseñada con una estética mate limpia, compatible con Wayland y X11, y enfocada en ofrecer telemetría real del sistema y control térmico seguro sin ejecutar la interfaz gráfica como `root`.

---

![Portada de Klementine](docs/screenshots/portada.png)

## Capturas

| Ventiladores | CPU |
| :---: | :---: |
| ![Ventiladores](docs/screenshots/ventiladores.png) | ![CPU](docs/screenshots/cpu.png) |

| GPU | Consejos y diagnóstico |
| :---: | :---: |
| ![GPU](docs/screenshots/gpu.png) | ![Diagnóstico](docs/screenshots/diagnostico.png) |

---

## Instalación rápida (usuarios)

Descarga el instalador para tu sistema desde la [**web oficial**](https://giomarhuacho150.github.io/klementine/) o desde [**GitHub Releases**](https://github.com/giomarhuacho150/klementine/releases/latest).

### AppImage (Arch, CachyOS, Fedora, openSUSE y cualquier distro Linux)

1. Da permisos de ejecución al archivo descargado y ábrelo:

```bash
chmod +x Klementine_*_amd64.AppImage
./Klementine_*_amd64.AppImage
```

> **Añadir al menú de aplicaciones:** Los archivos `.AppImage` son portables y no crean un acceso directo automáticamente. Si quieres que Klementine aparezca en tu lanzador con su icono, arrastra el archivo a **Gear Lever** (disponible en Flatpak / Discover) o muévelo a una carpeta fija y crea un archivo `.desktop` en `~/.local/share/applications/`.

### Paquete `.deb` (Ubuntu, Debian, Linux Mint, Pop!_OS)

```bash
sudo apt install ./klementine_*_amd64.deb
```

### (Opcional) Activar control de ventiladores, CPU y límite de batería al 80%

Sin este paso, Klementine funciona en modo **solo lectura** (telemetría completa y diagnóstico). Para habilitar el control de hardware sin ejecutar la interfaz como `root`, instala el helper y las reglas de Polkit con este bloque (no requiere Rust ni Node):

```bash
git clone --depth 1 [https://github.com/giomarhuacho150/klementine.git](https://github.com/giomarhuacho150/klementine.git) /tmp/klementine-setup
sudo /tmp/klementine-setup/scripts/install-helper.sh
rm -rf /tmp/klementine-setup
```

Cierra y vuelve a abrir Klementine para que cambie de **Solo lectura** a **Control activo**.

Para desinstalar el helper en cualquier momento:

```bash
git clone --depth 1 [https://github.com/giomarhuacho150/klementine.git](https://github.com/giomarhuacho150/klementine.git) /tmp/klementine-setup
sudo /tmp/klementine-setup/scripts/uninstall-helper.sh
rm -rf /tmp/klementine-setup
```

---

## Capacidades principales

- **Portada unificada**:
  - **Galería personal** con selector de carpeta local de fotos (sin imágenes integradas en el repositorio) y extracción cromática adaptativa.
  - Resumen instantáneo de CPU y GPU con indicador térmico claro (`Fresca`, `Normal`, `Tibia`, `Caliente`), velocidades reales de ventiladores con animación proporcional a las RPM, memoria RAM, uso de disco y batería.
  - Controles rápidos para perfiles de energía (**Silencio**, **Equilibrado**, **Turbo**), presets personalizados, **Batería 80%** y **Max Fan** con micro-ayudas didácticas.
- **Ventiladores**: lectura en vivo de RPM desde `hwmon` y control de modos (**Auto**, **Brisa 50%**, **Turbo 100%**, **Manual 0–100%** con opción de enlazar o separar CPU y GPU) cuando el módulo del kernel lo soporta.
- **CPU**: monitoreo por núcleo lógico (núcleos potentes y de ahorro, uso y frecuencia en GHz), temperatura de paquete, consumo energético (`intel-rapl`), y control unificado de perfiles (**Eco**, **Gaming 90%**, **Turbo 100%**, **Manual 50–100%**).
- **GPU**: detección automática de topologías híbridas (iGPU + dGPU) por bus PCI. Respeta el estado de ahorro profundo **D3cold** comprobando `/sys/bus/pci/devices/*/power/runtime_status` antes de invocar `nvidia-smi` para no despertar la GPU dedicada innecesariamente.
- **Consejos**: motor de diagnóstico profundo local en Rust en 5 áreas con puntuación global `0–100` y acciones directas de un clic, más guía esencial de mantenimiento en Linux.
- **Ajustes organizados en 3 sub-pestañas (`Personalizar`, `Actualizaciones`, `Comunidad`)**:
  - **Tres apariencias mate** persistidas localmente: **Carbón mate**, **Claro mate** y **Adaptativo** (`Sutil` | `Vivo`), más estilos de fondo **Sólido** y **Cristal ambiental**.
  - Velocidad de datos configurable (`Rápida`, `Normal`, `Suave`), control de animaciones, pantalla de bienvenida opcional, ejecución en segundo plano con System Tray y Modo Mini-Píldora.
  - **Comprobador nativo de actualizaciones** contra GitHub Releases, información técnica plegable del equipo y **Buzón de sugerencias** integrado.

---

## Tabla de compatibilidad en Linux

Klementine arranca en **cualquier distribución Linux moderna** en modo de telemetría de solo lectura si el helper privilegiado o un driver específico de portátil no están presentes.

| Funcionalidad | Requisitos en el sistema | Distros / Equipos compatibles |
| :--- | :--- | :--- |
| **Telemetría universal** (CPU global y por hilo, temperaturas `hwmon`, frecuencias, RAPL, RAM, SSD raíz, batería, RPM `hwmon`, iGPU/dGPU y vigilancia D3cold) | Kernel Linux con `sysfs` / `hwmon` (`nvidia-smi` opcional para dGPU NVIDIA activa) | Universal (Arch, CachyOS, Fedora, Ubuntu, Debian, Linux Mint, openSUSE, etc.) |
| **Control de perfiles y límite de CPU** (`Eco`, `Gaming 90%`, `Turbo 100%`, `Manual 50–100%`) | `intel_pstate` o `cpufreq` + `klementine-helper` instalado | Portátiles y sobremesas Intel / AMD con `cpufreq` |
| **Control manual de turbinas y limitador de batería al 80%** | Módulo de kernel [`linuwu_sense`](https://github.com/0x7375646F/Linuwu-Sense) (interfaz `acer-wmi/nitro_sense` o `predator_sense`) + `klementine-helper` | Portátiles Acer Nitro y Predator soportados por `linuwu_sense` |
| **Autorización sin contraseña en cada clic** | Polkit (`pkexec`) con usuario local activo en grupo `wheel` o `sudo` | Arch / CachyOS / Fedora (`wheel`) y Ubuntu / Debian / Linux Mint (`sudo`) |

---

## Arquitectura de seguridad (sin UI como root)

Klementine **no ejecuta WebKitGTK, Tauri ni React con privilegios de administrador**. Toda escritura en `sysfs` sigue un modelo estricto de separación de privilegios:

1. La interfaz gráfica corre como usuario normal y únicamente realiza lecturas no privilegiadas (`sysfs`, `/proc`, `hwmon`, `lspci`, `nvidia-smi` cuando la dGPU está activa).
2. Las acciones de escritura invocan `pkexec /usr/local/bin/klementine-helper <subcomando> [argumentos]`.
3. `klementine-helper` es un script POSIX (`sh`) minimalista instalado en `/usr/local/bin/klementine-helper` (`root:root`, `0755`) con validación estricta de subcomandos y rangos numéricos (`battery-limiter`, `fan-speed`, `power-mode`, `power-profile`, `cpu-limit`).
4. La política Polkit (`org.cachyos.klementine.policy`) y la regla (`50-klementine.rules`) autorizan **exclusivamente** la ruta `/usr/local/bin/klementine-helper` para sesiones locales activas de usuarios en los grupos `wheel` o `sudo`.
5. Si el helper no está instalado, la aplicación funciona sin errores intrusivos en modo telemetría de solo lectura y muestra el comando de instalación en la pestaña **Ajustes**.

Para más detalles técnicos consulta [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Compilación local (desarrolladores)

### 1. Dependencias del sistema

Necesitas **Rust** (toolchain estable vía `rustup`), **Node.js 20+**, **pnpm** y las librerías de desarrollo de WebKitGTK / GTK3 requeridas por Tauri v2:

**Arch Linux / CachyOS:**

```bash
sudo pacman -S --needed base-devel webkit2gtk-4.1 gtk3 librsvg openssl curl pkgconf nodejs pnpm
```

**Ubuntu / Debian / Linux Mint:**

```bash
sudo apt update
sudo apt install -y build-essential curl wget file libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev libwebkit2gtk-4.1-dev libgtk-3-dev pkg-config
```

**Fedora:**

```bash
sudo dnf install -y @development-tools curl openssl-devel gtk3-devel \
  webkit2gtk4.1-devel librsvg2-devel pkgconf-pkg-config
```

### 2. Clonar e instalar dependencias del proyecto

```bash
git clone [https://github.com/giomarhuacho150/klementine.git](https://github.com/giomarhuacho150/klementine.git)
cd klementine
pnpm install
```

> La URL del repositorio para enlaces externos y comprobación de actualizaciones se configura en `src/config/appLinks.ts` y `src-tauri/src/updater.rs`.

### 3. (Opcional) Instalar el helper desde el repo local

```bash
sudo ./scripts/install-helper.sh
```

Para desinstalarlo:

```bash
sudo ./scripts/uninstall-helper.sh
```

### 4. Ejecutar en desarrollo o compilar binario de producción

```bash
# Modo desarrollo (Vite + Tauri)
pnpm tauri dev

# Compilación de producción (.AppImage y .deb)
pnpm tauri build
```

### 5. Verificación rápida

```bash
sh -n scripts/klementine-helper
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
```

---

## Licencia

Distribuido bajo licencia **MIT**. Consulta el archivo [`LICENSE`](LICENSE) para más información.

Proyecto mantenido por **Klementine Contributors** (2026).
