// Parseo y renderizado rápido del G-code real para la vista previa.
// Soporta trabajos de más de un millón de líneas mediante arrays tipados y caché incremental.
import { getWood, calcFluence, burnResponse } from './wood.js';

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

// Parseo de una sola pasada sin asignaciones intermedias por línea.
export function parseToolpath(lines, ops = [], sMax = 1000) {
  const n = lines.length;
  const x0 = new Float32Array(n);
  const y0 = new Float32Array(n);
  const x1 = new Float32Array(n);
  const y1 = new Float32Array(n);
  const kind = new Uint8Array(n);
  const power = new Uint8Array(n);
  const feed = new Uint16Array(n);
  const lineIdx = new Int32Array(n);

  let count = 0;
  let x = 0, y = 0, s = 0, f = 1000, g = 0, abs = true, laserOn = false;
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
            } else if (letter === 70) { // F
              f = Math.max(1, Math.min(65535, Math.round(val)));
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
      feed[count] = f;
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
    feed: feed.subarray(0, count),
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

  _drawRange(from, to, V, bedH, D, colorMode, showRapids, woodOpts) {
    if (to <= from) return;
    const tp = this.tp, ctx = this.octx;
    const { x0, y0, x1, y1, kind, power, feed } = tp;
    const vx = V.x, vy = V.y, vk = V.k;
    const isWood = colorMode === 'wood';
    const woodId = woodOpts?.wood || 'tilo';
    const watt = +(woodOpts?.watt || 10);
    const interval = +(woodOpts?.interval || 0.1);
    const wInfo = isWood ? getWood(woodId) : null;
    const woodStyleCache = isWood ? new Map() : null;

    const getWoodSeg = (k, pwrByte, fMmMin, segLen) => {
      const isDot = segLen < 0.06;
      const qF = Math.max(20, Math.round((fMmMin || 1000) / 25) * 25);
      const qP = pwrByte >> 2;
      const key = (k << 24) | (isDot ? (1 << 23) : 0) | (qP << 16) | qF;
      let hit = woodStyleCache.get(key);
      if (hit) return hit;
      const pwrPct = (pwrByte / 255) * 100;
      if (k === KIND_CUT) {
        const { fluence, lineJ } = calcFluence({ watt, power: pwrPct, speed: qF, mode: 'cut' });
        const through = lineJ >= wInfo.cutJ * 0.85;
        if (through) {
          hit = { style: 'rgba(14, 10, 8, 0.96)', w: Math.max(1.1, vk * 0.24), halo: 'rgba(85, 44, 14, 0.22)' };
        } else {
          const br = burnResponse(woodId, fluence);
          hit = { style: `rgba(${br.r},${br.g},${br.b},${br.alpha.toFixed(3)})`, w: Math.max(0.7, vk * 0.16), halo: null };
        }
      } else if (isDot) {
        const dotMs = Math.max(1, (0.03 * 60000) / qF);
        const { fluence } = calcFluence({ watt, power: pwrPct, dotMs, mode: 'dots' });
        const br = burnResponse(woodId, fluence);
        const grow = 1 + br.overburn * 0.55;
        hit = {
          style: `rgba(${br.r},${br.g},${br.b},${Math.min(0.98, br.alpha + 0.08).toFixed(3)})`,
          w: Math.max(1.15, vk * 0.19 * grow),
          halo: br.overburn > 0.2 ? `rgba(${wInfo.toast[0]},${wInfo.toast[1]},${wInfo.toast[2]},${(br.overburn * 0.22).toFixed(3)})` : null,
        };
      } else {
        const mode = k === KIND_SHADE ? 'raster' : 'vector';
        const { fluence } = calcFluence({ watt, power: pwrPct, speed: qF, interval, mode });
        const br = burnResponse(woodId, fluence);
        const baseMm = k === KIND_SHADE ? Math.max(0.105, interval * 1.02) : (0.14 + br.overburn * 0.14);
        hit = {
          style: `rgba(${br.r},${br.g},${br.b},${br.alpha.toFixed(3)})`,
          w: Math.max(0.55, vk * baseMm),
          halo: k !== KIND_SHADE && br.overburn > 0.18
            ? `rgba(${wInfo.toast[0]},${wInfo.toast[1]},${wInfo.toast[2]},${(br.overburn * 0.24).toFixed(3)})`
            : null,
        };
      }
      woodStyleCache.set(key, hit);
      return hit;
    };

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
      } else if (isWood) {
        const segLen = Math.hypot(x1[i] - x0[i], y1[i] - y0[i]);
        const ws = getWoodSeg(k, power[i], feed[i], segLen);
        if (ws.halo) {
          flush();
          ctx.save();
          ctx.strokeStyle = ws.halo;
          ctx.lineWidth = ws.w * 2.4;
          ctx.beginPath();
          ctx.moveTo(vx + x0[i] * vk, vy + (bedH - y0[i]) * vk);
          ctx.lineTo(vx + x1[i] * vk, vy + (bedH - y1[i]) * vk);
          ctx.stroke();
          ctx.restore();
          activeStyle = null;
        }
        if (activeStyle !== ws.style || activeRapid || activeWidth !== ws.w || segsInPath >= 4096) startStyle(ws.style, false, ws.w);
      } else {
        const isDot = Math.hypot(x1[i] - x0[i], y1[i] - y0[i]) < 0.06;
        const style = colorMode === 'power' ? PWR_COLORS[power[i] >> 3] : OP_COLOR[k];
        const w = isDot ? Math.max(1.6, vk * 0.24) : Math.max(1, Math.min(2.2, vk * 0.25));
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
  render(tp, target, w, h, D, V, bedH, colorMode, showRapids, woodOpts = null) {
    const wKey = colorMode === 'wood' && woodOpts ? `|${woodOpts.wood}|${woodOpts.watt}|${woodOpts.interval || 0.1}` : '';
    const key = `${V.k.toFixed(4)}|${V.x.toFixed(2)}|${V.y.toFixed(2)}|${bedH}|${colorMode}|${showRapids ? 1 : 0}${wKey}`;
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
      this._drawRange(this.drawn, clamped, V, bedH, D, colorMode, showRapids, woodOpts);
      this.drawn = clamped;
    }
    return this.off;
  }
}
