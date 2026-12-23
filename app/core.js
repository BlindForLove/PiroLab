// Núcleo sin interfaz: tratamiento de imagen, contornos y G-code.
// Coordenadas de máquina en mm, origen delante-izquierda, Y hacia el fondo.

// ---------- Imagen -> "oscuridad" 0..1 (1 = quemar a tope) ----------
export function toDark(rgba, { brightness = 0, contrast = 0, gamma = 1, invert = false } = {}) {
  const n = rgba.length / 4, out = new Float32Array(n);
  const c = Math.tan((Math.min(0.99, Math.max(-0.99, contrast / 100)) + 1) * Math.PI / 4);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = rgba[p + 3] / 255;
    if (a < 0.02) continue; // transparente: nunca se quema
    let l = (0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]) / 255;
    l = (l - 0.5) * c + 0.5 + brightness / 100;
    l = Math.pow(Math.min(1, Math.max(0, l)), 1 / gamma);
    const d = (invert ? l : 1 - l) * a;
    out[i] = d < 0.03 ? 0 : d; // los casi blancos se consideran blanco
  }
  return out;
}

// Devuelve niveles de potencia 0..255 por píxel.
export function shade(dark, w, h, mode, threshold = 0.5) {
  const out = new Uint8Array(w * h);
  if (mode === 'gray') {
    // 32 niveles: suficiente en madera y reduce mucho el tráfico por USB
    for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.round(dark[i] * 31) * 255 / 31);
  } else if (mode === 'line') {
    for (let i = 0; i < out.length; i++) out[i] = dark[i] >= threshold ? 255 : 0;
  } else { // tramado Floyd–Steinberg en serpentina
    const e = Float32Array.from(dark);
    for (let y = 0; y < h; y++) {
      const dir = y & 1 ? -1 : 1;
      for (let k = 0, x = dir > 0 ? 0 : w - 1; k < w; k++, x += dir) {
        const i = y * w + x;
        if (dark[i] === 0) continue; // no ensuciar el fondo limpio
        const on = e[i] >= 0.5, err = e[i] - (on ? 1 : 0);
        if (on) out[i] = 255;
        const nx = x + dir, okN = nx >= 0 && nx < w, okP = x - dir >= 0 && x - dir < w;
        if (okN) e[i + dir] += err * 7 / 16;
        if (y + 1 < h) {
          if (okP) e[i + w - dir] += err * 3 / 16;
          e[i + w] += err * 5 / 16;
          if (okN) e[i + w + dir] += err / 16;
        }
      }
    }
  }
  return out;
}

// Puntos individuales [xMm, yMm] (desde abajo-izquierda, Y hacia arriba) para pirograbado punto a punto real.
export function stipple(dark, w, h, wMm, hMm) {
  const dx = wMm / w, dy = hMm / h;
  const grid = shade(dark, w, h, 'dither');
  const pts = [];
  for (let r = h - 1, rowIdx = 0; r >= 0; r--, rowIdx++) {
    const dir = rowIdx & 1 ? -1 : 1;
    const row = r * w;
    for (let k = 0; k < w; k++) {
      const c = dir > 0 ? k : w - 1 - k;
      if (!grid[row + c]) continue;
      // Ligera variación orgánica (±18 %) para evitar rejilla artificial
      const h1 = Math.sin((c + 1) * 12.9898 + (r + 1) * 78.233) * 43758.5453;
      const h2 = Math.sin((c + 1) * 93.9898 + (r + 1) * 67.345) * 24634.6345;
      const jx = ((h1 - Math.floor(h1)) - 0.5) * 0.36;
      const jy = ((h2 - Math.floor(h2)) - 0.5) * 0.36;
      const x = Math.min(wMm, Math.max(0, (c + 0.5 + jx) * dx));
      const y = Math.min(hMm, Math.max(0, (h - r - 0.5 + jy) * dy));
      pts.push([x, y]);
    }
  }
  return pts;
}

// ---------- Contornos ----------
export function hasTransparency(rgba) {
  let n = 0;
  for (let p = 3; p < rgba.length; p += 4) if (rgba[p] < 128) n++;
  return n > rgba.length / 4 * 0.001;
}

