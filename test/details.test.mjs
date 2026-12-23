import test from 'node:test';
import assert from 'node:assert/strict';
import { details } from '../app/details.js';
import { Job } from '../app/core.js';

// Cuadro gris claro de 40×40 mm (0,1 mm/px) con un anillo negro, una raya y un disco macizo
const N = 400, mk = f => { const d = new Uint8ClampedArray(N * N * 4); for (let i = 0; i < N * N; i++) { const v = f(i % N + .5, ((i / N) | 0) + .5); d.set([v, v, v, 255], i * 4); } return d; };
const pic = mk((x, y) => { const r = Math.hypot(x - 130, y - 130); return (r > 55 && r < 65) || (Math.abs(y - 300) < 5 && x > 60 && x < 340) || Math.hypot(x - 290, y - 130) < 50 ? 0 : 200; });
const len = l => l.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - l[i][0], p[1] - l[i][1]), 0);

test('centro de los trazos: el anillo y la raya, una línea cada uno, sin el disco macizo', () => {
  const l = details(pic, N, N, 0.1, { minLen: 3 }).sort((a, b) => len(a) - len(b));
  assert.equal(l.length, 2);
  for (const [, y] of l[0]) assert.ok(Math.abs(y - 30) < 0.15, `raya ${y}`);
  assert.ok(Math.abs(len(l[0]) - 27) < 1, `largo ${len(l[0])}`);
  for (const [x, y] of l[1]) assert.ok(Math.abs(Math.hypot(x - 13, y - 13) - 6) < 0.15);
  assert.deepEqual(l[1][0], l[1].at(-1)); // cerrado
});
test('cambios de tono: los dos lados del anillo y el borde del disco', () => {
  const l = details(pic, N, N, 0.1, { mode: 'edge', minLen: 5 }), radii = c => l.filter(p => p.every(([x, y]) => Math.hypot(x - c, y - 13) < 8)).map(p => { const v = p.map(([x, y]) => Math.hypot(x - c, y - 13)); return v.reduce((a, b) => a + b) / v.length; }).sort((a, b) => a - b);
  const a = radii(13), b = radii(29);
  assert.equal(a.length, 2); assert.ok(Math.abs(a[0] - 5.5) < 0.2 && Math.abs(a[1] - 6.5) < 0.2, a.join());
  assert.equal(b.length, 1); assert.ok(Math.abs(b[0] - 5) < 0.2);
});
test('los controles quitan líneas: largo mínimo, margen y cantidad', () => {
  assert.equal(details(pic, N, N, 0.1, { minLen: 33 }).length, 1);
  assert.equal(details(pic, N, N, 0.1, { margin: 19 }).length, 0);
  const soft = mk((x, y) => (Math.abs(y - 200) < 5 && x > 60 && x < 340 ? 160 : 200));
  assert.equal(details(soft, N, N, 0.1, { amount: 10 }).length, 0); assert.equal(details(soft, N, N, 0.1, { amount: 90 }).length, 1);
  assert.deepEqual(details(mk(() => 255), N, N, 0.1, {}), []);
});
test('varias pasadas en una línea abierta van y vuelven, sin saltos con el láser encendido', () => {
  const j = new Job({ bedW: 200, bedH: 150 }); j.paths([[[1, 1], [5, 1], [5, 9]]], { speed: 100, power: 50, passes: 3 });
  assert.deepEqual(j.lines.slice(-8, -1), ['G0 X1 Y1', 'G1 F100 S500 X5Y1', 'X5Y9', 'X5Y1', 'X1Y1', 'X5Y1', 'X5Y9']);
});
