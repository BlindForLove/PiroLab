# PiroLab

Programa de Windows para grabar y cortar con la láser **Genmitsu Kortek**. Añades un PNG o JPG y PiroLab saca el contorno, el sombreado y la línea de corte, con el tamaño y la posición exactos en milímetros.

![Ventana principal con un búho listo para grabar](docs/principal.png)

> [!WARNING]
> Por ahora solo está probado con la máquina simulada, no con una Kortek real. Haz la primera prueba con material de descarte, gafas puestas y sin dejar la máquina sola.

## Qué hace

Cada imagen puede llevar tres trabajos, que se hacen siempre en este orden:

1. **Contorno marcado** (azul): repasa las líneas del dibujo.
2. **Sombreado**: graba la imagen.
3. **Corte** (rojo): recorta la pieza, con la separación que elijas. Va al final porque la pieza puede soltarse.

Lo que ves en la mesa es lo que se va a grabar.

### Contornos

![Los tres tipos de contorno](docs/contornos.png)

De izquierda a derecha: **solo la silueta exterior**, **silueta y huecos** (por ejemplo, el agujero de un llavero) y **todas las líneas del dibujo**. Para el corte están los dos primeros.

Si el PNG tiene fondo transparente, la silueta sale de la transparencia. Si no, PiroLab separa el dibujo del fondo blanco, y puedes ajustarlo con **Sensibilidad**.

### Sombreado

![Los tres tipos de sombreado](docs/sombreados.png)

De izquierda a derecha: **puntos** (fotos), **grises por potencia** (degradados suaves) y **blanco y negro** (logos).

### Tamaño, posición y ajustes

<img src="docs/ajustes.png" alt="Panel de ajustes de una pieza" width="260" align="right">

- Escribe X, Y, ancho, alto y giro, o arrastra la pieza y sus esquinas con el ratón.
- Los nueve cuadraditos eligen a qué punto de la pieza se refieren X e Y.
- El margen vacío de la imagen se recorta: 60 mm son 60 mm de dibujo.
- En **Material** están los ajustes del manual de la Kortek para láser de 2,5, 5 y 10 W. Son un punto de partida: haz siempre una prueba.

| Tecla | Acción |
|---|---|
| Flechas | Mover 1 mm |
| Mayús + flechas | Mover 10 mm |
| Ctrl + flechas | Mover 0,1 mm |
| Supr | Quitar la pieza |

<br clear="right">

## Instalar

Todavía no hay una versión publicada para descargar. Para crear el instalador necesitas [Node.js](https://nodejs.org):

```
npm install
npm run exe
```

Sale en `dist/Instalar-PiroLab.exe`. Al ejecutarlo se instala PiroLab y aparece su icono en el escritorio. No está firmado, así que Windows puede avisar: **Más información → Ejecutar de todas formas**.

## Grabar

![Trabajo en marcha con la máquina simulada](docs/grabando.png)

1. Elige arriba a la derecha la potencia de tu láser y añade la imagen.
2. Cierra CutLabX, conecta la máquina y pulsa **Conectar por USB**. Si no la encuentra, instala el driver CH340 de la tarjeta TF.
3. Pulsa **Ir al origen (homing)**. Sin este paso no se puede grabar.
4. Pulsa **Encuadrar** para ver sobre el material el rectángulo que va a ocupar. **Luz %** es la potencia del punto; con 0 va apagado.
5. Enfoca el láser y pulsa **Grabar**. Puedes pausar o parar en cualquier momento.

El 0,0 es la esquina delantera izquierda. Si algo se sale del área, PiroLab no deja grabar.

**Sin máquina:** el botón **Simular** permite probarlo todo. **Exportar G-code** guarda un `.nc` para grabar desde la tarjeta TF.

## Para desarrollar

`npm start` abre el programa y `npm test` pasa las pruebas.

| Archivo | Contenido |
|---|---|
| `app/core.js` | Contornos, sombreado y generación de G-code |
| `app/grbl.js` | Comunicación con la máquina (GRBL, 115200 baudios) y simulador |
| `app/presets.js` | Ajustes de materiales |
| `app/app.js`, `index.html`, `style.css` | Interfaz |
| `main.js` | Ventana de escritorio y elección del puerto USB |

---

Proyecto independiente, sin relación con Genmitsu ni SainSmart.
