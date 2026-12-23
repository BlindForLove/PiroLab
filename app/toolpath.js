// Parseo y renderizado rápido del G-code real para la vista previa.
// Soporta trabajos de más de un millón de líneas mediante arrays tipados y caché incremental.

export const KIND_RAPID = 0;
export const KIND_OUTLINE = 1;
export const KIND_SHADE = 2;
export const KIND_CUT = 3;
export const KIND_DETAIL = 4;

const OP_KIND = { outline: KIND_OUTLINE, shade: KIND_SHADE, cut: KIND_CUT, detail: KIND_DETAIL };
export const OP_COLOR = {
  [KIND_OUTLINE]: '#4db3ff',
  [KIND_SHADE]: '#d8dce0',
  [KIND_CUT]: '#ff5a4f',
  [KIND_DETAIL]: '#5fd17a',
};
export const OP_NAME = {
  [KIND_RAPID]: 'Desplazamiento',
  [KIND_OUTLINE]: 'Contorno marcado',
  [KIND_SHADE]: 'Sombreado',
  [KIND_CUT]: 'Corte',
  [KIND_DETAIL]: 'Detalles',
};

// Paleta por potencia (0..255): azul frío -> ámbar -> rojo intenso
const PWR_COLORS = Array.from({ length: 32 }, (_, i) => {
  const t = i / 31;
  let r, g, b;
  if (t < 0.5) {
    const u = t * 2;
    r = Math.round(77 + (255 - 77) * u);
    g = Math.round(179 + (178 - 179) * u);
    b = Math.round(255 + (36 - 255) * u);
  } else {
    const u = (t - 0.5) * 2;
    r = Math.round(255 + (255 - 255) * u);
    g = Math.round(178 + (74 - 178) * u);
    b = Math.round(36 + (64 - 36) * u);
  }
  return `rgb(${r},${g},${b})`;
});

// Paleta de quemado sobre madera (0..31): tostado suave -> pirograbado oscuro
const WOOD_COLORS = Array.from({ length: 32 }, (_, i) => {
  const t = (i + 1) / 32;
  const r = Math.round(115 - 78 * t);
  const g = Math.round(68 - 50 * t);
  const b = Math.round(30 - 23 * t);
  const a = (0.16 + 0.78 * (t ** 0.85)).toFixed(3);
  return `rgba(${r},${g},${b},${a})`;
});

// Parseo de una sola pasada sin asignaciones intermedias por línea.
export function parseToolpath(lines, ops = [], sMax = 1000) {
  const n = lines.length;
  const x0 = new Float32Array(n);
  const y0 = new Float32Array(n);
  const x1 = new Float32Array(n);
  const y1 = new Float32Array(n);
  const kind = new Uint8Array(n);
  const power = new Uint8Array(n);
  const lineIdx = new Int32Array(n);

  let count = 0;
  let x = 0, y = 0, s = 0, g = 0, abs = true, laserOn = false;
  let opIdx = 0;
  const opCount = ops.length;
  const invS = sMax > 0 ? 255 / sMax : 0;

  for (let i = 0; i < n; i++) {
    while (opIdx < opCount && i >= ops[opIdx].endLine) opIdx++;
    const curOp = opIdx < opCount && i >= ops[opIdx].startLine ? (OP_KIND[ops[opIdx].kind] || KIND_OUTLINE) : KIND_OUTLINE;

    const line = lines[i];
    const len = line.length;
    let nx = x, ny = y, hasMove = false;
    let p = 0;
    while (p < len) {
      const ch = line.charCodeAt(p);
      if (ch === 59) break; // ';' comentario
      if (ch === 40) { // '(' comentario
        const end = line.indexOf(')', p + 1);
        p = end < 0 ? len : end + 1;
        continue;
      }
      if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122)) {
        const letter = ch >= 97 ? ch - 32 : ch;
        p++;
        while (p < len && line.charCodeAt(p) === 32) p++;
        const start = p;
        if (p < len && (line.charCodeAt(p) === 45 || line.charCodeAt(p) === 43)) p++;
        while (p < len) {
          const c = line.charCodeAt(p);
          if ((c >= 48 && c <= 57) || c === 46) p++;
          else break;
        }
        if (p > start) {
          const val = +line.slice(start, p);
          if (Number.isFinite(val)) {
            if (letter === 71) { // G
              if (val === 0) g = 0;
              else if (val === 1) g = 1;
              else if (val === 90) abs = true;
              else if (val === 91) abs = false;
            } else if (letter === 77) { // M
              if (val === 3 || val === 4) laserOn = true;
              else if (val === 5 || val === 2 || val === 30) laserOn = false;
            } else if (letter === 83) { // S
              s = val;
            } else if (letter === 88) { // X
              nx = abs ? val : x + val;
              hasMove = true;
            } else if (letter === 89) { // Y
              ny = abs ? val : y + val;
              hasMove = true;
            }
          }
        }
      } else {
        p++;
      }
    }

    if (hasMove && (nx !== x || ny !== y)) {
      const burning = laserOn && g === 1 && s > 0;
      x0[count] = x;
      y0[count] = y;
      x1[count] = nx;
      y1[count] = ny;
      kind[count] = burning ? curOp : KIND_RAPID;
      power[count] = burning ? Math.max(1, Math.min(255, Math.round(s * invS))) : 0;
      lineIdx[count] = i;
      count++;
      x = nx;
      y = ny;
    }
  }

  return {
    count,
    totalLines: n,
    x0: x0.subarray(0, count),
    y0: y0.subarray(0, count),
    x1: x1.subarray(0, count),
    y1: y1.subarray(0, count),
    kind: kind.subarray(0, count),
    power: power.subarray(0, count),
    lineIdx: lineIdx.subarray(0, count),
  };
}

