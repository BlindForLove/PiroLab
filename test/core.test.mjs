import test from 'node:test';
import assert from 'node:assert/strict';
import { contours, area, shade, stipple, toDark, Job } from '../app/core.js';
import { Grbl, simulator } from '../app/grbl.js';

// Imagen de prueba: f(x,y) -> [gris, alfa]
const img = (w, h, f) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [g, a = 255] = f(x, y); d.set([g, g, g, a], (y * w + x) * 4); } return d; };
const R = (x, y) => Math.hypot(x + .5 - 100, y + .5 - 100);
const near = (a, b, tol, m) => assert.ok(Math.abs(a - b) <= tol, `${m || ''} ${a} ≠ ${b}`);
const ring = img(200, 200, (x, y) => [R(x, y) < 80 && R(x, y) > 40 ? 0 : 255]);

test('silueta exterior de un aro: un solo círculo del radio correcto', () => {
  const c = contours(ring, 200, 200, 0.1, { kind: 'outer' });
  assert.equal(c.length, 1);
  near(area(c[0]), Math.PI * 64, 1.5);
  assert.deepEqual(c[0][0], c[0].at(-1));
  for (const [x, y] of c[0]) near(Math.hypot(x - 10, y - 10), 8, 0.08);
});
test('con huecos: interior primero', () => {
  const c = contours(ring, 200, 200, 0.1, { kind: 'holes' });
  assert.equal(c.length, 2);
  near(area(c[0]), Math.PI * 16, 1); near(area(c[1]), Math.PI * 64, 1.5);
});
test('separación de 2 mm hacia fuera y hacia dentro', () => {
  for (const o of [2, -2]) for (const [x, y] of contours(ring, 200, 200, 0.1, { offset: o })[0]) near(Math.hypot(x - 10, y - 10), 8 + o, 0.08);
});
test('PNG transparente: usa la transparencia aunque el dibujo sea blanco', () => {
  const c = contours(img(200, 200, (x, y) => [255, R(x, y) < 50 ? 255 : 0]), 200, 200, 0.1, {});
  assert.equal(c.length, 1); near(area(c[0]), Math.PI * 25, 1);
});
test('dibujo pegado al borde: contorno cerrado', () => {
  const c = contours(img(50, 50, () => [0]), 50, 50, 0.1, {});
  assert.equal(c.length, 1); near(area(c[0]), 25, 0.2);
});
test('imagen vacía: sin contornos', () => assert.equal(contours(img(20, 20, () => [255]), 20, 20, .1, {}).length, 0));

test('el tramado conserva el tono medio y no ensucia el blanco', () => {
  const s = shade(toDark(img(100, 100, () => [128])), 100, 100, 'dither');
  near(s.reduce((a, b) => a + b, 0) / 255 / 1e4, 0.5, 0.02);
  assert.ok(shade(toDark(img(10, 10, () => [255])), 10, 10, 'dither').every(v => !v));
});

// Interpreta el G-code y devuelve los tramos con láser encendido
function burns(lines) {
  let x = 0, y = 0, s = 0, g = 0, on = false; const out = [];
  for (const l of lines) {
    if (/M[34]/.test(l)) on = true; if (/M5|M2/.test(l)) on = false;
    let nx = x, ny = y;
    for (const [, k, v] of l.matchAll(/([GXYSF])(-?[\d.]+)/g)) { if (k === 'G' && +v < 2) g = +v; if (k === 'S') s = +v; if (k === 'X') nx = +v; if (k === 'Y') ny = +v; }
    if (nx !== x || ny !== y) { if (on && g === 1 && s > 0) out.push({ x0: x, y0: y, x1: nx, y1: ny, s }); x = nx; y = ny; }
  }
  return out;
}
test('sombreado: cada píxel se quema en su sitio, en ambos sentidos', () => {
  // 4x2 px de 1 mm en (10,20); fila de arriba = Y mayor
  const j = new Job({ bedW: 200, bedH: 150 });
  j.raster(Uint8Array.from([255, 0, 0, 255, 0, 255, 255, 0]), 4, 2, 10, 20, 4, 2, { speed: 1000, pMax: 50 });
  const b = burns(j.finish().lines).map(b => [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1), b.y1, b.s]);
  assert.deepEqual(b, [[11, 13, 20.5, 500], [13, 14, 21.5, 500], [10, 11, 21.5, 500]]);
  assert.equal(j.outside(), false);
});
test('el sobrerrecorrido no sale del área y se detecta lo que está fuera', () => {
  const j = new Job({ bedW: 200, bedH: 150 });
  j.raster(new Uint8Array(4).fill(255), 2, 2, 0, 0, 200, 150, { speed: 1000, pMax: 50 });
  assert.ok(!j.lines.some(l => /X-/.test(l) || +(/X([\d.]+)/.exec(l)?.[1] ?? 0) > 200));
  assert.equal(j.outside(), false);
  j.paths([[[190, 10], [205, 10], [190, 10]]], { speed: 100, power: 100 });
  assert.equal(j.outside(), true);
});
test('corte: pasadas, potencia constante M3 y láser apagado en los desplazamientos', () => {
  const j = new Job({ bedW: 200, bedH: 150 });
  j.paths([[[1, 1], [2, 1], [2, 2], [1, 1]], [[5, 5], [6, 5], [6, 6], [5, 5]]], { speed: 100, power: 100, passes: 3, constant: true });
  const ls = j.finish().lines;
  assert.ok(ls.includes('M3 S0'));
  assert.ok(ls.filter(l => l.startsWith('G0 ') && !l.endsWith('X0 Y0')).every(l => /S0$/.test(l)));
  assert.equal(burns(ls).length, 18);
});
test('sombreado rápido: limita F a $110 y amplía la carrerilla (overscan) para no perder potencia en M4', () => {
  const j = new Job({ bedW: 200, bedH: 150, maxX: 4000, accel: 500 });
  j.raster(Uint8Array.from([255, 255]), 2, 1, 50, 50, 20, 1, { speed: 6000, pMax: 80 });
  const g0 = j.lines.find(l => l.startsWith('G0 '));
  const g1 = j.lines.find(l => l.startsWith('G1 F'));
  assert.match(g1, /^G1 F4000 /); // limitado a $110=4000 para que M4 no baje la potencia al 66 %
  const preX = +/X([\d.]+)/.exec(g0)[1];
  assert.ok(50 - preX > 4.5, `overscan ${50 - preX} mm insuficiente`);
});
test('punteado real (dots): quema puntos individuales en M3 sin unirlos en líneas y deja el blanco limpio', () => {
  const dark = toDark(img(20, 20, (x) => [x < 10 ? 0 : 255]));
  const pts = stipple(dark, 20, 20, 10, 10);
  assert.ok(pts.length >= 180 && pts.length <= 210, `puntos ${pts.length}`);
  assert.ok(pts.every(([x]) => x <= 5.3), 'ningún punto en la mitad blanca');
  const j = new Job({ bedW: 200, bedH: 150 });
  j.dots(pts.slice(0, 5), 10, 20, { pMax: 70, dotMs: 15 });
  const b = burns(j.finish().lines);
  assert.equal(b.length, 5);
  assert.ok(b.every(seg => Math.hypot(seg.x1 - seg.x0, seg.y1 - seg.y0) < 0.05 && seg.s === 700));
});