// kind: 'outer' = solo la silueta exterior; 'holes' = silueta y huecos;
//       'all' = borde de todo el dibujo oscuro.
export function subjectMask(rgba, w, h, kind, threshold = 0.15) {
  const m = new Uint8Array(w * h);
  if (kind !== 'all' && hasTransparency(rgba)) {
    for (let i = 0; i < m.length; i++) m[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
  } else {
    const d = toDark(rgba);
    for (let i = 0; i < m.length; i++) m[i] = d[i] >= threshold ? 1 : 0;
  }
  if (kind !== 'outer') return m;
  // Rellenar desde el borde: lo que no se alcanza queda dentro de la silueta.
  const seen = new Uint8Array(w * h), st = new Int32Array(w * h);
  let sp = 0;
  const push = i => { if (!seen[i] && !m[i]) { seen[i] = 1; st[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const i = st[--sp], x = i % w;
    if (x) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  for (let i = 0; i < m.length; i++) m[i] = seen[i] ? 0 : 1;
  return m;
}

// Distancia euclídea exacta (Felzenszwalb) al píxel más cercano con mask === val
export function distanceTo(mask, w, h, val) {
  const INF = 1e12, g = new Float64Array(w * h), n = Math.max(w, h);
  for (let i = 0; i < g.length; i++) g[i] = mask[i] === val ? 0 : INF;
  const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (start, step, len) => {
    for (let q = 0; q < len; q++) f[q] = g[start + q * step];
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s;
      while ((s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k])) <= z[k]) k--;
      v[++k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      g[start + q * step] = (q - v[k]) ** 2 + f[v[k]];
    }
  };
  for (let x = 0; x < w; x++) pass(x, w, h);
  for (let y = 0; y < h; y++) pass(y * w, 1, w);
  for (let i = 0; i < g.length; i++) g[i] = Math.sqrt(g[i]);
  return g;
}

function smooth(d, w, h) {
  const t = new Float64Array(d.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    t[i] = (d[x ? i - 1 : i] + 2 * d[i] + d[x < w - 1 ? i + 1 : i]) / 4;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    d[i] = (t[y ? i - w : i] + 2 * t[i] + t[y < h - 1 ? i + w : i]) / 4;
  }
}

// Líneas de nivel cerradas de d en iso (marching squares)
function isoLines(d, w, h, iso) {
  const next = new Map(); // arista de entrada -> [arista de salida, ...]
  const H = (x, y) => (y * w + x) * 2, V = (x, y) => (y * w + x) * 2 + 1;
  const add = (a, b) => { const l = next.get(a); if (l) l.push(b); else next.set(a, [b]); };
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x;
    const a = d[i] < iso, b = d[i + 1] < iso, c = d[i + w + 1] < iso, e = d[i + w] < iso;
    const code = a | b << 1 | c << 2 | e << 3;
    if (code === 0 || code === 15) continue;
    const T = H(x, y), B = H(x, y + 1), L = V(x, y), R = V(x + 1, y);
    // Sentido constante: el interior queda siempre al mismo lado
    switch (code) {
      case 1: add(L, T); break; case 2: add(T, R); break; case 3: add(L, R); break;
      case 4: add(R, B); break; case 6: add(T, B); break; case 7: add(L, B); break;
      case 8: add(B, L); break; case 9: add(B, T); break; case 11: add(B, R); break;
      case 12: add(R, L); break; case 13: add(R, T); break; case 14: add(T, L); break;
      case 5: add(L, T); add(R, B); break;
      case 10: add(T, R); add(B, L); break;
    }
  }
  const pt = k => {
    const i = k >> 1, x = i % w, y = (i / w) | 0, j = k & 1 ? i + w : i + 1;
    const t = (iso - d[i]) / (d[j] - d[i]);
    return k & 1 ? [x, y + t] : [x + t, y];
  };
  const loops = [];
  for (const start of next.keys()) {
    if (!next.get(start).length) continue;
    const loop = [];
    let k = start;
    do { loop.push(pt(k)); const l = next.get(k); k = l && l.pop(); } while (k !== undefined && k !== start);
    if (k === start && loop.length > 3) loops.push(loop);
  }
  return loops;
}

function simplify(p, tol) { // Douglas–Peucker sobre un lazo cerrado
  const n = p.length, keep = new Uint8Array(n + 1), q = [...p, p[0]];
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const e = Math.hypot(p[i][0] - p[0][0], p[i][1] - p[0][1]); if (e > fd) { fd = e; far = i; } }
  keep[0] = keep[far] = keep[n] = 1;
  const st = [[0, far], [far, n]];
  while (st.length) {
    const [a, b] = st.pop(), [ax, ay] = q[a], dx = q[b][0] - ax, dy = q[b][1] - ay, L = Math.hypot(dx, dy) || 1e-9;
    let m = -1, md = tol;
    for (let i = a + 1; i < b; i++) {
      const e = Math.abs((q[i][0] - ax) * dy - (q[i][1] - ay) * dx) / L;
      if (e > md) { md = e; m = i; }
    }
    if (m > 0) { keep[m] = 1; st.push([a, m], [m, b]); }
  }
  return q.filter((_, i) => keep[i]);
}

