# X to Markdown

Extensión de Google Chrome que convierte **posts, hilos y artículos de X (Twitter) a Markdown**, 100% en local, sin cuentas, sin APIs y gratis.

## Qué hace

- **Hilo** – detecta el tweet enfocado y añade los tweets consecutivos del mismo autor.
- **Solo este post** – exporta únicamente el tweet abierto.
- **Todo lo visible** – exporta todos los tweets renderizados en la página (útil para timelines o respuestas).
- **Artículos largos** (`/i/article/…` o "longform notes") – convierte títulos, listas, citas, imágenes y enlaces a Markdown.
- Copia al portapapeles o descarga como `.md`.

Toda la extracción se hace leyendo el DOM de la pestaña activa — **nada sale del navegador**.

## Instalación (modo desarrollador)

1. Descarga o clona esta carpeta (`x-to-markdown/`).
2. Abre `chrome://extensions` en Chrome / Edge / Brave.
3. Activa **Modo de desarrollador** (arriba a la derecha).
4. Pulsa **Cargar descomprimida** y selecciona la carpeta `x-to-markdown/`.
5. Fija el icono de la extensión en la barra para tenerlo a mano.

## Uso

1. Abre un post, hilo o artículo en `x.com` (también funciona en `twitter.com`).
2. Haz click en el icono de la extensión.
3. Elige el modo (**Hilo** / **Solo este post** / **Todo lo visible**).
4. Pulsa **Extraer** → aparece el Markdown en la caja.
5. Usa **Copiar** o **Descargar .md**.

## Formato de salida

Un hilo queda así (ejemplo):

```markdown
# Hilo de Nombre Autor (@handle)

[Fuente](https://x.com/handle/status/123)

---

### 1/3
**Nombre Autor (@handle)**
_2026-04-15 10:30 UTC · [Ver en X](https://x.com/handle/status/123)_

Texto del tweet con [enlace](https://ejemplo.com) y #hashtag.

![alt](https://pbs.twimg.com/media/xxx?format=jpg&name=orig)

_💬 12  ·  🔁 34  ·  ❤️ 210_

---
```

## Limitaciones

- Solo extrae lo **ya renderizado** en la página. Si un hilo es muy largo, desplázate antes para que X cargue todos los tweets.
- Los vídeos se enlazan a su imagen de poster (X no expone URLs directas de vídeo sin sesión autenticada).
- X cambia su DOM a menudo — si algo deja de funcionar, los selectores a revisar están en `content.js` (`data-testid="tweet"`, `tweetText`, `User-Name`, `longformNoteTweet`).

## Estructura del proyecto

```
x-to-markdown/
├── manifest.json   ← Manifest V3
├── popup.html      ← UI del popup
├── popup.css
├── popup.js        ← lógica: mensajería, copiar, descargar
├── content.js      ← extracción del DOM y conversión a Markdown
└── README.md
```

## Privacidad

Ningún dato sale del navegador. No se usa fetch externo, ni analytics, ni tokens. Los permisos (`activeTab`, `scripting`, `clipboardWrite`, `downloads`) son los mínimos necesarios para leer la pestaña activa, copiar al portapapeles y guardar el `.md`.
