import test from 'node:test';
import assert from 'node:assert/strict';
import { jig } from '../app/twoside.js';
import { contours, area } from '../app/core.js';

const N = 240, img = f => { const d = new Uint8ClampedArray(N * N * 4); for (let i = 0; i < N * N; i++) d.set([0, 0, 0, f(i % N, (i / N) | 0) ? 255 : 0], i * 4); return d; };
const dist = (p, l) => Math.min(...l.slice(1).map((q, i) => { const a = l[i], dx = q[0] - a[0], dy = q[1] - a[1], s = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(p[0] - a[0] - s * dx, p[1] - a[1] - s * dy); }));
const inPoly = (p, x, y) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > y !== p[j][1] > y && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
const ell = img((x, y) => (x > 20 && x < 70 && y > 20 && y < 220) || (y > 170 && y < 220 && x > 20 && x < 220)); // asimétrica
const outer = l => l.reduce((a, b) => (area(b) > area(a) ? b : a));

for (const [name, opts] of Object.entries({
  silueta: { offset: 2 },
  'llavero de lado': { offset: 1, ring: { d: 4, w: 3, ang: 0 } },
  'llavero arriba': { offset: 1, ring: { d: 4, w: 3, ang: 90 } },
  'placa redonda': { kind: 'circle', offset: 1, ring: { d: 4, w: 3, ang: 45 } },
})) test(`molde, ${name}: la pieza girada entra con la holgura justa por todo el borde`, () => {
  const { loop, mirror } = jig(ell, N, N, 0.2, opts, 0.3), piece = outer(contours(ell, N, N, 0.2, opts));
  assert.deepEqual(loop[0], loop.at(-1));
  // Recorrer el borde cada 0,2 mm
  let n = 0, tight = 0;
  piece.slice(1).forEach(([bx, by], i) => {
    const [ax, ay] = piece[i], k = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.2);
    for (let q = 0; q < k; q++) {
      const p = [mirror(ax + (bx - ax) * q / k), ay + (by - ay) * q / k], d = dist(p, loop);
      assert.ok(inPoly(loop, ...p), 'la pieza choca con el molde'); assert.ok(d > 0.15, `holgura ${d}`);
      n++; if (d < 0.36) tight++;
    }
  });
  assert.ok(tight / n > 0.95, `solo el ${Math.round(tight / n * 100)} % del borde queda ajustado`); // en los rincones sobra algo más
  // La pieza girada ocupa el mismo rectángulo: si la cara A cabía en la mesa, la B también
  const X = piece.map(p => p[0]), M = X.map(mirror);
  assert.ok(Math.abs(Math.min(...X) - Math.min(...M)) < 1e-9 && Math.abs(Math.max(...X) - Math.max(...M)) < 1e-9);
});
test('molde: no admite piezas en trozos sueltos', () => {
  assert.throws(() => jig(img((x, y) => (x > 20 && x < 60 && y > 20 && y < 60) || (x > 160 && x < 200 && y > 160 && y < 200)), N, N, 0.2, { offset: 1 }), /trozos/);
});