const connect = async (o) => { const sim = simulator(o); sim.log = []; const g = new Grbl(sim); await g.start(); return [sim, g]; };
test('envía el trabajo completo, en orden y sin desbordar el búfer', async () => {
  const [sim, g] = await connect({ speedup: 1000 });
  assert.equal(g.settings[30], 1000);
  await assert.rejects(g.goTo(5, 5, 1000), /bloqueada/);
  await g.home(); assert.ok(g.homed);
  sim.log.length = 0;
  const lines = ['G90', ...Array.from({ length: 3000 }, (_, i) => `G1 X${i % 100}S${i % 1000}F5000`)];
  let p = 0; g.on.progress = v => p = v;
  await g.run(lines);
  assert.deepEqual(sim.log, lines); assert.equal(p, 1); assert.ok(sim.maxRx <= 128, `búfer ${sim.maxRx}`);
  g.close();
});
test('pausar, seguir y parar', async () => {
  const [sim, g] = await connect();
  await g.home(); sim.log.length = 0;
  const run = g.run(['G90', 'M4 S0', ...Array.from({ length: 50 }, (_, i) => `G1 X${i * 4}S500F3000`)]);
  const failed = assert.rejects(run, /detenido/);
  await new Promise(r => setTimeout(r, 400)); g.pause();
  await new Promise(r => setTimeout(r, 300)); const n = sim.log.length;
  await new Promise(r => setTimeout(r, 300)); assert.ok(sim.log.length <= n + 1); assert.match(g.status.state, /Hold/);
  g.resume(); await new Promise(r => setTimeout(r, 400)); assert.ok(sim.log.length > n + 1);
  await g.stop(); await failed;
  await new Promise(r => setTimeout(r, 400)); assert.equal(g.job, null); assert.equal(g.status.state, 'Idle'); assert.ok(g.homed);
  g.close();
});
test('un error a mitad de trabajo lo detiene', async () => {
  const [sim, g] = await connect({ speedup: 50 });
  let e; g.on.jobError = x => e = x;
  await assert.rejects(g.run(['G1 X1F100', 'G1 X2']), /detenido/); // sin homing: error 9
  assert.match(e.message, /bloqueada/); g.close();
});
test('cambiar velocidad y potencia en mitad del trabajo sin parar ni llenar el búfer', async () => {
  const [sim, g] = await connect({ speedup: 2 });
  try {
    await g.home(); sim.log.length = 0;
    const run = g.run(['G90', 'M4 S0', ...Array.from({ length: 40 }, (_, i) => `G1 X${(i % 2) * 30}S600F2000`)]);
    await new Promise(r => setTimeout(r, 250));
    g.setOverride('feed', 135);
    g.setOverride('power', 78);
    await new Promise(r => setTimeout(r, 600));
    assert.deepEqual(sim.overrides, { feed: 135, power: 78 });
    assert.deepEqual(g.status.ov, [135, 100, 78]);
    g.resetOverrides();
    await new Promise(r => setTimeout(r, 350));
    assert.deepEqual(sim.overrides, { feed: 100, power: 100 });
    await run;
    assert.ok(sim.maxRx <= 128, `búfer ${sim.maxRx}`);
  } finally {
    g.close();
  }
});
