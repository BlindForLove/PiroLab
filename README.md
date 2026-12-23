# PiroLab

Programa de Windows para grabar y cortar con la láser **Genmitsu Kortek**. Convierte un PNG o JPG en contorno, sombreado, detalles interiores y corte, y genera cajas, llaveros y piezas grabadas por las dos caras. Todo con el tamaño y la posición exactos en milímetros.

**[Descargar Instalar-PiroLab.exe para Windows](https://github.com/BlindForLove/PiroLab/releases/latest/download/Instalar-PiroLab.exe)**

![Preparar una pieza](docs/principal.png)

> [!WARNING]
> Por ahora solo está probado con la máquina simulada, no con una Kortek real. Haz la primera prueba con material de descarte, gafas puestas y sin dejar la máquina sola.

## Cómo se trabaja

1. **Preparar:** añade imágenes o crea una caja, y colócalas en las hojas de madera.
2. **Preparar hoja:** calcula el recorrido y abre la **vista previa**, donde puedes reproducirlo paso a paso, ver cuánto tarda o activar **En madera** para ver cómo queda quemado sobre tu tabla. Lo que ves es exactamente lo que se graba.
3. **Máquina:** conecta por USB, haz el homing, encuadra y pulsa **Grabar**. Durante el grabado puedes subir o bajar la **velocidad y la potencia en directo** (del 10 % al 200 %) sin detener la máquina. Al acabar una hoja, PiroLab pasa a la siguiente y te dice qué hacer.

![Vista previa del recorrido](docs/previa.png)

En cada hoja el orden es siempre contorno, sombreado, detalles y corte. El corte va al final porque la pieza puede soltarse.

## Tabla de madera a medida

![Colocar una tabla de madera y previsualizar encima](docs/tabla.png)

Si trabajas con un retal o una tabla concreta (por ejemplo, **16 × 11 cm** o **11 × 16 cm**), activa **Tabla de madera**:

- Pon sus medidas y colócala en cualquier sitio de la mesa arrastrando su etiqueta, escribiendo **X / Y** o llevando el cabezal a tu madera real y pulsando **Esquina al láser** o **Centro al láser** (sin depender de pegarla al 0,0 del homing).
- Coloca la imagen encima, pulsa **En tabla** para centrarla sobre la madera y usa **Encuadrar tabla** para comprobar con el punto de luz dónde cae la tabla física. Si el diseño se sale de la madera, PiroLab te avisa.
- En **Vista previa → En madera** (o pulsando **Acabado** arriba a la derecha en *Preparar*) ves una **simulación física aproximada de cómo va a quedar realmente quemada la pieza** según el **estilo de madera** (*Tilo*, *Abedul*, *Pino*, *Bambú*, *Haya*, *Roble*, *Cerezo*, *Nogal oscuro* o *DM/MDF*), los vatios del láser, la **potencia %**, la **velocidad (`mm/min`)** y las **pasadas**, con avisos automáticos si el quemado va a quedar muy flojo, si falta contraste en maderas oscuras, si va a carbonizar/ahumar bordes o si el corte no llegará a atravesar.

![Vista previa del quemado sobre la madera](docs/madera.png)

![Comparativa de maderas, potencias y velocidades](docs/maderas.png)

## Contornos

![Los tres tipos de contorno](docs/contornos.png)

**Solo la silueta exterior**, **silueta y huecos** o **todas las líneas del dibujo**. El corte también puede ser una **placa redonda** o **rectangular** alrededor de la imagen, que va mejor con fotos.

## Sombreado

![Los tres tipos de sombreado](docs/sombreados.png)

**Tramado por barrido** (fotos suaves línea a línea), **Puntos reales / punteado** (pirograbado punto a punto real, donde el láser va picando punto por punto con separación y milisegundos ajustables sin unir líneas), **grises por potencia** (degradados suaves) y **blanco y negro** (logos).

## Detalles

![Repasar los trazos interiores](docs/detalles.png)

Activa **Detalles** para repasar por dentro los rasgos del dibujo —como ojos, alas, pliegues o cambios de tono— sin repetir la silueta exterior. Da profundidad sobre el sombreado y se ajusta en directo en verde sobre la pieza para decidir cuánto detalle meter o quitarlo si no convence.

## Llaveros

Marca **Llavero** en cualquier imagen y PiroLab añade una argolla con su agujero, unida a la silueta y sin pisar el dibujo. Puedes cambiar el agujero, el borde y la posición. Si la pieza va a salir en trozos sueltos, te avisa.

## Cajas

![Crear una caja](docs/caja.png)

Pon las medidas, el grosor y el tipo de tapa. PiroLab calcula las caras con dientes que encajan, las reparte en las hojas de madera que hagan falta y te enseña la caja en 3D. También puede grabar una imagen en las caras.

![Las caras repartidas en la madera](docs/hojas.png)

Antes de gastar una tabla, usa **Cortar prueba de encaje**: dos trozos pequeños para ajustar el **ancho del corte (kerf)**. Si quedan flojos, súbelo; si no entran, bájalo.

## Dos caras

![Grabar la parte de atrás](docs/doscaras.png)

Para que la pieza quede en su sitio al darle la vuelta, la máquina corta un molde:

1. **Cara A:** graba y corta la pieza.
2. **Molde:** corta el hueco, en espejo, en un cartón pegado a la base. Vigílalo, el cartón prende con facilidad.
3. **Cara B:** gira la pieza como la página de un libro, métela en el hueco, enfoca y graba.

No muevas el cartón entre los pasos 2 y 3. Si la pieza no entra o baila, cambia la **holgura del molde**.

## Atajos

| Tecla | Acción |
|---|---|
| Flechas | Mover 1 mm (Mayús 10 mm, Ctrl 0,1 mm) |
| Rueda · Espacio y arrastrar | Zoom · Mover la vista |
| Ctrl+Z · Ctrl+Y | Deshacer · Rehacer |
| Supr | Quitar la pieza |

## Antes de grabar

- El 0,0 es la esquina delantera izquierda. Sin homing no se puede grabar, y si algo se sale del área tampoco.
- **Encuadrar** dibuja el rectángulo que ocupará el trabajo (también tienes **Encuadrar pieza** y **Luz %** directamente dentro de *Tamaño y posición* de cada imagen para ir moviendo, redimensionando y encuadrando sin cambiar de pestaña). **Luz %** es la potencia del punto; con 0 va apagado.
- Los ajustes de **Material** son los del manual de la Kortek (2,5, 5 y 10 W). Los del contorno marcado y el cartón son orientativos. Haz siempre una prueba.
- Si no encuentra la máquina, cierra CutLabX e instala el driver CH340 de la tarjeta TF.
- **Ajuste en directo:** en la pestaña **Máquina**, mientras graba, puedes variar la **velocidad** y la **potencia** entre el 10 % y el 200 % al instante sin parar el trabajo.
- **Simular** permite probarlo todo sin máquina. **Exportar G-code** guarda un `.nc` por hoja para la tarjeta TF.

## Instalar

1. Descarga **[Instalar-PiroLab.exe](https://github.com/BlindForLove/PiroLab/releases/latest/download/Instalar-PiroLab.exe)** desde la sección de [Releases](https://github.com/BlindForLove/PiroLab/releases).
2. Ejecútalo con doble clic: se instala solo y crea el acceso directo en el escritorio (no necesitas instalar Node.js ni nada más).
3. Al no llevar certificado de pago, Windows puede mostrar *"Windows protegió su PC"*: pulsa **Más información → Ejecutar de todas formas**.

## Para desarrollar

Con [Node.js](https://nodejs.org): `npm install`, `npm start` abre el programa, `npm test` pasa las pruebas y `npm run exe` genera `dist/Instalar-PiroLab.exe`.

| Archivo | Contenido |
|---|---|
| `app/core.js` | Contornos, llaveros, sombreado y G-code |
| `app/details.js` | Detección y trazado de líneas de detalle interiores |
| `app/box.js` · `app/twoside.js` | Cajas y reparto en hojas · Molde para dos caras |
| `app/grbl.js` | Comunicación con la máquina (GRBL, 115200 baudios) y simulador |
| `app/toolpath.js` · `app/view3d.js` | Vista previa del recorrido · Caja en 3D |
| `app/wood.js` | Simulación física de estilos de madera, quemado térmico y corte |
| `app/presets.js` | Ajustes de materiales |
| `app/app.js`, `index.html`, `style.css` | Interfaz |
| `main.js` | Ventana de escritorio y puerto USB |

---

Proyecto independiente, sin relación con Genmitsu ni SainSmart. Incluye [three.js](https://threejs.org) (licencia MIT).
