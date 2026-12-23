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
function distanceTo(mask, w, h, val) {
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

// Contornos en mm respecto a la esquina superior izquierda de la imagen (y hacia abajo).
export function contours(rgba, w, h, mmPerPx, { kind = 'outer', offset = 0, threshold = 0.15, minArea = 1 } = {}) {
  const src = subjectMask(rgba, w, h, kind, threshold);
  const pad = Math.ceil(Math.max(0, offset) / mmPerPx) + 3, W = w + 2 * pad, HH = h + 2 * pad;
  const m = new Uint8Array(W * HH);
  let any = false;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (src[y * w + x]) { m[(y + pad) * W + x + pad] = 1; any = true; }
  if (!any) return [];
  const out = distanceTo(m, W, HH, 1), inn = distanceTo(m, W, HH, 0);
  for (let i = 0; i < out.length; i++) out[i] = out[i] > 0 ? out[i] - 0.5 : 0.5 - inn[i];
  smooth(out, W, HH);
  let loops = isoLines(out, W, HH, offset / mmPerPx)
    .map(l => simplify(l.map(([x, y]) => [(x + 0.5 - pad) * mmPerPx, (y + 0.5 - pad) * mmPerPx]), 0.03))
    .filter(l => l.length > 3 && area(l) >= minArea);
  loops.sort((a, b) => area(a) - area(b)); // primero lo de dentro
  // Una separación grande puede cerrar bahías y dejar islas: en "solo exterior" sobran
  if (kind === 'outer') loops = loops.filter((l, i) => !loops.some((o, j) => j > i && contains(o, l[0])));
  return loops;
}

// ---------- G-code ----------
const num = v => { const s = v.toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

export class Job {
  constructor({ bedW, bedH, sMax = 1000, rapid = 7000, air = true }) {
    Object.assign(this, { bedW, bedH, sMax, rapid });
    this.lines = ['G21', 'G90', 'G17', 'G94', 'M5 S0'];
    if (air) this.lines.push('M8');
    this.seconds = 0; this.x = 0; this.y = 0;
    this.bounds = null;
    this.accel = 1000;
  }
  _burn(x, y) {
    const b = this.bounds ||= { x0: x, y0: y, x1: x, y1: y };
    b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
  }
  _time(x, y, f) { this.seconds += Math.hypot(x - this.x, y - this.y) / f * 60; this.x = x; this.y = y; }

  // levels: 0..255, fila 0 = arriba (Y mayor). x0,y0 = esquina inferior izquierda en mm.
  raster(levels, w, h, x0, y0, wMm, hMm, { speed, pMin = 0, pMax, overscan = 2.5, passes = 1, gray = false }) {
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
        const pre = clip(from - dir * overscan), post = clip(to + dir * overscan);
        L.push(`G0 X${num(pre)} Y${num(y)}`); this._time(pre, y, this.rapid);
        let head = first ? `G1 F${speed} ` : 'G1 '; first = false;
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
        this._time(post, y, speed); this.seconds += 2 * speed / 60 / this.accel;
        this._burn(xa, y); this._burn(xb, y);
        dir = -dir;
      }
    }
    L.push('M5 S0');
  }

  // loops en coordenadas de máquina, cerrados (último punto = primero)
  paths(loops, { speed, power, passes = 1 }) {
    if (!loops.length) return;
    const L = this.lines, s = Math.round(power / 100 * this.sMax);
    L.push('M4 S0');
    for (const l of loops) {
      L.push(`G0 X${num(l[0][0])} Y${num(l[0][1])}`); this._time(...l[0], this.rapid);
      for (let p = 0; p < passes; p++) for (let i = 1; i < l.length; i++) {
        L.push(`${i === 1 && !p ? `G1 F${speed} S${s} ` : ''}X${num(l[i][0])}Y${num(l[i][1])}`);
        this._time(...l[i], speed); this._burn(...l[i]);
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