export function area(p) {
  let s = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return Math.abs(s / 2);
}

function contains(poly, [x, y]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// Número de trozos sueltos que salen al cortar esos contornos
export const pieces = loops => loops.filter((l, i) => !loops.some((o, j) => j !== i && contains(o, l[0]))).length;

// Contornos en mm respecto a la esquina superior izquierda de la imagen (y hacia abajo).
// kind: los de subjectMask, o 'circle' / 'rect' para una placa que rodea el dibujo.
// ring: argolla de llavero { d: agujero, w: borde, ang: grados, 90 = arriba }.
export function contours(rgba, w, h, mm, { kind = 'outer', offset = 0, threshold = 0.15, minArea = 1, ring = null } = {}) {
  const plate = kind === 'circle' || kind === 'rect', outer = plate || kind === 'outer';
  const src = subjectMask(rgba, w, h, outer ? 'outer' : kind, threshold);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (src[y * w + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return [];
  const hw = (x1 - x0 + 1) / 2, hh = (y1 - y0 + 1) / 2, mx = x0 + hw - 0.5, my = y0 + hh - 0.5;
  let rad = 0;
  if (kind === 'circle') for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (src[y * w + x]) rad = Math.max(rad, Math.hypot(x - mx, y - my) + 0.5);
  const r = ring ? ring.d / 2 / mm : 0, R = ring ? r + ring.w / mm : 0;
  const pad = Math.ceil(Math.max(0, offset) / mm + 2 * R + 2 / mm + Math.max(0, rad - Math.min(hw, hh))) + 3;
  const W = w + 2 * pad, H = h + 2 * pad, cx = mx + pad, cy = my + pad;

  // Campo de distancias con signo, en píxeles: negativo dentro de la pieza
  let F;
  if (kind === 'circle') {
    F = new Float64Array(W * H);
    for (let i = 0; i < F.length; i++) F[i] = Math.hypot(i % W - cx, ((i / W) | 0) - cy) - rad;
  } else if (kind === 'rect') {
    F = new Float64Array(W * H);
    const c = Math.min(2 / mm, hw / 2, hh / 2); // esquinas redondeadas
    for (let i = 0; i < F.length; i++) {
      const a = Math.abs(i % W - cx) - hw + c, b = Math.abs(((i / W) | 0) - cy) - hh + c;
      F[i] = Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - c;
    }
  } else {
    const m = new Uint8Array(W * H);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) m[(y + pad) * W + x + pad] = src[y * w + x];
    const inn = distanceTo(m, W, H, 0);
    F = distanceTo(m, W, H, 1);
    for (let i = 0; i < F.length; i++) F[i] = F[i] > 0 ? F[i] - 0.5 : 0.5 - inn[i];
    smooth(F, W, H);
  }

  let hole = null;
  if (ring) {
    // Centro del agujero: viniendo desde fuera, donde queda a 1 mm del dibujo
    const a = ring.ang * Math.PI / 180, ux = Math.cos(a), uy = -Math.sin(a), near = r + 1 / mm;
    for (let s = Math.hypot(W, H); s > 0 && !hole; s -= 0.5) {
      const x = Math.round(cx + ux * s), y = Math.round(cy + uy * s);
      if (x >= 0 && y >= 0 && x < W && y < H && F[y * W + x] <= near) hole = [x, y];
    }
    if (!hole || F[hole[1] * W + hole[0]] < near - 2) { // el rayo sale por una abertura: usar el punto más saliente
      let best = -Infinity;
      for (let i = 0; i < F.length; i++) if (Math.abs(F[i] - near) <= 1) {
        const x = i % W, y = (i / W) | 0, v = (x - cx) * ux + (y - cy) * uy;
        if (v > best) { best = v; hole = [x, y]; }
      }
    }
  }
  const off = offset / mm, k = 2.5 / mm; // k: radio del empalme entre argolla y pieza
  for (let i = 0; i < F.length; i++) {
    let v = F[i] - off;
    if (hole) {
      const q = Math.hypot(i % W - hole[0], ((i / W) | 0) - hole[1]), b = q - R;
      const t = Math.min(1, Math.max(0, 0.5 + 0.5 * (b - v) / k));
      v = Math.max(b * (1 - t) + v * t - k * t * (1 - t), r - q);
    }
    F[i] = v;
  }
  const out = p => [(p[0] + 0.5 - pad) * mm, (p[1] + 0.5 - pad) * mm];
  let loops = isoLines(F, W, H, 0).map(l => simplify(l.map(out), 0.03)).filter(l => l.length > 3 && area(l) >= minArea);
  loops.sort((a, b) => area(a) - area(b)); // primero lo de dentro
  // Una separación grande puede cerrar bahías y dejar islas: en "solo exterior" sobran (menos el agujero)
  const c = hole && out(hole), max = Math.PI * (R * mm) ** 2;
  if (outer) loops = loops.filter((l, i) => (c && area(l) < max && contains(l, c)) || !loops.some((o, j) => j > i && contains(o, l[0])));
  return loops;
}

// ---------- G-code ----------
const num = v => { const s = v.toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

export class Job {
  constructor({ bedW, bedH, sMax = 1000, rapid = 7000, air = true, maxX = Infinity, maxY = Infinity, accel = 800 }) {
    Object.assign(this, { bedW, bedH, sMax, rapid, maxX, maxY, accel: accel > 0 ? accel : 800 });
    this.lines = ['G21', 'G90', 'G17', 'G94', 'M5 S0'];
    if (air) this.lines.push('M8');
    this.seconds = 0; this.x = 0; this.y = 0;
    this.bounds = null;
  }
  _burn(x, y) {
    const b = this.bounds ||= { x0: x, y0: y, x1: x, y1: y };
    b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
  }
  _time(x, y, f) { this.seconds += Math.hypot(x - this.x, y - this.y) / f * 60; this.x = x; this.y = y; }

  // levels: 0..255, fila 0 = arriba (Y mayor). x0,y0 = esquina inferior izquierda en mm.
  raster(levels, w, h, x0, y0, wMm, hMm, { speed, pMin = 0, pMax, overscan, passes = 1, gray = false }) {
    // Si F supera el límite $110 de la máquina, GRBL en M4 recorta la potencia proporcionalmente
    const effSpeed = Math.max(10, Math.min(speed, this.maxX || Infinity));
    // Carrerilla suficiente (v²/2a) para alcanzar el 100 % de F y de potencia antes de entrar al dibujo
    const autoOver = Math.min(12, Math.max(2.5, ((effSpeed / 60) ** 2) / (2 * this.accel) * 1.15));
    const over = overscan ?? autoOver;
    const dx = wMm / w, dy = hMm / h, L = this.lines, S = new Int32Array(256);
    for (let i = 1; i < 256; i++) S[i] = Math.round((gray ? pMin + (pMax - pMin) * i / 255 : pMax) / 100 * this.sMax);
    L.push('M4 S0');
    for (let pass = 0; pass < passes; pass++) {
      let dir = 1, first = true;
      for (let r = h - 1; r >= 0; r--) {
        const row = r * w;
        let a = 0, b = w - 1;
        while (a < w && !levels[row + a]) a++;
        if (a === w) continue;
        while (!levels[row + b]) b--;
        const y = y0 + (h - r - 0.5) * dy, xa = x0 + a * dx, xb = x0 + (b + 1) * dx;
        const from = dir > 0 ? xa : xb, to = dir > 0 ? xb : xa;
        const clip = v => Math.min(Math.max(v, Math.min(0, xa)), Math.max(this.bedW, xb));
        const pre = clip(from - dir * over), post = clip(to + dir * over);
        L.push(`G0 X${num(pre)} Y${num(y)}`); this._time(pre, y, this.rapid);
        let head = first ? `G1 F${effSpeed} ` : 'G1 '; first = false;
        const emit = (x, s) => { L.push(`${head}X${num(x)}S${s}`); head = ''; };
        if (Math.abs(pre - from) > 1e-6) emit(from, 0);
        const n = b - a + 1;
        for (let k = 0; k < n;) {
          const at = q => S[levels[row + (dir > 0 ? a + q : b - q)]];
          const s = at(k); let e = k + 1;
          while (e < n && at(e) === s) e++;
          emit(from + dir * e * dx, s);
          k = e;
        }
        if (Math.abs(post - to) > 1e-6) emit(post, 0);
        this._time(post, y, effSpeed); this.seconds += 2 * effSpeed / 60 / this.accel;
        this._burn(xa, y); this._burn(xb, y);
        dir = -dir;
      }
    }
    L.push('M5 S0');
  }

  // Pirograbado punto a punto real: cada punto es un pulso individual en M3 (potencia constante), nunca líneas seguidas.
  dots(pts, x0, y0, { pMax, dotMs = 12, passes = 1 }) {
    if (!pts.length) return;
    const L = this.lines, s = Math.round(pMax / 100 * this.sMax);
    const d = 0.03; // microtramo < mitad del haz (0,08 mm) para que GRBL con $32=1 dispare un punto circular limpio
    const f = Math.max(15, Math.min(2000, Math.round(d * 60000 / Math.max(1, dotMs))));
    L.push('M3 S0');
    for (let p = 0; p < passes; p++) {
      let first = true;
      const list = p & 1 ? [...pts].reverse() : pts;
      for (const [px, py] of list) {
        const x = x0 + px, y = y0 + py;
        const x2 = x + d <= this.bedW ? x + d : x - d;
        L.push(`G0 X${num(x)} Y${num(y)} S0`);
        this._time(x, y, this.rapid);
        L.push(`${first ? `G1 F${f} ` : 'G1 '}X${num(x2)} S${s}`);
        first = false;
        this.seconds += Math.max(dotMs / 1000, d / f * 60) + 0.008;
        this.x = x2; this.y = y;
        this._burn(x, y);
      }
    }
    L.push('M5 S0');
  }

  // Líneas en coordenadas de máquina. En las abiertas, las pasadas van y vuelven.
  // constant=true (Corte) usa M3 para no perder potencia en esquinas, dientes ni curvas cerradas.
  paths(loops, { speed, power, passes = 1, constant = false }) {
    if (!loops.length) return;
    const maxV = Math.min(this.maxX || Infinity, this.maxY || Infinity);
    const effSpeed = Math.max(10, Math.min(speed, maxV));
    const L = this.lines, s = Math.round(power / 100 * this.sMax);
    L.push(constant ? 'M3 S0' : 'M4 S0');
    for (const l of loops) {
      L.push(constant ? `G0 X${num(l[0][0])} Y${num(l[0][1])} S0` : `G0 X${num(l[0][0])} Y${num(l[0][1])}`);
      this._time(...l[0], this.rapid);
      const open = l[0][0] !== l.at(-1)[0] || l[0][1] !== l.at(-1)[1], n = l.length;
      for (let p = 0; p < passes; p++) for (let i = 1; i < n; i++) {
        const q = l[open && p % 2 ? n - 1 - i : i];
        L.push(`${i === 1 && !p ? `G1 F${effSpeed} S${s} ` : ''}X${num(q[0])}Y${num(q[1])}`);
        this._time(...q, effSpeed); this._burn(...q);
      }
      this._burn(...l[0]);
    }
    L.push('M5 S0');
  }

  finish() {
    this.lines.push('M5 S0', 'M9', 'G0 X0 Y0', 'M2');
    return this;
  }
  // Tolerancia de una centésima para no rechazar piezas ajustadas al borde
  outside() {
    const b = this.bounds;
    return !!b && (b.x0 < -0.01 || b.y0 < -0.01 || b.x1 > this.bedW + 0.01 || b.y1 > this.bedH + 0.01);
  }
}
