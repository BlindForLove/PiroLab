// Líneas interiores del dibujo (ojos, alas, pliegues...) para repasarlas y dar profundidad.
import { toDark, subjectMask, distanceTo } from './core.js';

function blur(a, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3)), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / 2 / sigma ** 2)), sum = k.reduce((x, y) => x + y);
  const pass = (src, step, len, lines, next) => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) for (let i = 0; i < len; i++) {
      let v = 0;
      for (let q = -r; q <= r; q++) v += k[q + r] * src[l * next + Math.min(len - 1, Math.max(0, i + q)) * step];
      out[l * next + i * step] = v / sum;
    }
    return out;
  };
  return pass(pass(a, 1, w, h, w), w, h, w, 1);
}

// Mínimo o máximo en una ventana cuadrada de radio r (cola monótona: no depende de r)
function extreme(a, w, h, r, sign) {
  const pass = (src, step, len, lines, next) => {
    const out = new Float32Array(src.length), q = new Int32Array(len);
    for (let l = 0; l < lines; l++) {
      const at = i => src[l * next + i * step];
      let a0 = 0, b0 = 0;
      for (let i = 0; i < len + r; i++) {
        if (i < len) { while (b0 > a0 && (at(q[b0 - 1]) - at(i)) * sign <= 0) b0--; q[b0++] = i; }
        if (i >= r) { while (q[a0] < i - 2 * r) a0++; out[l * next + (i - r) * step] = at(q[a0]); }
      }
    }
    return out;
  };
  return pass(pass(a, 1, w, h, w), w, h, w, 1);
}

// Deja los trazos en un píxel de ancho (Zhang–Suen)
function thin(m, w, h) {
  let live = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (m[y * w + x]) live.push(y * w + x);
  for (let changed = true; changed;) {
    changed = false;
    for (const odd of [false, true]) {
      const kill = [];
      for (const i of live) {
        const n = [m[i - w], m[i - w + 1], m[i + 1], m[i + w + 1], m[i + w], m[i + w - 1], m[i - 1], m[i - w - 1]];
        let c = 0, t = 0;
        for (let q = 0; q < 8; q++) { c += n[q]; if (!n[q] && n[(q + 1) % 8]) t++; }
        if (c < 2 || c > 6 || t !== 1) continue;
        if (odd ? (n[0] && n[2] && n[6]) || (n[0] && n[4] && n[6]) : (n[0] && n[2] && n[4]) || (n[2] && n[4] && n[6])) continue;
        kill.push(i);
      }
      if (kill.length) { changed = true; for (const i of kill) m[i] = 0; live = live.filter(i => m[i]); }
    }
  }
}

// Bordes entre tonos (Canny). min: salto de tono, 0..1, a partir del cual cuenta como borde
function edges(d, w, h, sigma, min) {
  const g = blur(d, w, h, sigma), mag = new Float32Array(w * h), out = new Uint8Array(w * h), st = [];
  const gx = i => (g[i + 1] - g[i - 1]) / 2, gy = i => (g[i + w] - g[i - w]) / 2, unit = sigma * Math.sqrt(2 * Math.PI);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; mag[i] = Math.hypot(gx(i), gy(i)) * unit; }
  const weak = new Uint8Array(w * h);
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, v = mag[i];
    if (v < min * 0.4) continue;
    const s = Math.round(Math.atan2(gy(i), gx(i)) / (Math.PI / 4)) & 3, o = [1, w + 1, w, w - 1][s];
    if (v < mag[i - o] || v <= mag[i + o]) continue;
    weak[i] = 1;
    if (v >= min) { out[i] = 1; st.push(i); }
  }
  while (st.length) { const i = st.pop(); for (const o of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) if (weak[i + o] && !out[i + o]) { out[i + o] = 1; st.push(i + o); } }
  return out;
}

// Convierte los píxeles en líneas y descarta las sueltas más cortas que min (en píxeles)
function trace(m, w, h, min) {
  const around = i => {
    const r = [];
    for (const o of [-w, 1, w, -1]) if (m[i + o]) r.push(i + o);
    // Diagonales solo si no se llega ya en recto: evita cruces falsos en las esquinas
    for (const [o, a, b] of [[-w - 1, -w, -1], [-w + 1, -w, 1], [w + 1, w, 1], [w - 1, w, -1]]) if (m[i + o] && !m[i + a] && !m[i + b]) r.push(i + o);
    return r;
  };
  const px = [], nb = new Map(), used = new Set(), res = [];
  for (let i = 0; i < m.length; i++) if (m[i]) { px.push(i); nb.set(i, around(i)); }
  const key = (a, b) => (a < b ? a * m.length + b : b * m.length + a);
  const len = p => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i] % w - p[i - 1] % w, ((p[i] / w) | 0) - ((p[i - 1] / w) | 0)); return s; };
  const walk = (a, b) => {
    const p = [a];
    for (;;) {
      used.add(key(a, b)); p.push(b);
      const n = nb.get(b);
      if (n.length !== 2 || b === p[0]) return p;
      const c = n[0] === a ? n[1] : n[0];
      if (used.has(key(b, c))) return p;
      a = b; b = c;
    }
  };
  const all = [];
  for (const i of px) if (nb.get(i).length !== 2) for (const n of nb.get(i)) if (!used.has(key(i, n))) all.push(walk(i, n));
  for (const i of px) for (const n of nb.get(i)) if (!used.has(key(i, n))) all.push(walk(i, n)); // lazos cerrados
  // Largo total de cada grupo de líneas conectadas
  const up = new Map(), root = i => { let r = i; while (up.has(r) && up.get(r) !== r) r = up.get(r); return r; };
  for (const p of all) { const a = root(p[0]), b = root(p.at(-1)); if (a !== b) up.set(a, b); }
  const total = new Map(), size = all.map(len);
  all.forEach((p, i) => { const r = root(p[0]); total.set(r, (total.get(r) || 0) + size[i]); });
  all.forEach((p, i) => {
    const loose = p[0] !== p.at(-1) && (nb.get(p[0]).length === 1 || nb.get(p.at(-1)).length === 1); // rabillo
    if (total.get(root(p[0])) >= min && (!loose || size[i] >= min) && size[i] >= 3) res.push(p.map(q => [q % w, (q / w) | 0]));
  });
  return res;
}

