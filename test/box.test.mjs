import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBox, makeTest, grow, pack } from '../app/box.js';
import { contours, area, pieces } from '../app/core.js';

const inPoly = (p, x, y) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > y !== p[j][1] > y && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const has = (p, q) => { const r = q.map((c, i) => c - p.o[i]), z = dot(r, cross(p.u, p.v)); return z > 0 && z < p.t && inPoly(p.loop, dot(r, p.u), dot(r, p.v)); };

// Monta la caja y comprueba punto a punto que en las paredes hay justo una pieza y dentro ninguna
for (const [w, d, h, t, finger] of [[100, 80, 60, 3, 10], [61.3, 43.7, 38.9, 4.3, 5], [150, 25, 140, 5, 17]]) for (const lid of ['closed', 'open', 'lift'])
  test(`caja ${w}×${d}×${h}, grosor ${t}, ${lid}: todo encaja sin huecos ni choques`, () => {
    const P = makeBox({ w, d, h, t, finger, lid }).filter(p => p.name !== 'Encaje de la tapa');
    let bad = 0, walls = 0;
    const vals = L => { const v = []; for (let x = t / 4 + 0.01; x < L; x += t / 2 - 0.003) v.push(x); v.push(L - t / 4, L - t * 0.8); return v; };
    for (const x of vals(w)) for (const y of vals(d)) for (const z of vals(h)) {
      const wall = x < t || y < t || z < t || x > w - t || y > d - t || (lid !== 'open' && z > h - t);
      const n = P.filter(p => has(p, [x, y, z])).length; walls += wall;
      if (n !== (wall ? 1 : 0)) bad++;
    }
    assert.ok(walls > 1000); assert.equal(bad, 0);
  });
test('todas las caras son una sola pieza de lados rectos', () => {
  for (const p of makeBox({ w: 100, d: 80, h: 60, t: 3, finger: 10 })) p.loop.forEach((a, i) => { const b = p.loop[(i + 1) % p.loop.length]; assert.ok((Math.abs(a[0] - b[0]) < 1e-6) !== (Math.abs(a[1] - b[1]) < 1e-6)); });
});
test('la compensación agranda por fuera y estrecha los huecos', () => {
  const p = makeBox({ w: 100, d: 80, h: 60, t: 3, finger: 10 })[4].loop, g = grow(p, 0.1);
  const per = p.reduce((s, a, i) => s + Math.hypot(a[0] - p[(i + 1) % p.length][0], a[1] - p[(i + 1) % p.length][1]), 0);
  assert.ok(Math.abs(area(g) - area(p) - per * 0.1) < 0.1);
  assert.ok(Math.abs(Math.max(...g.map(q => q[0])) - 100.1) < 1e-6);
});
test('medidas interiores y errores claros', () => {
  const P = makeBox({ w: 100, d: 80, h: 60, t: 3, finger: 10, inside: true });
  assert.deepEqual([P[0].w, P[0].h, P[4].h], [106, 66, 86]);
  assert.throws(() => makeBox({ w: 10, d: 80, h: 60, t: 3, finger: 10 }), /al menos/);
  assert.throws(() => makeBox({ w: NaN, d: 80, h: 60, t: 3, finger: 10 }), /Rellena/);
});
test('la prueba de encaje encaja', () => {
  const [a, b] = makeTest({ t: 3, finger: 9 });
  for (let x = 0.1; x < a.w; x += 0.37) for (const y of [0.5, 2.5]) for (const z of [0.5, 2.5]) assert.equal(has(a, [x, y, z]) + has(b, [x, y, z]), 1);
});
test('reparto en hojas: dentro de la madera y sin solaparse', () => {
  for (const [w, d, h] of [[100, 80, 60], [60, 50, 40], [190, 140, 60]]) {
    const P = makeBox({ w, d, h, t: 3, finger: 10 }), R = pack(P, 200, 150).map((r, i) => ({ ...r, w: r.rot ? P[i].h : P[i].w, h: r.rot ? P[i].w : P[i].h }));
    R.forEach((a, i) => { assert.ok(a.x >= 2 && a.y >= 2 && a.x + a.w <= 198.001 && a.y + a.h <= 148.001);
      R.forEach((b, j) => { if (j > i && a.sheet === b.sheet) assert.ok(a.x + a.w + 2.99 <= b.x || b.x + b.w + 2.99 <= a.x || a.y + a.h + 2.99 <= b.y || b.y + b.h + 2.99 <= a.y, 'solape'); }); });
  }
  assert.equal(Math.max(...pack(makeBox({ w: 60, d: 50, h: 40, t: 3, finger: 9 }), 200, 150).map(r => r.sheet)), 0);
  assert.throws(() => pack(makeBox({ w: 210, d: 80, h: 60, t: 3, finger: 10 }), 200, 150), /no cabe/);
});

// ---------- Llavero ----------
const img = f => { const d = new Uint8ClampedArray(200 * 200 * 4); for (let i = 0; i < 40000; i++) d.set([0, 0, 0, f(i % 200, (i / 200) | 0) ? 255 : 0], i * 4); return d; };
const disk = img((x, y) => Math.hypot(x - 100, y - 100) < 90), ell = img((x, y) => (x > 10 && x < 50 && y > 10 && y < 190) || (y > 150 && y < 190 && x > 10 && x < 190));
const cShape = img((x, y) => { const r = Math.hypot(x - 100, y - 100); return r < 90 && r > 60 && !(y < 100 && Math.abs(x - 100) < 40); });
for (const [n, im] of [['círculo', disk], ['L', ell], ['C abierta por arriba', cShape]]) for (const ang of [90, 0, 210]) for (const offset of [0, 2])
  test(`llavero ${n}, ${ang}°, separación ${offset}: una pieza con agujero limpio`, () => {
    const c = contours(im, 200, 200, 0.2, { offset, ring: { d: 4, w: 3, ang } });
    assert.equal(c.length, 2); assert.equal(pieces(c), 1);
    assert.ok(Math.abs(area(c[0]) - Math.PI * 4) < 0.4, `agujero ${area(c[0])}`);
    const D = Math.min(...c[0].map(p => Math.min(...c[1].slice(1).map((q, i) => { const a = c[1][i], dx = q[0] - a[0], dy = q[1] - a[1], s = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(p[0] - a[0] - s * dx, p[1] - a[1] - s * dy); }))));
    assert.ok(D > 2.7, `borde ${D}`);
    let art = 0; for (let i = 0; i < 40000; i++) if (im[i * 4 + 3] && inPoly(c[0], (i % 200 + .5) * .2, ((i / 200 | 0) + .5) * .2)) art++;
    assert.equal(art, 0, 'el agujero pisa el dibujo');
  });
test('placas redonda y rectangular con argolla', () => {
  const c = contours(ell, 200, 200, 0.2, { kind: 'circle', offset: 1 }); assert.equal(c.length, 1);
  for (const p of [[2.4, 2.4], [2.4, 37.6], [37.6, 37.6]]) assert.ok(inPoly(c[0], ...p));
  const r = contours(ell, 200, 200, 0.2, { kind: 'rect', offset: 2, ring: { d: 4, w: 3, ang: 90 } }); assert.equal(r.length, 2); assert.equal(pieces(r), 1);
});
