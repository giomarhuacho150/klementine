# Changelog

Todos los cambios notables de **Klementine** se documentan en este archivo.

El formato sigue las convenciones de [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el versionado semántico.

## [1.3.5] - 2026-12-25

### Corregido

- **Evaluación unificada de la curva de ventiladores**: una única fuente de verdad corrige el bloqueo por debajo de `60 °C`, elimina el desajuste oculto por cuantización del 10 % y expone el mínimo explícito de hardware del 25 % en equipos `nitro_v4` / `ANV15-52`.
- **Modo `Auto` restaurado de forma fiable**: el retorno a `Auto` ahora pasa por `klementine-helper fan-auto`, omitiendo el bloqueo por cooldown y evitando la reclasificación indebida como `manual:`.

### Cambiado

- **Caché más estricta del EC en `linuwu_sense`**: uso de `OnceLock` y caché sobre `sysfs`/`tmpfs` para reducir lecturas al EC y mantener el audio de PipeWire libre de tics.
- **Trazas concisas de diagnóstico**: registros de depuración `[klementine::fan]` centrados únicamente en transiciones de estado.

## [1.3.4] - 2026-12-25

### Cambiado

- **Menor actividad de `linuwu_sense`**: el límite de batería se lee una sola vez y se actualiza en caché tras el interruptor; RPM y atributos se consultan cada 5 s con la ventana visible, y se pausan en segundo plano.
- **Curva de ventiladores menos agresiva**: promedio térmico de 7 s, histéresis de 5 °C y cooldown de 30 s entre escrituras, salvo para subidas sobre 72 °C; se omiten objetivos sin cambios y se usa `thermal_zone` como respaldo.

### Corregido

- **Restauración desde la bandeja en KDE Plasma 6 / Wayland**: las operaciones GTK de mostrar, desminimizar y presentar se encolan juntas en el hilo principal, sin refoco recursivo diferido; el estado oculto y las transiciones se limpian al restaurar.
- **Respuesta de la ventana durante la restauración**: los refresh de métricas, locks de estado y actualización del menú/tooltip se ejecutan en `spawn_blocking`.

## [1.2.0] - 2026-12-16

### Añadido

- **Portada rediseñada a pantalla completa con estética de cristal esmerilado**:
    - El fondo activo ocupa toda la ventana de borde a borde con una viñeta perimetral sutil para mantener la legibilidad sobre fondos luminosos.
    - Widgets arrastrables y escalables individualmente (`0.85×` a `1.30×`) desde **Editar portada**, persistidos en coordenadas porcentuales para adaptarse a cualquier tamaño de ventana.
    - Guías magnéticas de simetría (alineación por bordes, centros, eje del lienzo y espaciado uniforme) con un clic acústico sutil sintetizado mediante Web Audio y control de silencio.
    - Widgets opcionales `Control CPU` y `Reloj`, además de los 4 principales (`CPU`, `GPU`, `Ventiladores`, `Sistema`).
- **Controles diarios directos en Portada**:
    - Tarjeta **CPU** desplegable con selector `Silencio 50%`, `Equilibrado 90%`, `Turbo 100%` e interruptor `Modo Turbo`.
    - Tarjeta **GPU** desplegable con soporte para sistemas de doble gráfica (GPU dedicada + GPU integrada con frecuencias, estado térmico y respeto estricto al reposo `D3cold`) y degradación limpia en equipos de una sola gráfica.
    - Tarjeta **Ventiladores** interactiva con lectura RPM en vivo, modos `Auto`, `Brisa`, `Turbo`, `Manual` y deslizador integrado.
    - Menú flotante de **Perfiles rápidos** en la barra inferior para activar, desactivar, crear, editar o eliminar perfiles sin abrir `Ajustes`.
- **Nuevo Modo Píldora flotante**:
    - Ventana transparente rediseñada como una cápsula redondeada de cristal translúcido con CPU, GPU, RPM, cambio rápido de perfil, indicador discreto de grabación y botón de expansión.
- **Panel `Ajustes` unificado con barra lateral izquierda**:
    - Modal centrado sobre el fondo difuminado con 4 secciones limpias: **Salud del PC**, **Apariencia**, **Componentes** y **Actualizaciones** (incluyendo la tarjeta **Más proyectos** con enlace a Clementine).

### Cambiado

- **Reducción de ruido visual (~70%)**: eliminadas las gráficas históricas SVG, la matriz individual de núcleos de CPU y la antigua barra superior de 6 pestañas.
- **Lenguaje más directo y natural**: nombres cotidianos en `Componentes` (`Permisos del sistema`, `Controlador de ventiladores`, `Grabación de pantalla`), filas concisas en `Salud del PC` y eliminación de subtítulos innecesarios.
- **Limpieza general de referencias de hardware**: todos los nombres de equipo, procesador y gráficas provienen de detección dinámica del sistema con textos genéricos de respaldo.

### Corregido

- **Restauración de ventana y tooltip dinámico en KDE Plasma 6 / Wayland**: `Mostrar Klementine` en la bandeja restaura, desminimiza y enfoca correctamente la ventana principal (saliendo limpiamente de `Modo Píldora` si estaba activo) y el tooltip muestra el perfil y temperatura de CPU en tiempo real.
- **Instancia única sin iconos duplicados en la bandeja**: integración de `tauri-plugin-single-instance` antes de construir el icono de bandeja con ID fijo y limpieza al salir; volver a abrir Klementine restaura directamente la ventana en `Portada` sin duplicar iconos ni repetir la pantalla de bienvenida.
- **Sincronización real del estado del hardware**: al iniciar, al restaurar/enfocar la ventana y tras cualquier acción desde la bandeja, el estado se hidrata directamente desde `sysfs` en lugar de asumir valores por defecto.
- **Recarga en vivo de capacidades y comprobación de versión del asistente**: activar permisos o instalar controladores en `Componentes` desbloquea el control al instante sin reiniciar, y se detecta automáticamente cuando `/usr/local/bin/klementine-helper` necesita actualización con un botón de 1 clic (`Actualizar permisos`).
- **Desactivación limpia de perfiles rápidos**: pulsar un perfil rápido ya activo lo desactiva y devuelve el equipo a `Equilibrado` + `Auto`; modificar manualmente energía, ventiladores o CPU limpia el resaltado automáticamente.
- **Salida fiable de `Modo Píldora` y botón maximizar (`□`) en Wayland**: flujo centralizado en Rust que desactiva `always_on_top`, limpia restricciones de tamaño y reactiva `resizable` y `maximizable` antes de restaurar la ventana para que KWin no bloquee el botón de maximizar.

## [1.1.0] - 2026-12-07

### Añadido

- **Comprobador nativo de actualizaciones en Rust (`src-tauri/src/updater.rs` + `useUpdateChecker.ts`)**:
    - Comando `check_for_updates` no bloqueante con timeout corto contra la API pública de GitHub Releases (`releases/latest`, `User-Agent: Klementine/1.1.0`) a partir de la URL única configurada en `src/config/appLinks.ts`.
    - Comparador semántico SemVer 2.0.0 con tests unitarios (`vX.Y.Z`, pre-releases y metadatos) frente a `CARGO_PKG_VERSION`, devolviendo `{ currentVersion, latestVersion, updateAvailable, releaseUrl, notes, status }`.
    - Manejo amigable sin errores crudos ante repositorios aún sin releases (`404`), repositorios privados o falta de conexión, e indicador discreto de punto junto a `Ajustes` en la `TopBar` cuando hay versión nueva.
- **Pantalla de bienvenida interactiva (`SplashScreen.tsx`)**:
    - Espera activa al usuario en arranques normales con identidad limpia de **Klementine** adaptada al tema activo, mensaje cercano y botón **`Empezar`** (activable también con `Enter` o `Espacio`).
    - Omisión automática al iniciar en segundo plano (`--minimized`) y nuevo interruptor **`Mostrar bienvenida al abrir`** en `Ajustes → Personalizar` (activado por defecto).
- **Lenguaje didáctico, micro-ayudas e indicador humano de temperatura**:
    - Tooltips nativos explicativos de una frase en los controles clave (`Batería 80%`, `Max Fan`, `Eco`, `Gaming 90%`, `Turbo 100%`, `Modo Mini-Píldora` y opciones de segundo plano).
    - Indicador térmico cercano junto a las lecturas de temperatura (`Fresca` < 60 °C, `Normal` 60–75 °C, `Tibia` 76–85 °C, `Caliente` > 85 °C).

### Cambiado

- **Reorganización de `Ajustes` en 3 sub-pestañas limpias (`SettingsView.tsx`)**:
    - **Personalizar**: `Apariencia`, `Intensidad`, `Estilo de fondo`, `Velocidad de datos` (`Rápida` · `Normal` · `Suave`), `Animaciones` (`Automático` · `Reducido`), `Mostrar bienvenida al abrir` y bloque compacto **Segundo plano**.
    - **Actualizaciones**: tarjeta protagonista con versión instalada (`v1.1.0`), estado, notas de versión y botones **`Buscar actualizaciones`** / **`Descargar actualización`**, acompañada debajo por la fila discreta y plegable **`Información técnica del equipo`** (cerrada por defecto).
    - **Comunidad**: `Buzón de sugerencias` (Web3Forms) y tarjeta sobria `Proyecto abierto` (`Código en GitHub` y `Reportar un fallo`).
- **Limpieza de `Portada`, `TopBar` y vocabulario cotidiano**:
    - Retirados en `Portada` la pastilla `W · Óptimo` junto al modelo del equipo, el botón `?` (`PortadaGuideOverlay.tsx`) y el botón `↺` de galería, mostrando una tarjeta de bienvenida con **`Elige tu carpeta de fotos`** cuando aún no hay carpeta local seleccionada.
    - Sustituida la píldora `Ctrl K` de `TopBar` por un botón circular minimalista solo con icono de lupa (`~30x30px`) conservando el atajo `Ctrl+K`.
    - Etiquetas técnicas simplificadas a lenguaje claro (`Núcleos potentes` / `Núcleos de ahorro`, `Uso actual: XX%`, `Velocidad de datos` y `Animaciones`).
- **Auditoría de privacidad y limpieza de activos para lanzamiento público**:
    - Eliminadas por completo todas las imágenes y fotos integradas en el repositorio (conservando únicamente los iconos de la app para Tauri y el System Tray).
    - Sustituidos datos personales por atribución neutra (`Klementine Contributors`) en `LICENSE`, `README.md`, `Cargo.toml`, `package.json` y UI, manteniendo las URLs centralizadas en `src/config/appLinks.ts`.

### Corregido

- **Solapamientos responsivos en ventanas medianas (`~1100x720`)**:
    - `SparklineChart.tsx` y `FansView.tsx`: contención estricta con `overflow: hidden`, `min-height` segura y espacio reservado para el eje X (`-90s`, `-45s`, `Ahora`) sin pisar `Mín / Máx sesión` ni `Nivel acústico`.
    - `CpuView.tsx` y `ScrollableView.tsx`: celdas de núcleos con `min-height` garantizada (`minmax(58px, 1fr)`) sin aplastamiento y scroll vertical suave (`.matte-scroll` con desvanecimiento superior al desplazar) cuando la altura de la ventana es menor que el contenido.

## [1.0.9] - 2026-12-07

### Añadido

- **System Tray nativo en Linux (`tauri` `tray-icon` + `lib.rs`)**:
    - Menú nativo en la bandeja con `Mostrar Klementine`, `Modo Mini-Píldora`, `Pausar / Reanudar monitoreo`, perfiles rápidos (`Eco (50%)`, `Gaming 90%`, `Turbo 100%`, `Max Fan (100%)`) sincronizados con el frontend y `Salir de Klementine`.
    - Tooltip dinámico (`Klementine · CPU XX°C · GPU XX°C` cuando está activo o `Klementine · En pausa` al pausar).
    - Interceptación de cierre (`CloseRequested`) para ocultar a la bandeja sin finalizar el proceso cuando **Minimizar a la bandeja al cerrar** está activo.
- **Arranque automático con el sistema y pausa inteligente (`autostart.rs` + `useSystemMetrics.ts` + `Ajustes`)**:
    - Gestión nativa sin dependencias externas de `~/.config/autostart/klementine.desktop` con soporte automático para `APPIMAGE` y flag `--minimized`.
    - Arranque oculto en bandeja con `--minimized` sin mostrar ventana ni `SplashScreen` y con monitoreo pausado automáticamente hasta que el usuario abra o reanude.
    - Nueva sección **Segundo plano** en `Ajustes` con 4 controles sobrios (`Iniciar con el sistema`, `Iniciar en segundo plano (en pausa)`, `Minimizar a la bandeja al cerrar` y `Pausar monitoreo al ocultar`).
- **Modo Mini-Píldora flotante (`MiniPillView.tsx` + `TopBar.tsx` + `Ctrl+K` + Tray)**: cápsula compacta siempre visible (`~384x72px`), arrastrable desde cualquier parte, con temperaturas de CPU/GPU en vivo, cambio de perfil en un clic y restauración exacta del tamaño/estado maximizado previo.
- **Alertas térmicas discretas**: interruptor `Alertas térmicas` en `Ajustes` (activado por defecto) que dispara una notificación nativa no bloqueante vía `notify-send` si la CPU supera `90 °C` durante 3 lecturas seguidas (cooldown de 10 minutos).
- **Micro-animaciones fluidas a 60fps**: entrada escalonada (`stagger` 35ms GPU-composited) por tarjeta al cambiar de vista, respuesta táctil `scale(0.97)`, pulso radial en el punto en vivo de gráficas (`SparklineChart`) e indicadores `• Activo`, halo respiratorio sutil en arcos de ventiladores y anillo de escaneo + conteo animado `0 → nota final` en el diagnóstico profundo (todo desactivado limpiamente con `Movimiento: Reducido`).

### Cambiado

- **Limpieza profunda de duplicados y exceso de texto en las 6 vistas**:
    - `Ajustes`: retirados el bloque repetido de `Galería personal` (ahora con botón discreto de restaurar muestras junto a la carpeta en `Portada`), el interruptor de `?` en Portada, los subtítulos obvios y las micro-descripciones redundantes.
    - `CPU`: eliminados `pico XX°C` repetido en `Carga global`, el duplicado de `Encendido`, la barra repetida de `Temp. actual vs Pico` y el consumo duplicado; `Resumen de energía y sesión` queda compacto con datos únicos (`Margen térmico hasta 100°C`, `Tiempo encendido` y `Techo TDP`) y nota de perfil en una sola línea.
    - `GPU`: eliminada la caja duplicada de `Reloj` en `GPU integrada` (ahora en 2 columnas `Fabricante` / `Driver` sobre la barra `Frecuencia iGPU`) y el subtítulo redundante en `Aplicaciones en GPU dedicada`.
    - `Ventiladores` y `Consejos`: retirados subtítulos decorativos largos y textos repetidos, y condensadas las 4 tarjetas de `Guía esencial` a un máximo de 2 líneas directas.

## [1.0.8] - 2026-12-07

### Añadido

- **Motor de Diagnóstico Avanzado 100% local en Rust (`diagnostics.rs` + `Consejos`)**:
    - Auditoría real multi-muestra (~2.5–3 segundos, 3 lecturas consecutivas sin bloquear la UI) con progreso en vivo por fases reales (`Midiendo térmica y CPU…`, `Evaluando ventilación y batería…`, `Analizando memoria, disco y GPU…`).
    - Correlación determinista en 5 áreas: **Térmica y throttling** (tendencia `estable`/`subiendo`/`bajando`, margen hasta límite crítico y contadores `/sys/devices/system/cpu/cpu*/thermal_throttle/*_throttle_count`), **Eficiencia de ventilación**, **Batería y energía** (desgaste real, ciclos, vatios en vivo y límite 80%), **Memoria, Swap/ZRAM y Disco** (`/proc/meminfo`, presión PSI `/proc/pressure/memory`, proceso con mayor RAM y alerta > 85% en `/` y `/home` con aviso para Linux/Btrfs) y **GPU híbrida** (distinguiendo `Reposo óptimo (D3cold)`, `Despierta en espera` con proceso culpable exacto y VRAM, y `Bajo carga 3D activa`).
    - Nueva vista ejecutiva con **anillo visual de puntuación (0–100)**, 5 sub-puntuaciones compactas, resumen en lenguaje claro, botón `Copiar informe` y tarjetas de hallazgos ordenadas por prioridad (`Crítico`, `Mejorable`, `Óptimo`) con acciones directas funcionales (`Límite 80%`, `Gaming 90%`, `Ventiladores Auto`, `Ver procesos en GPU →`).
- **Paleta de comandos rápida (`Ctrl+K` / `CommandPalette.tsx`)**: buscador flotante minimalista con navegación por teclado (`↑`, `↓`, `Enter`, `Esc`) y botón discreto en `TopBar` para saltar a las 6 vistas, cambiar perfiles de CPU y ventiladores, alternar batería al 80%, aplicar presets propios, cambiar apariencia/estilo de fondo o lanzar el diagnóstico profundo.
- **Presets rápidos personalizados (`useUserPresets.ts` + `HardwarePanel.tsx`)**: hasta 3 presets combinados (CPU + Ventiladores en un clic) persistidos en `localStorage`, incluyendo 2 preconfigurados editables (`Noche silenciosa` y `Sesión juego`) más popover compacto para guardar el estado actual con nombre propio.

### Corregido

- **Nombres completos de procesos en GPU dedicada (`metrics.rs`)**: lectura de respaldo desde `/proc/<pid>/cmdline` para evitar nombres truncados a 15 caracteres como `WebKitWebProces` → `WebKitWebProcess`.
- **Equilibrio vertical en `GPU` (`GpuView.tsx`)**: proporción reequilibrada en `Aplicaciones en GPU dedicada` y resumen de VRAM asignada para evitar espacio vacío cuando hay 1–2 procesos activos.
- **Limpieza visual en `Ventiladores` y `Ajustes`**: eliminado el `%` duplicado bajo los anillos circulares de `Turbina CPU` / `Turbina GPU` y actualizado el texto `Térmica + RAPL` a `Térmica y consumo`.

## [1.0.7] - 2026-12-07

### Añadido

- **Tema `Adaptativo` con modo de colores vivos (`Sutil | Vivo`)**: extracción cromática mejorada en 36 cubetas de matiz priorizando píxeles bien saturados (tanto en Rust `wallpapers.rs` como en `<canvas>`), detección automática de color secundario para el gradiente ambiental, nuevo sub-selector **Intensidad del color** en `Ajustes` (visible solo en modo `Adaptativo`, `Vivo` por defecto) y cálculo automático de contraste WCAG para `--km-on-accent` según luminancia real.
- **Transiciones direccionales fluidas a 60fps**:
    - Navegación horizontal entre pestañas (`Portada` → `Ajustes`) con entrada direccional `translate3d(±26px, 0, 0)` + opacidad (`260ms`, `cubic-bezier(0.22, 1, 0.36, 1)`).
    - Indicador deslizante acelerado por GPU en `TopBar` (`transform: translate3d` + `width`).
    - Crossfade con micro-desplazamiento direccional (`~280ms`) al cambiar de foto en `Portada` mediante `<` / `>` o flechas del teclado, respetando siempre `Movimiento y animaciones: Reducido`.

### Cambiado

- **Ventana 100% opaca sin transparencia externa**: `"transparent": false` en `tauri.conf.json`, fondo sólido limpio en `html, body` y simplificación de **Estilo de fondo** en `Ajustes` a 2 modos opacos (`Sólido` y `Cristal ambiental`, con migración automática desde `translucent` en `localStorage` y retirada de la nota de _Force Blur_).
- **Mejor aprovechamiento en pantalla completa (`1920x1080+`) y aire interno**: contenedor principal ampliado a `min(1560px, 92vw)` junto con mayor padding interno en tarjetas y separación equilibrada entre bloques en `Portada`, `Ventiladores`, `CPU`, `GPU`, `Consejos` y `Ajustes`.

## [1.0.6] - 2026-12-07

### Añadido

- **Estética "Organic Curves" (Squircle / Liquid Bento) y efecto Spotlight táctil**: curvaturas orgánicas generosas (`26px` en tarjetas principales, `18px` en módulos internos y `999px` en cápsulas/botones), borde especular superior afinado y spotlight radial sutil reactivo al cursor (desactivado automáticamente en movimiento `Reducido`).
- **Gráficas de instrumento de precisión (`SparklineChart`)**: eje Y discreto con 3 marcas reales en `JetBrains Mono`, líneas guía horizontales discontinuas, eje X temporal (`-90s`, `-45s`, `Ahora`), línea y etiqueta de pico máximo de sesión, resplandor suave sobre la curva y transición térmica a ámbar cálido controlado al superar `82 °C`, conservando la inspección interactiva.
- **Transparencia calibrada (`Translúcida | Cristal ambiental | Sólida`)**: base translúcida ajustada (~83%) con tarjetas densas (~89%) para mantener legibilidad total incluso con vídeos detrás, más consejo en `Ajustes` sobre _Force Blur_ en KDE Plasma / KWin.
- **Equilibrio Bento sin huecos muertos en `1920x1080`**:
    - Nuevo bloque **Resumen de energía y sesión** en `CPU` con consumo frente a referencia térmica, `Tiempo encendido` real (`/proc/uptime`) y comparativa de temperatura actual vs pico; matriz térmica de núcleos distribuida sin banda vacía.
    - Nuevo módulo **Estado y frecuencias** en `GPU` junto a una lista proporcionada de aplicaciones en GPU dedicada.
    - Nuevo panel **Detección de hardware y soporte** en `Ajustes` con 4 indicadores de capacidades detectadas y botón directo `Copiar comando de instalación` cuando falta el helper.
    - Distribución vertical proporcionada en `Consejos`.
- **Auto-detección multi-hardware y tiempo de actividad en Rust (`metrics.rs` / `profile.rs`)**: respaldo automático de solo lectura en `/sys/class/hwmon/hwmon*/fan*_input` para equipos Linux sin `linuwu_sense` (conservando intacto el comportamiento en portátiles con driver de ventiladores) y exposición de `uptimeSecs` desde `/proc/uptime`.
- **Aspas de ventilador vivas**: rotación continua proporcional a las RPM reales en `Portada` y `Ventiladores` respetando el modo `Reducido`.
- **Atajos de teclado globales, tacómetros radiales, Top 4 procesos y telemetría de apps en GPU dedicada**: navegación `Alt+1`–`Alt+6`, flechas en `Portada`, núcleos híbridos P/E, anillo de VRAM y micro-tarjetas `RAM` / `SSD` / `Batería`.

## [1.0.0] - 2026-12-06

### Añadido

- **Interfaz minimalista mate con 6 vistas completas**: `Portada`, `Ventiladores`, `CPU`, `GPU`, `Consejos` y `Ajustes`, con ventana sin bordes nativos, barra flotante animada y `SplashScreen` sincronizado con la detección inicial.
- **Galería personal en Portada**: selector de carpeta local de imágenes (con soporte dinámico en el protocolo `asset://` de Tauri) y galería de muestra integrada de 6 fondos.
- **Motor de 3 apariencias mate** persistido en `localStorage`:
    - **Carbón mate** (tema oscuro por defecto).
    - **Claro mate** (paleta alabastro de alto contraste).
    - **Adaptativo** (extracción ligera de color dominante con `<canvas>` en memoria, tinte ambiental controlado ~6–8%, halo difuso tras la foto y acentos acotados con transiciones suaves de ~300ms).
- **Telemetría real multi-hardware en Linux**: CPU global y por hilo lógico, temperaturas `hwmon`, consumo RAPL, RAM, uso de disco raíz, batería, RPM de ventiladores y topología gráfica híbrida con respeto estricto a suspensión **D3cold** en dGPU NVIDIA.
- **Control seguro de hardware sin ejecutar la UI como root**: binario auxiliar POSIX `/usr/local/bin/klementine-helper` y reglas Polkit restringidas a sesiones locales activas de los grupos `wheel` (Arch/CachyOS/Fedora) y `sudo` (Ubuntu/Debian/Linux Mint).
- **Modo telemetría de solo lectura**: arranque limpio y sin errores intrusivos en equipos sin `linuwu_sense` o sin helper instalado, mostrando el comando de instalación en `Ajustes`.
- **Buzón de sugerencias integrado en Ajustes**: envío directo mediante Web3Forms con selector de categoría (`Sugerencia`, `Fallo`, `Comentario`), correo opcional, adjunto opcional de diagnóstico técnico del sistema, protección anti-spam `botcheck` y respaldo sin CORS desde Rust.
- **Guía rápida interactiva (`?`) en Portada** y pestaña **Consejos** con diagnóstico en vivo y acciones directas de un clic.
- **Documentación de lanzamiento público**: `README.md`, `docs/ARCHITECTURE.md`, `CHANGELOG.md` y licencia MIT (`LICENSE`).
