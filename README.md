<div align="center">
	<img src="docs/assets/klementine-icon.png" width="128" height="128" alt="Icono de Klementine" />
	<h1>Klementine</h1>
	<p>Centro de control térmico, monitor de hardware y grabador de pantalla para Linux.</p>
	<p>
		<img src="https://img.shields.io/badge/version-v1.1.1-9b8055" alt="v1.1.1" />
		<img src="https://img.shields.io/badge/Linux-Wayland%20%7C%20X11-596b62" alt="Linux Wayland y X11" />
		<img src="https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20React-66736a" alt="Tauri v2, Rust y React" />
		<img src="https://img.shields.io/badge/license-MIT-596b62" alt="MIT" />
	</p>
	<p>
		<a href="https://giomarhuacho150.github.io/klementine/">Web oficial</a> ·
		<a href="https://github.com/giomarhuacho150/klementine/releases/latest">Releases</a> ·
		<a href="docs/ARCHITECTURE.md">Arquitectura</a>
	</p>
</div>

## Portada

<p align="center">
	<img src="docs/screenshots/portada.png" alt="Portada de Klementine v1.1.1" width="900" />
</p>

<details>
	<summary>Ver las otras vistas</summary>

    <table>
    	<tr>
    		<td align="center"><img src="docs/screenshots/ventiladores.png" alt="Vista Ventiladores" width="420" /><br />Ventiladores</td>
    		<td align="center"><img src="docs/screenshots/cpu.png" alt="Vista CPU" width="420" /><br />CPU</td>
    	</tr>
    	<tr>
    		<td align="center"><img src="docs/screenshots/gpu.png" alt="Vista GPU" width="420" /><br />GPU</td>
    		<td align="center"><img src="docs/screenshots/consejos.png" alt="Vista Consejos" width="420" /><br />Consejos</td>
    	</tr>
    	<tr>
    		<td align="center" colspan="2"><img src="docs/screenshots/ajustes.png" alt="Vista Ajustes" width="420" /><br />Ajustes</td>
    	</tr>
    </table>

</details>

## Características de v1.1.1

| Área                        | Funciones                                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------------------------- |
| Estética                    | **Calma Satinada**: temas Carbón, Claro y Adaptativo; superficies translúcidas y cifras estables.    |
| Portada                     | Métricas en vivo de CPU, GPU, ventiladores, memoria, disco y batería; galería de wallpapers locales. |
| Combinaciones               | Guarda y aplica perfiles de CPU y ventiladores; límite de batería al 80% cuando el equipo lo admite. |
| Ventiladores                | Modos Auto, Brisa, Turbo y control manual, con lectura RPM.                                          |
| CPU                         | Perfiles Eco, Gaming, Turbo y Manual; temperatura, frecuencia, núcleos e historial de actividad.     |
| GPU                         | Vista integrada/dedicada, procesos y VRAM; respeta D3cold y no despierta la GPU dedicada suspendida. |
| Consejos                    | Recomendaciones y diagnóstico basados en lecturas locales del sistema.                               |
| Grabador GPU + Modo Píldora | Captura MP4 y GIF con `gpu-screen-recorder`, audio del sistema y micrófono cuando están disponibles. |
| Centro de Componentes       | Estado e instalación opcional de `linuwu_sense`, helper Polkit y herramientas de grabación.          |
| Actualizador                | Comprueba Releases e instala actualizaciones compatibles de AppImage y `.deb`.                       |

## Instalación

### Instalación en 1 paso

En Linux, este comando descarga el último AppImage, lo instala bajo `$HOME/.local/bin`, extrae el icono y crea el lanzador del menú:

```bash
curl -fsSL https://raw.githubusercontent.com/giomarhuacho150/klementine/master/scripts/install.sh | bash
```

### Ubuntu, Debian y Linux Mint (`.deb`)

Descarga `Klementine_1.1.1_amd64.deb` desde [Releases](https://github.com/giomarhuacho150/klementine/releases/latest) y ejecuta:

```bash
sudo apt install ./Klementine_1.1.1_amd64.deb
```

### AppImage manual

Descarga `Klementine_1.1.1_amd64.AppImage` desde [Releases](https://github.com/giomarhuacho150/klementine/releases/latest), después:

```bash
chmod +x Klementine_1.1.1_amd64.AppImage
./Klementine_1.1.1_amd64.AppImage
```

## Componentes opcionales

| Componente                       | Para qué sirve                                                                    | Activación                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `linuwu_sense`                   | Control compatible de ventiladores y límite de batería en portátiles compatibles. | **Ajustes → Componentes** o instalación manual desde el proyecto del driver. |
| Helper Polkit                    | Aplica ajustes de hardware sin ejecutar Klementine como administrador.            | **Ajustes → Componentes**; solicita autorización gráfica.                    |
| `gpu-screen-recorder` + `ffmpeg` | Grabación acelerada por GPU y conversión a GIF.                                   | **Ajustes → Componentes** o instalación manual.                              |
| `nvidia-smi`                     | Métricas adicionales de GPU NVIDIA.                                               | Se instala con el controlador NVIDIA del sistema.                            |

## Compilar desde el código fuente

Requisitos: Rust estable, Node.js, pnpm y las dependencias de desarrollo de Tauri v2 para tu distribución (GTK, WebKitGTK, librsvg y herramientas de compilación).

```bash
git clone https://github.com/giomarhuacho150/klementine.git
cd klementine
pnpm install
cargo test --manifest-path src-tauri/Cargo.toml
pnpm build
pnpm tauri dev
```

Para generar paquetes Linux tras instalar las dependencias de empaquetado:

```bash
pnpm tauri build --bundles deb,appimage
```

Consulta [la arquitectura técnica](docs/ARCHITECTURE.md) para más detalles.

## Licencia

[MIT](LICENSE).
