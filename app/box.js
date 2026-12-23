// Cajas con uniones de dientes. Medidas en mm.
//
// Reparto del material en las aristas, para que cada trozo sea de una sola cara:
// - Cada arista se divide, entre esquinas, en un número impar de tramos.
// - Tramos pares: delantera/trasera; en las aristas lateral-base, los laterales. Impares: la otra cara.
// - Las ocho esquinas son siempre de la delantera y la trasera.

const teeth = (len, t, finger) => { const n = Math.floor((len - 2 * t) / finger); return Math.max(3, n % 2 ? n : n - 1); };

// Contorno (antihorario) de una cara a×b. edges y corners en orden abajo, derecha, arriba, izquierda;
// corners[i] es la esquina donde empieza edges[i]. edge: 'even' | 'odd' | 'full'.
export function outline(a, b, t, finger, edges, corners) {
  const len = [a, b, a, b], pts = [];
  // (s = avance por la arista, q = profundidad hacia dentro) -> punto de la cara
  const at = [(s, q) => [s, q], (s, q) => [a - q, s], (s, q) => [a - s, b - q], (s, q) => [q, b - s]];
  for (let e = 0; e < 4; e++) {
    const L = len[e], P = at[e], n = teeth(L, t, finger), step = (L - 2 * t) / n;
    pts.push(corners[e] ? P(0, 0) : P(t, t));
    for (let i = 0; i < n; i++) {
      const mine = edges[e] === 'full' || (i % 2 === 0) === (edges[e] === 'even'), q = mine ? 0 : t;
      pts.push(P(t + i * step, q), P(t + (i + 1) * step, q));
    }
  }
  // Quitar repetidos y puntos intermedios de una recta
  const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  const p = pts.filter((v, i) => !same(v, pts[(i + 1) % pts.length]));
  return p.filter((v, i) => {
    const u = p.at(i - 1), w = p[(i + 1) % p.length];
    return Math.abs((v[0] - u[0]) * (w[1] - v[1]) - (v[1] - u[1]) * (w[0] - v[0])) > 1e-9;
  });
}

// Agranda un contorno de lados rectos lo que se come el láser (la mitad por cada lado)
export function grow(p, k) {
  return p.map((v, i) => {
    const u = p.at(i - 1), w = p[(i + 1) % p.length];
    const n = (q, r) => { const dx = r[0] - q[0], dy = r[1] - q[1], l = Math.hypot(dx, dy); return [dy / l, -dx / l]; };
    const a = n(u, v), b = n(v, w);
    return [v[0] + (a[0] + b[0]) * k, v[1] + (a[1] + b[1]) * k];
  });
}

const rect = (a, b) => [[0, 0], [a, 0], [a, b], [0, b]];

// lid: 'closed' (seis caras), 'open' (sin tapa), 'lift' (tapa suelta con encaje).
// Cada pieza trae su contorno exacto y su sitio en 3D: origen y ejes u, v; el exterior queda en u×v.
export function makeBox({ w, d, h, t, finger, lid = 'closed', inside = false }) {
  if (![w, d, h, t, finger].every(v => Number.isFinite(v) && v > 0)) throw new Error('Rellena todas las medidas');
  if (inside) { w += 2 * t; d += 2 * t; h += lid === 'open' ? t : 2 * t; }
  if (finger < t) throw new Error('Los dientes deben ser al menos tan anchos como el grosor');
  const H = lid === 'lift' ? h - t : h; // alto del cuerpo
  if (Math.min(w, d, H) < 5 * t) throw new Error(`Cada lado debe medir al menos ${Math.ceil(6 * t)} mm con este grosor`);
  const top = lid === 'closed', yes = [1, 1, 1, 1], no = [0, 0, 0, 0];
  const front = outline(w, H, t, finger, ['even', 'even', top ? 'even' : 'full', 'even'], yes);
  const side = outline(d, H, t, finger, ['even', 'odd', top ? 'even' : 'full', 'odd'], no);
  const base = outline(w, d, t, finger, ['odd', 'odd', 'odd', 'odd'], no);
  const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1], neg = v => v.map(c => -c);
  const out = [
    { name: 'Delantera', w, h: H, loop: front, o: [0, t, 0], u: X, v: Z },
    { name: 'Trasera', w, h: H, loop: front, o: [w, d - t, 0], u: neg(X), v: Z },
    { name: 'Izquierda', w: d, h: H, loop: side, o: [t, d, 0], u: neg(Y), v: Z },
    { name: 'Derecha', w: d, h: H, loop: side, o: [w - t, 0, 0], u: Y, v: Z },
    { name: 'Base', w, h: d, loop: base, o: [0, d, t], u: X, v: neg(Y) },
  ];
  if (top) out.push({ name: 'Tapa', w, h: d, loop: base, o: [0, 0, H - t], u: X, v: Y });
  if (lid === 'lift') {
    const a = w - 2 * t - 0.6, b = d - 2 * t - 0.6; // holgura para que entre y salga
    out.push({ name: 'Tapa', w, h: d, loop: rect(w, d), o: [0, 0, H], u: X, v: Y });
    out.push({ name: 'Encaje de la tapa', w: a, h: b, loop: rect(a, b), o: [t + 0.3, t + 0.3, H - t], u: X, v: Y });
  }
  return out.map(p => ({ ...p, t }));
}