// Renderizador con canvas fuera de pantalla e incremento suave para el deslizador.
export class ToolpathRenderer {
  constructor() {
    this.off = null;
    this.octx = null;
    this.key = '';
    this.drawn = 0;
    this.tp = null;
    this.checkpoints = [];
    this.cpStep = 0;
  }

  reset() {
    this.key = '';
    this.drawn = 0;
    this.checkpoints = [];
  }

  _ensureOff(w, h, key, tp) {
    if (this.tp !== tp || this.key !== key || !this.off || this.off.width !== w || this.off.height !== h) {
      if (!this.off || this.off.width !== w || this.off.height !== h) {
        this.off = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
        this.octx = this.off.getContext('2d');
      } else {
        this.octx.clearRect(0, 0, w, h);
      }
      this.tp = tp;
      this.key = key;
      this.drawn = 0;
      this.checkpoints = [];
      this.cpStep = tp && tp.count > 80000 ? Math.ceil(tp.count / 6) : 0;
    }
  }

  _drawRange(from, to, V, bedH, D, colorMode, showRapids) {
    if (to <= from) return;
    const tp = this.tp, ctx = this.octx;
    const { x0, y0, x1, y1, kind, power } = tp;
    const vx = V.x, vy = V.y, vk = V.k;

    ctx.save();
    ctx.setTransform(D, 0, 0, D, 0, 0);
    ctx.lineCap = 'round';

    let activeStyle = null;
    let activeRapid = false;
    let activeWidth = 0;
    let segsInPath = 0;

    const flush = () => {
      if (segsInPath > 0) {
        ctx.stroke();
        ctx.beginPath();
        segsInPath = 0;
      }
    };

    const startStyle = (style, isRapid, width) => {
      flush();
      activeStyle = style;
      activeRapid = isRapid;
      activeWidth = width;
      ctx.beginPath();
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.setLineDash(isRapid ? [4, 4] : []);
    };

    const cpStep = this.cpStep;

    for (let i = from; i < to; i++) {
      const k = kind[i];
      if (k === KIND_RAPID) {
        if (!showRapids) {
          if (cpStep && ((i + 1) % cpStep === 0)) this._saveCheckpoint(i + 1, flush);
          continue;
        }
        const style = 'rgba(130, 145, 160, 0.45)';
        if (activeStyle !== style || !activeRapid || segsInPath >= 4096) startStyle(style, true, 0.8);
      } else {
        const isWood = colorMode === 'wood';
        const isDot = Math.hypot(x1[i] - x0[i], y1[i] - y0[i]) < 0.06;
        const style = isWood
          ? (k === KIND_CUT ? '#190b03' : WOOD_COLORS[power[i] >> 3])
          : colorMode === 'power' ? PWR_COLORS[power[i] >> 3] : OP_COLOR[k];
        const w = isDot
          ? Math.max(isWood ? 1.3 : 1.6, vk * 0.24)
          : isWood
            ? Math.max(0.55, vk * (k === KIND_CUT ? 0.24 : k === KIND_SHADE ? 0.105 : 0.18))
            : Math.max(1, Math.min(2.2, vk * 0.25));
        if (activeStyle !== style || activeRapid || activeWidth !== w || segsInPath >= 4096) startStyle(style, false, w);
      }
      const ax = vx + x0[i] * vk, ay = vy + (bedH - y0[i]) * vk;
      const bx = vx + x1[i] * vk, by = vy + (bedH - y1[i]) * vk;
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      segsInPath++;

      if (cpStep && ((i + 1) % cpStep === 0)) this._saveCheckpoint(i + 1, flush);
    }
    flush();
    ctx.restore();
  }

  _saveCheckpoint(step, flush) {
    if (this.checkpoints.some(c => c.step === step)) return;
    flush();
    const copy = new OffscreenCanvas(this.off.width, this.off.height);
    copy.getContext('2d').drawImage(this.off, 0, 0);
    this.checkpoints.push({ step, canvas: copy });
  }

  // Devuelve el canvas con los segmentos 0..target dibujados.
  render(tp, target, w, h, D, V, bedH, colorMode, showRapids) {
    const key = `${V.k.toFixed(4)}|${V.x.toFixed(2)}|${V.y.toFixed(2)}|${bedH}|${colorMode}|${showRapids ? 1 : 0}`;
    this._ensureOff(w, h, key, tp);
    if (!tp || !tp.count) return this.off;

    const clamped = Math.max(0, Math.min(tp.count, target));
    if (clamped < this.drawn) {
      // Buscar el punto de control más cercano por debajo para no redibujar todo
      let best = null;
      for (const cp of this.checkpoints) {
        if (cp.step <= clamped && (!best || cp.step > best.step)) best = cp;
      }
      this.octx.setTransform(1, 0, 0, 1, 0, 0);
      this.octx.clearRect(0, 0, w, h);
      if (best) {
        this.octx.drawImage(best.canvas, 0, 0);
        this.drawn = best.step;
      } else {
        this.drawn = 0;
      }
    }
    if (clamped > this.drawn) {
      this._drawRange(this.drawn, clamped, V, bedH, D, colorMode, showRapids);
      this.drawn = clamped;
    }
    return this.off;
  }
}
