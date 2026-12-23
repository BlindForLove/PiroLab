// Modelo físico aproximado de pirograbado y corte láser según tipo de madera,
// potencia óptica (2,5 / 5 / 10 W), porcentaje de potencia, velocidad (mm/min), pasadas e intervalo.

export const WOODS = {
  tilo: {
    id: 'tilo', name: 'Tilo / Contrachapado claro',
    base: [238, 217, 180], grainCol: [194, 158, 108], toast: [164, 102, 46], char: [38, 20, 9],
    grain: 'fine', e0: 0.075, k: 1.45, halo: 0.16, cutJ: 0.95,
  },
  abedul: {
    id: 'abedul', name: 'Abedul',
    base: [232, 204, 164], grainCol: [186, 146, 98], toast: [154, 94, 42], char: [36, 19, 9],
    grain: 'birch', e0: 0.095, k: 1.28, halo: 0.18, cutJ: 1.10,
  },
  pino: {
    id: 'pino', name: 'Pino / Abeto',
    base: [231, 191, 128], grainCol: [176, 122, 62], toast: [148, 78, 28], char: [32, 16, 7],
    grain: 'pine', e0: 0.085, k: 1.52, halo: 0.34, cutJ: 1.05,
  },
  bambu: {
    id: 'bambu', name: 'Bambú',
    base: [222, 190, 126], grainCol: [178, 140, 76], toast: [138, 76, 26], char: [34, 18, 8],
    grain: 'bamboo', e0: 0.075, k: 1.75, halo: 0.14, cutJ: 1.15,
  },
  haya: {
    id: 'haya', name: 'Haya',
    base: [217, 173, 132], grainCol: [168, 118, 78], toast: [136, 74, 34], char: [35, 18, 9],
    grain: 'beech', e0: 0.105, k: 1.30, halo: 0.16, cutJ: 1.25,
  },
  roble: {
    id: 'roble', name: 'Roble',
    base: [198, 154, 106], grainCol: [136, 94, 52], toast: [118, 66, 28], char: [28, 15, 8],
    grain: 'oak', e0: 0.125, k: 1.15, halo: 0.20, cutJ: 1.40,
  },
  cerezo: {
    id: 'cerezo', name: 'Cerezo',
    base: [196, 134, 92], grainCol: [148, 88, 50], toast: [112, 52, 22], char: [26, 12, 7],
    grain: 'cherry', e0: 0.088, k: 1.55, halo: 0.22, cutJ: 1.20,
  },
  nogal: {
    id: 'nogal', name: 'Nogal oscuro',
    base: [122, 84, 56], grainCol: [82, 52, 32], toast: [74, 44, 25], char: [20, 11, 6],
    grain: 'walnut', e0: 0.115, k: 1.28, halo: 0.15, cutJ: 1.35,
  },
  mdf: {
    id: 'mdf', name: 'DM / MDF',
    base: [186, 148, 104], grainCol: [156, 120, 78], toast: [106, 64, 30], char: [22, 13, 8],
    grain: 'mdf', e0: 0.070, k: 1.65, halo: 0.28, cutJ: 1.25,
  },
};

export const WOOD_LIST = Object.values(WOODS);
export const getWood = id => WOODS[id] || WOODS.tilo;

const lerp = (a, b, t) => a + (b - a) * t;
const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

// Fluencia superficial (J/mm²) para barrido, punteado o trazo vectorial
export function calcFluence({ watt = 10, power = 60, speed = 3000, passes = 1, interval = 0.1, mode = 'raster', dotMs = 12 }) {
  const W = Math.max(0.5, +watt || 10);
  const P = W * Math.max(0, Math.min(100, +power || 0)) / 100; // vatios ópticos reales
  const n = Math.max(1, +passes || 1);
  if (P <= 0) return { fluence: 0, lineJ: 0 };

  if (mode === 'dots') {
    const eDot = P * (Math.max(1, +dotMs || 12) / 1000) * n; // julios por punto
    // Difusión térmica 3D alrededor del punto (~0,095 mm² equivalentes a 12 ms)
    const area = 0.082 + Math.min(0.04, (Math.max(1, +dotMs || 12) / 1000) * 0.9);
    return { fluence: eDot / area, lineJ: eDot / 0.14 };
  }

  const v = Math.max(5, +speed || 1000) / 60; // mm/s
  const lineJ = (P * n) / v; // J/mm lineal
  if (mode === 'vector' || mode === 'cut') {
    // Ancho efectivo del haz (~0,11 mm en grabado vectorial, ~0,15 mm en corte)
    const spot = mode === 'cut' ? 0.15 : 0.11;
    return { fluence: lineJ / spot, lineJ };
  }

  // Sombreado por barrido: si el intervalo es menor que el haz (~0,09 mm) las pasadas solapan calor
  const pitch = Math.max(0.05, Math.min(0.12, +interval || 0.1));
  return { fluence: lineJ / pitch, lineJ };
}