function relax(p, times) {
  const closed = p[0][0] === p.at(-1)[0] && p[0][1] === p.at(-1)[1];
  for (let t = 0; t < times; t++) {
    const n = p.length;
    const q = p.map((v, i) => {
      if (!closed && (i === 0 || i === n - 1)) return v;
      const a = p[i === 0 ? n - 2 : i - 1], b = p[i === n - 1 ? 1 : i + 1];
      return [(a[0] + 2 * v[0] + b[0]) / 4, (a[1] + 2 * v[1] + b[1]) / 4];
    });
    p = q;
  }
  return p;
}
function simplify(p, tol) {
  const keep = new Uint8Array(p.length), st = [[0, p.length - 1]];
  keep[0] = keep[p.length - 1] = 1;
  while (st.length) {
    const [a, b] = st.pop(), dx = p[b][0] - p[a][0], dy = p[b][1] - p[a][1], L = Math.hypot(dx, dy);
    let k = -1, m = tol;
    for (let i = a + 1; i < b; i++) {
      const x = p[i][0] - p[a][0], y = p[i][1] - p[a][1], e = L > 1e-6 ? Math.abs(x * dy - y * dx) / L : Math.hypot(x, y);
      if (e > m) { m = e; k = i; }
    }
    if (k > 0) { keep[k] = 1; st.push([a, k], [k, b]); }
  }
  return p.filter((_, i) => keep[i]);
}

// Ordena las líneas para moverse poco entre una y otra
function order(l) {
  const rest = [...l], out = [];
  let x = 0, y = 0;
  while (rest.length) {
    let best = 0, bd = Infinity, rev = false;
    rest.forEach((p, i) => {
      const a = Math.hypot(p[0][0] - x, p[0][1] - y), b = Math.hypot(p.at(-1)[0] - x, p.at(-1)[1] - y);
      if (a < bd) { bd = a; best = i; rev = false; }
      if (b < bd) { bd = b; best = i; rev = true; }
    });
    const p = rest.splice(best, 1)[0];
    if (rev) p.reverse();
    out.push(p); [x, y] = p.at(-1);
  }
  return out;
}

// Líneas abiertas o cerradas, en mm desde la esquina superior izquierda (y hacia abajo).
// mode 'stroke': una línea por el centro de cada trazo oscuro, de hasta `width` mm de grueso.
// mode 'edge': los bordes entre zonas de distinto tono.
// amount: 0 (solo lo muy marcado) .. 100 (todo). minLen: largo mínimo en mm.
// margin: mm que se dejan libres junto al borde de la silueta.
export function details(rgba, w, h, mm, { mode = 'stroke', amount = 60, width = 2.5, minLen = 3, margin = 1.5 } = {}) {
  const dark = toDark(rgba), q = Math.min(1, Math.max(0, amount / 100));
  let m;
  if (mode === 'edge') {
    m = edges(dark, w, h, Math.max(1, 0.2 / mm), 0.6 * (0.04 / 0.6) ** q);
  } else {
    // Lo oscuro que desaparece al quitar todo lo más fino que `width`
    const s = blur(dark, w, h, Math.max(0.6, 0.08 / mm)), r = Math.max(1, Math.round(width / 2 / mm));
    const open = extreme(extreme(s, w, h, r, -1), w, h, r, 1), min = 0.7 * (0.06 / 0.7) ** q;
    m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = s[i] - open[i] > min ? 1 : 0;
  }
  const depth = distanceTo(subjectMask(rgba, w, h, 'outer'), w, h, 0), far = Math.max(0, margin) / mm;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (Math.min(depth[i], x + 1, y + 1, w - x, h - y) <= Math.max(1, far)) m[i] = 0;
  thin(m, w, h);
  return order(trace(m, w, h, minLen / mm).map(p => simplify(relax(p, 3), 0.04 / mm).map(([x, y]) => [(x + 0.5) * mm, (y + 0.5) * mm])));
}
