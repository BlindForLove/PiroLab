import test from 'node:test';
import assert from 'node:assert/strict';
import { WOODS, calcFluence, burnResponse, diagnoseOp } from '../app/wood.js';

const lum = ({ r, g, b }) => 0.299 * r + 0.587 * g + 0.114 * b;

test('más potencia, menor velocidad, más vataje o más pasadas oscurecen progresivamente la madera', () => {
  const fLowPwr = calcFluence({ watt: 10, power: 20, speed: 5000 }).fluence;
  const fHighPwr = calcFluence({ watt: 10, power: 80, speed: 5000 }).fluence;
  const fSlow = calcFluence({ watt: 10, power: 80, speed: 2000 }).fluence;
  const f25w = calcFluence({ watt: 2.5, power: 80, speed: 5000 }).fluence;
  const f2Pass = calcFluence({ watt: 10, power: 80, speed: 5000, passes: 2 }).fluence;

  assert.ok(f25w < fHighPwr && fLowPwr < fHighPwr && fHighPwr < fSlow && fHighPwr < f2Pass);

  const bLow = burnResponse('tilo', fLowPwr);
  const bMid = burnResponse('tilo', fHighPwr);
  const bDeep = burnResponse('tilo', fSlow);
  assert.ok(bLow.u < bMid.u && bMid.u < bDeep.u);
  assert.ok(lum(bLow) > lum(bMid) && lum(bMid) > lum(bDeep));
});

test('distintas maderas responden distinto: el nogal oscuro da menor contraste con quemados suaves y el roble exige más energía de corte', () => {
  const fSoft = calcFluence({ watt: 5, power: 45, speed: 5000 }).fluence;
  const tilo = burnResponse('tilo', fSoft);
  const nogal = burnResponse('nogal', fSoft);
  assert.ok(tilo.contrast > nogal.contrast + 12, `contraste tilo ${tilo.contrast} vs nogal ${nogal.contrast}`);

  // Un corte de 10 W a 500 mm/min atraviesa tilo de 3 mm, pero a 2500 mm/min avisa de que no corta
  const cutOk = diagnoseOp('tilo', 'cut', { power: 100, speed: 500, passes: 1 }, 10);
  const cutFast = diagnoseOp('roble', 'cut', { power: 100, speed: 2500, passes: 1 }, 10);
  assert.equal(cutOk.cutThrough, true);
  assert.equal(cutFast.cutThrough, false);
  assert.equal(cutFast.level, 'bad');
  assert.ok(Object.keys(WOODS).length >= 8);
});

test('punteado real: más milisegundos por punto aumenta la fluencia y el quemado', () => {
  const fShort = calcFluence({ watt: 10, power: 60, dotMs: 4, mode: 'dots' }).fluence;
  const fLong = calcFluence({ watt: 10, power: 60, dotMs: 25, mode: 'dots' }).fluence;
  assert.ok(burnResponse('bambu', fLong).u > burnResponse('bambu', fShort).u + 0.2);
});