// Dos trozos pequeños para comprobar el encaje antes de cortar la caja entera
export function makeTest({ t, finger }) {
  if (!(t > 0) || !(finger >= t)) throw new Error('Los dientes deben ser al menos tan anchos como el grosor');
  const a = Math.max(40, 5 * finger + 2 * t), b = 20 + t;
  return [
    { name: 'Prueba A', w: a, h: b, t, loop: outline(a, b, t, finger, ['even', 'full', 'full', 'full'], [1, 1, 1, 1]), o: [0, t, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { name: 'Prueba B', w: a, h: b, t, loop: outline(a, b, t, finger, ['odd', 'full', 'full', 'full'], [0, 0, 1, 1]), o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
  ];
}

// Reparte piezas en hojas de W×H. Devuelve [{ sheet, x, y, rot }] en el orden de entrada.
export function pack(items, W, H, gap = 3) {
  const edge = 2, sheets = [], res = [];
  const fits = (w, h) => w <= W - 2 * edge + 1e-6 && h <= H - 2 * edge + 1e-6;
  const order = items.map((p, i) => ({ ...p, i })).sort((a, b) => b.w * b.h - a.w * a.h);
  for (const p of order) {
    if (!fits(p.w, p.h) && !fits(p.h, p.w)) throw new Error(`${p.name} mide ${Math.round(p.w)} × ${Math.round(p.h)} mm y no cabe en la madera de ${W} × ${H} mm`);
    let best = null;
    for (let s = 0; !best; s++) {
      sheets[s] ||= [{ x: edge, y: edge, w: W - 2 * edge + gap, h: H - 2 * edge + gap }]; // huecos libres máximos
      for (const f of sheets[s]) for (const rot of [0, 90]) {
        const w = (rot ? p.h : p.w) + gap, h = (rot ? p.w : p.h) + gap;
        if (w > f.w + 1e-6 || h > f.h + 1e-6) continue;
        const score = Math.min(f.w - w, f.h - h);
        if (!best || score < best.score) best = { score, sheet: s, x: f.x, y: f.y, w, h, rot };
      }
    }
    const b = best, next = [];
    for (const f of sheets[b.sheet]) {
      if (b.x >= f.x + f.w || b.x + b.w <= f.x || b.y >= f.y + f.h || b.y + b.h <= f.y) { next.push(f); continue; }
      if (b.x > f.x) next.push({ ...f, w: b.x - f.x });
      if (b.x + b.w < f.x + f.w) next.push({ ...f, x: b.x + b.w, w: f.x + f.w - b.x - b.w });
      if (b.y > f.y) next.push({ ...f, h: b.y - f.y });
      if (b.y + b.h < f.y + f.h) next.push({ ...f, y: b.y + b.h, h: f.y + f.h - b.y - b.h });
    }
    const inside = (a, c) => a.x >= c.x && a.y >= c.y && a.x + a.w <= c.x + c.w && a.y + a.h <= c.y + c.h;
    sheets[b.sheet] = next.filter((f, i) => !next.some((g, j) => j !== i && inside(f, g) && (!inside(g, f) || j < i)));
    res[p.i] = { sheet: b.sheet, x: b.x, y: b.y, rot: b.rot };
  }
  return res;
}
