# Renombra Capítulos

[![Última versión](https://img.shields.io/github/v/release/marvizon/Renombra-Capitulos?label=versi%C3%B3n)](https://github.com/marvizon/Renombra-Capitulos/releases/latest)
[![Descargas totales](https://img.shields.io/github/downloads/marvizon/Renombra-Capitulos/total?label=descargas)](https://github.com/marvizon/Renombra-Capitulos/releases/latest)
[![Licencia MIT](https://img.shields.io/github/license/marvizon/Renombra-Capitulos?label=licencia)](./LICENSE.txt)

Aplicación web **sin dependencias externas** (solo Node.js) para limpiar, normalizar y organizar capítulos de series en carpetas por **Serie / Temporada**, manteniendo siempre la extensión original y proponiendo borrar los archivos sin numeración de episodio.

Funciona tanto en **local en Windows** como desplegada en **Docker en un servidor Linux con HTTPS (Caddy)** para poder seleccionar cualquier carpeta de tu PC con Windows o discos de red (SMB/NAS) directamente desde el navegador.

> **Descarga directa:** obtén el paquete listo para usar en [**Releases (última versión)**](https://github.com/marvizon/Renombra-Capitulos/releases/latest).

![Captura de la aplicación Renombra](./Captura%20aplicaci%C3%B3n.png)

---

## Qué hace (funcionamiento)

### 1. Normalización de nombres
Detecta automáticamente el título, la temporada y el episodio en formatos habituales (`1X9`, `1x10`, `S01E09`, separadores con espacios, puntos, guiones o corchetes), elimina todo el texto sobrante posterior y **conserva siempre la extensión original** (`.avi`, `.mkv`, `.mp4`, `.srt`, etc., respetando mayúsculas/minúsculas).

| Archivo original | Archivo normalizado |
| --- | --- |
| `Nocturno 1X9 HDTV XviD Castellano.avi` | `Nocturno 1X09.avi` |
| `Nocturno 1X10 HDTV XviD Castellano.avi` | `Nocturno 1X10.avi` |
| `Mi.Serie.Favorita.1x4.HDTV.mkv` | `Mi Serie Favorita 1X04.mkv` |
| `Juego de Tronos - 2x3 [1080p Dual].srt` | `Juego de Tronos 2X03.srt` |

Ignora resoluciones como `1920x1080` para no confundirlas con números de episodio.

### 2. Agrupación por serie y carpetas de temporada
Con la opción **Agrupar en carpetas (Serie / Temporada)** activa (por defecto):
- Todos los capítulos que comparten nombre común (aunque varíen mayúsculas, puntos o guiones bajos, p. ej. `furia 1x1.avi`, `Furia 1X02.avi`, `FURIA.2x1.mkv`) se unifican bajo el mismo nombre canónico y se agrupan en la misma carpeta.
- Dentro de cada serie se crean siempre subcarpetas por temporada con el formato `Temporada <N>` (incluso cuando solo hay una temporada):
  ```text
  Descargas/
  ├── Furia/
  │   ├── Temporada 1/
  │   │   ├── Furia 1X01.avi
  │   │   └── Furia 1X02.avi
  │   └── Temporada 2/
  │       └── Furia 2X01.avi
  └── Nocturno/
      └── Temporada 1/
          ├── Nocturno 1X09.avi
          └── Nocturno 1X10.avi
  ```
- **Sin anidamiento innecesario:** si abres directamente la carpeta `Furia/`, detecta que ya estás dentro de la serie y crea únicamente `Temporada 1/`, `Temporada 2/`, etc. (evita `Furia/Furia/`). Del mismo modo, si abres directamente `Temporada 1/` con capítulos de esa temporada, los mantiene en esa misma carpeta.
- Si activas **Incluir subcarpetas** y mueves episodios fuera de subcarpetas antiguas (p. ej. `Furia.HDTV/`), elimina automáticamente las subcarpetas de origen que queden completamente vacías.

### 3. Propuesta de borrado para archivos sin numeración
Los archivos que no contienen patrón de temporada/episodio (como `sample.avi`, `.nfo`, `.txt`, trailers, imágenes, etc.) aparecen en un panel independiente: **Archivos sin numeración propuestos para borrar**.
- Los archivos pequeños, muestras o extras (`sample`, `trailer`, `muestra`, `.nfo`, `.txt`, etc.) vienen preseleccionados.
- Los **vídeos grandes (`≥ 100 MB`)** sin palabras de muestra/trailer quedan **desmarcados por seguridad** y etiquetados para revisión manual (para evitar borrar una película por accidente).
- El borrado es una acción separada que exige pulsar **Borrar** y **confirmar en un diálogo** con la lista exacta y tamaño total (es permanente y no se revierte con *Deshacer*).

### 4. Seguridad, edición manual y deshacer
- **Vista previa antes de tocar el disco:** resalta en tachado el texto que se eliminará, muestra la carpeta destino y avisa de cualquier conflicto de nombres (incluso entre subcarpetas distintas).
- **Edición manual en línea:** pulsa **Editar** en cualquier fila para ajustar el nombre destino; los conflictos se recalculan al instante.
- **Compatible con discos de red SMB/Samba:** los renombrados/movimientos normales se ejecutan en un solo paso (`rename`), y en los casos que requieren archivo temporal (p. ej. cambio solo de mayúsculas/minúsculas) nunca se usa punto inicial (`.`), evitando que los archivos queden marcados como *Ocultos* en recursos de red.
- **Deshacer último cambio:** devuelve los archivos renombrados/movidos a su nombre y carpeta anteriores y elimina las carpetas recién creadas que queden vacías.

### 5. Opciones de configuración en la interfaz
- **Formato:** `1X09` (X mayúscula), `1x09` (x minúscula) o `S01E09`.
- **Episodio:** `2 dígitos (09)`, `3 dígitos (009)` o `Sin ceros (9)`.
- **Temporada:** `Sin ceros (1)` o `2 dígitos (01)`.
- **Agrupar en carpetas (Serie / Temporada):** activado por defecto (desactívalo si solo quieres renombrar sin mover).
- **Incluir subcarpetas:** desactivado por defecto (si abres una carpeta que solo contiene subcarpetas, la app ofrece un botón rápido para buscar en ellas).
- **Modo oscuro / claro:** botón en la cabecera que respeta la preferencia del sistema y guarda tu elección en el navegador.
- **Selector de idioma:** cambia al instante entre **Español**, **English**, **Français**, **Português** y **Deutsch** (detecta el idioma del navegador y guarda tu elección).

---

## Instalación y despliegue

### Requisitos
- **Opción Docker (recomendada para servidor Linux/NAS):** Docker y Docker Compose.
- **Opción local sin Docker:** Node.js `>= 18` (no requiere `npm install`).
- Para seleccionar carpetas locales de Windows o discos de red desde un servidor remoto se necesita **Chrome** o **Edge** (mediante `File System Access API`).

---

### Opción 1: Docker + HTTPS con Caddy (recomendada para servidor Linux / red local)

Chrome y Edge solo permiten seleccionar carpetas locales de Windows o discos de red (`P:\...`) desde **`https://`** de confianza o `localhost`. Por eso `docker-compose.yml` incluye **Caddy** como proxy inverso HTTPS automático (`tls internal`), exponiendo:
- **HTTPS** en el puerto **`3443`** (acceso principal).
- **HTTP** en el puerto **`3456`** (permite descargar el certificado raíz público `/caddy-root.crt` y usar *Explorar servidor* como alternativa).

#### 1. Clona el repositorio
```bash
git clone https://github.com/<TU-USUARIO>/Renombra-Capitulos.git
cd Renombra-Capitulos
```

#### 2. Configura la IP y arranca los contenedores

**Automático en Linux (recomendado):**
```bash
chmod +x iniciar-docker.sh
./iniciar-docker.sh
```
Detecta la IP LAN del servidor, la guarda en `.env` y ejecuta `docker compose up -d --build`. Si el servidor tiene varias interfaces de red, pásale la IP explícitamente:
```bash
./iniciar-docker.sh 192.168.1.50
```

**Manual (Portainer, Dockge, NAS, Windows o CLI):**
```bash
cp .env.example .env
# Edita .env y cambia SERVER_HOST por la IP local o hostname del servidor (ej. 192.168.1.50)
docker compose up -d --build
```

#### 3. Instala el certificado raíz de Caddy en tu PC con Windows (una sola vez)
Para que Chrome/Edge reconozcan `https://IP-DEL-SERVIDOR:3443` como conexión segura real sin advertencia ni bloqueo de carpetas:

1. Abre en tu navegador: `http://IP-DEL-SERVIDOR:3456/caddy-root.crt` para descargar el certificado público `caddy-root.crt`.
   *(Alternativa por SSH: `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./caddy-root.crt`.)*
2. En Windows haz doble clic en `caddy-root.crt` → **Instalar certificado...**
3. Elige **Equipo local** → **Colocar todos los certificados en el siguiente almacén** → **Examinar...** → **Entidades de certificación raíz de confianza** → **Aceptar** → **Finalizar**.
4. Reinicia Chrome o Edge y abre **`https://IP-DEL-SERVIDOR:3443`**.

> Gracias al volumen persistente `caddy_data`, el certificado raíz no cambia al reiniciar o actualizar los contenedores, por lo que solo necesitas instalarlo una vez por servidor.

#### 4. Uso desde Windows
Pulsa **Seleccionar carpeta del PC** y elige la subcarpeta que quieras organizar (por ejemplo `P:\descargas\Renombra` o cualquier carpeta local de `C:\`/`D:\`).

> **Nota:** Chrome y Edge bloquean el acceso a carpetas raíz protegidas (`C:\`, `P:\` o `Descargas` directamente). Selecciona una subcarpeta concreta dentro de ellas.

#### Alternativa: montar un disco de red SMB/NAS dentro del contenedor
Si quieres usar la app desde Firefox, móvil o sin instalar el certificado en Windows, puedes montar tu carpeta local o recurso SMB/CIFS directamente en `/media` (hay un ejemplo comentado en `docker-compose.yml`) y pulsar **Explorar servidor**.

#### Variables de entorno

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `SERVER_HOST` | `localhost` | IP local o hostname para el que Caddy emite el certificado HTTPS. |
| `HTTPS_PORT` | `3443` | Puerto HTTPS publicado por Caddy. |
| `HTTP_PORT` | `3456` | Puerto HTTP publicado por Caddy (descarga de `caddy-root.crt` y fallback). |
| `MEDIA_PATH` | `./Ejemplo` | Carpeta del host montada en `/media` para **Explorar servidor**. |
| `MEDIA_DIR` | `/media` | Carpeta inicial del botón **Explorar servidor**. |
| `PORT` | `3456` | Puerto interno del servidor Node.js. |
| `HOST` | `0.0.0.0` (Docker) / `127.0.0.1` (local) | Dirección de escucha del servidor Node.js. |

#### Comandos Docker útiles
```bash
# Arrancar o actualizar
docker compose up -d --build

# Ver logs
docker compose logs -f caddy renombra

# Detener (mantiene el certificado en caddy_data)
docker compose down
```

---

### Opción 2: Ejecución local en Windows (sin Docker)

No requiere instalar paquetes ni certificados:
1. Clona o descarga el repositorio.
2. Haz doble clic en `iniciar.bat` (o ejecuta `node server.js` en la carpeta del proyecto).
3. Se abrirá `http://localhost:3456` y el botón **Seleccionar carpeta del PC** usará el selector nativo de Windows.

---

## Estructura del proyecto

```text
├── server.js            # Servidor HTTP/HTTPS local y API (/api/scan, /api/rename, /api/delete, /api/undo, /api/browse)
├── lib/
│   ├── renamer.js       # Motor de análisis, agrupación por serie/temporada y clasificación de borrado (Node y navegador)
│   └── fsOps.js         # Operaciones seguras en disco (movimiento directo, limpieza de carpetas vacías, borrado validado)
├── public/
│   ├── index.html       # Interfaz web
│   ├── styles.css       # Estilos (modo claro y oscuro)
│   ├── i18n.js          # Traducciones (ES, EN, FR, PT, DE)
│   └── app.js           # Lógica cliente (modo servidor y modo File System Access API del navegador)
├── test/
│   ├── renamer.test.js  # Tests unitarios del motor de renombrado y agrupación
│   └── api.test.js      # Tests de integración de la API
├── Dockerfile           # Imagen ligera basada en node:22-alpine
├── docker-compose.yml   # Orquestación de Renombra + Caddy HTTPS
├── Caddyfile            # Configuración de proxy inverso HTTPS interno y descarga segura de caddy-root.crt
├── iniciar-docker.sh    # Script automático de despliegue en Linux
├── iniciar.bat          # Lanzador local para Windows
└── .env.example         # Plantilla de variables de entorno
```

## Tests

```bash
npm test
```

## Licencia

Distribuido bajo la licencia **MIT**. Consulta el archivo [LICENSE.txt](./LICENSE.txt) para más detalles.