// Respuesta térmica de la madera ante una fluencia (J/mm²): color resultante, intensidad u (0..1), halo y contraste.
export function burnResponse(woodId, fluence) {
  const w = getWood(woodId);
  if (fluence <= 0.005) {
    return { r: w.base[0], g: w.base[1], b: w.base[2], alpha: 0, u: 0, overburn: 0, contrast: 0 };
  }
  let u;
  if (fluence < w.e0) {
    // Pre-tostado apenas perceptible bajo el umbral de pirólisis
    u = 0.06 * (fluence / w.e0) ** 2;
  } else {
    u = 0.06 + 0.94 * (1 - Math.exp(-w.k * (fluence - w.e0)));
  }
  u = Math.max(0, Math.min(1, u));

  // Interpolación en dos fases: madera cruda -> caramelo tostado -> carbón oscuro
  let rgb;
  if (u < 0.48) {
    const t = u / 0.48;
    rgb = [lerp(w.base[0], w.toast[0], t), lerp(w.base[1], w.toast[1], t), lerp(w.base[2], w.toast[2], t)];
  } else {
    const t = (u - 0.48) / 0.52;
    rgb = [lerp(w.toast[0], w.char[0], t), lerp(w.toast[1], w.char[1], t), lerp(w.toast[2], w.char[2], t)];
  }
  const r = Math.round(rgb[0]), g = Math.round(rgb[1]), b = Math.round(rgb[2]);
  // Opacidad del tinte quemado sobre la veta de la madera: a bajo u deja ver la veta, a alto u carboniza opaco
  const alpha = Math.min(0.98, u < 0.08 ? u * 4.2 : 0.336 + (u - 0.08) * 0.70);
  const overburn = Math.max(0, Math.min(1, (fluence - 1.35) / 1.6)) * (0.6 + w.halo);
  // Contraste visual real frente al color base de esa madera (0..100)
  const effectiveRgb = [lerp(w.base[0], r, alpha), lerp(w.base[1], g, alpha), lerp(w.base[2], b, alpha)];
  const contrast = Math.min(100, Math.round(Math.abs(lum(w.base) - lum(effectiveRgb)) / 1.6));

  return { r, g, b, alpha, u, overburn, contrast };
}

// Evalúa cómo quedará una operación sobre la madera elegida para avisar antes de gastar material.
export function diagnoseOp(woodId, kind, params, watt) {
  const w = getWood(woodId);
  if (kind === 'cut') {
    const { lineJ } = calcFluence({ watt, power: params.power, speed: params.speed, passes: params.passes, mode: 'cut' });
    const ratio = lineJ / w.cutJ;
    if (ratio >= 0.9) return { ok: true, level: 'good', cutThrough: true, ratio, text: `Atraviesa ~3 mm de ${w.name.split(' ')[0]} (${lineJ.toFixed(2)} J/mm)` };
    if (ratio >= 0.55) return { ok: false, level: 'warn', cutThrough: false, ratio, text: `Corte justo (${Math.round(ratio * 100)} %): puede requerir otra pasada o ir más despacio` };
    return { ok: false, level: 'bad', cutThrough: false, ratio, text: `No llegará a cortar: solo marcará un surco superficial` };
  }

  const isShade = kind === 'shade';
  const isDots = isShade && params.mode === 'dots';
  const power = isShade ? params.pMax : params.power;
  const { fluence } = calcFluence({
    watt, power, speed: params.speed, passes: params.passes,
    interval: params.interval, dotMs: params.dotMs,
    mode: isDots ? 'dots' : isShade ? 'raster' : 'vector',
  });
  const res = burnResponse(woodId, fluence);

  if (res.u < 0.14) {
    return { ok: false, level: 'warn', fluence, res, text: 'Muy flojo: apenas tostará la superficie (sube potencia o baja mm/min)' };
  }
  if (res.contrast < 14) {
    return { ok: false, level: 'warn', fluence, res, text: `Poco contraste: ${w.name} ya es oscura para este quemado` };
  }
  if (res.overburn > 0.38) {
    return { ok: false, level: 'warn', fluence, res, text: 'Muy intenso: carbonizará profundo y puede ahumar los bordes' };
  }
  if (res.u < 0.34) {
    return { ok: true, level: 'good', fluence, res, text: 'Tostado suave (tono miel/caramelo)' };
  }
  return { ok: true, level: 'good', fluence, res, text: 'Pirograbado nítido y bien contrastado' };
}

