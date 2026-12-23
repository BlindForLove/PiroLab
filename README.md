# PiroLab

Convierte una imagen PNG o JPG en contorno, sombreado y corte, con tamaño y posición exactos en mm. Programa para la grabadora Genmitsu Kortek (GRBL por USB, 115200 baudios).

> **Aviso:** por ahora solo se ha probado con la máquina simulada, no con una Kortek real. Haz la primera prueba con material de descarte, gafas puestas y sin dejar la máquina sola.

Proyecto independiente, sin relación con Genmitsu ni SainSmart.

- **Abrir:** doble clic en `Abrir PiroLab.bat`. Necesita Node.js y Chrome o Edge. No usa Internet.
- **Pruebas:** `npm test`

| Archivo | Contenido |
|---|---|
| `app/core.js` | Contornos, sombreado y generación de G-code |
| `app/grbl.js` | Comunicación con la máquina y simulador |
| `app/presets.js` | Tablas de materiales del manual oficial |
| `app/app.js`, `index.html`, `style.css` | Interfaz |
| `server.js` | Servidor local que abre el programa |

Teclado en la mesa: flechas 1 mm, Mayús 10 mm, Ctrl 0,1 mm, Supr quita la pieza.