// Dibuja la superficie y veta característica de cada estilo de madera en un rectángulo del canvas
export function paintWoodGrain(c, woodId, rx, ry, rw, rh) {
  const w = getWood(woodId);
  c.save();
  c.fillStyle = `rgb(${w.base[0]},${w.base[1]},${w.base[2]})`;
  c.fillRect(rx, ry, rw, rh);

  c.beginPath();
  c.rect(rx, ry, rw, rh);
  c.clip();

  const [gr, gg, gb] = w.grainCol;
  if (w.grain === 'mdf') {
    // Tablero de fibra prensada uniforme: moteado sutil sin vetas
    c.fillStyle = `rgba(${gr},${gg},${gb},0.16)`;
    const step = Math.max(6, Math.min(14, rw / 28));
    for (let y = ry + 3; y < ry + rh; y += step) {
      for (let x = rx + 3; x < rx + rw; x += step) {
        const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
        const f = n - Math.floor(n);
        if (f > 0.45) c.fillRect(x + (f - 0.5) * 4, y + ((f * 7) % 1 - 0.5) * 4, 1.5, 1.5);
      }
    }
  } else if (w.grain === 'bamboo') {
    // Fibras paralelas finas y nudos verticales suaves del bambú
    const step = Math.max(3.5, Math.min(8, rh / 22));
    for (let y = ry + 2, i = 0; y < ry + rh; y += step, i++) {
      c.strokeStyle = `rgba(${gr},${gg},${gb},${i % 3 === 0 ? 0.24 : 0.11})`;
      c.lineWidth = i % 4 === 0 ? 1.2 : 0.7;
      c.beginPath();
      c.moveTo(rx, y);
      c.lineTo(rx + rw, y + (i % 2 ? 0.6 : -0.6));
      c.stroke();
    }
    const nodeStep = Math.max(95, rw * 0.46);
    for (let x = rx + nodeStep * 0.65; x < rx + rw - 18; x += nodeStep) {
      const g = c.createLinearGradient(x - 8, 0, x + 8, 0);
      g.addColorStop(0, `rgba(${gr},${gg},${gb},0)`);
      g.addColorStop(0.5, `rgba(${gr},${gg},${gb},0.24)`);
      g.addColorStop(1, `rgba(${gr},${gg},${gb},0)`);
      c.fillStyle = g;
      c.fillRect(x - 8, ry, 16, rh);
    }
  } else if (w.grain === 'pine' || w.grain === 'oak' || w.grain === 'walnut') {
    // Veta marcada con anillos / catedrales ( y poros abiertos en roble )
    const alpha = w.grain === 'pine' ? 0.26 : w.grain === 'walnut' ? 0.30 : 0.24;
    const step = Math.max(6, Math.min(15, rh / 11));
    for (let y = ry + step * 0.4, i = 0; y < ry + rh + step; y += step, i++) {
      const amp = (i % 3 === 0 ? 5.5 : 3.2) * (w.grain === 'pine' ? 1.35 : 1);
      c.strokeStyle = `rgba(${gr},${gg},${gb},${i % 2 === 0 ? alpha : alpha * 0.55})`;
      c.lineWidth = i % 3 === 0 ? 1.8 : 1.0;
      c.beginPath();
      c.moveTo(rx, y);
      c.bezierCurveTo(rx + rw * 0.28, y - amp, rx + rw * 0.68, y + amp, rx + rw, y - amp * 0.3);
      c.stroke();
    }
    if (w.grain === 'oak') {
      // Poros cortos característicos del roble
      c.strokeStyle = `rgba(${gr},${gg},${gb},0.26)`;
      c.lineWidth = 0.9;
      const pyStep = Math.max(8, rh / 16), pxStep = Math.max(18, rw / 16);
      for (let y = ry + 4, r = 0; y < ry + rh; y += pyStep, r++) {
        for (let x = rx + (r % 2) * 9; x < rx + rw; x += pxStep) {
          c.beginPath();
          c.moveTo(x, y);
          c.lineTo(x + 7, y + 0.4);
          c.stroke();
        }
      }
    }
  } else {
    // Tilo, abedul, cerezo, haya: veta sedosa suave (+ espejuelos cortos en haya)
    const alpha = w.grain === 'fine' ? 0.12 : 0.19;
    const step = Math.max(7, Math.min(17, rh / 10));
    for (let y = ry + step * 0.5, i = 0; y < ry + rh; y += step, i++) {
      c.strokeStyle = `rgba(${gr},${gg},${gb},${i % 2 ? alpha : alpha * 0.65})`;
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(rx, y);
      c.bezierCurveTo(rx + rw * 0.33, y + (i % 2 ? 2.4 : -2.4), rx + rw * 0.66, y + (i % 2 ? -2 : 2), rx + rw, y + (i % 3 - 1));
      c.stroke();
    }
    if (w.grain === 'beech') {
      c.fillStyle = `rgba(${gr},${gg},${gb},0.24)`;
      const pyStep = Math.max(9, rh / 15), pxStep = Math.max(16, rw / 18);
      for (let y = ry + 5, r = 0; y < ry + rh; y += pyStep, r++) {
        for (let x = rx + (r % 3) * 6; x < rx + rw; x += pxStep) {
          c.fillRect(x, y, 4.5, 1.3);
        }
      }
    }
  }
  c.restore();
}
