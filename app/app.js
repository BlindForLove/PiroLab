import { toDark, shade, stipple, contours, pieces, Job } from './core.js';
import { makeBox, makeTest, grow, pack } from './box.js';
import { Grbl, openSerial, simulator } from './grbl.js';
import { details } from './details.js';
import { jig, fitInside } from './twoside.js';
import { ENGRAVE, CUT } from './presets.js';
import { parseToolpath, ToolpathRenderer, KIND_RAPID, OP_COLOR, OP_NAME } from './toolpath.js';
import { BoxViewer3D } from './view3d.js';
import { WOOD_LIST, getWood, calcFluence, burnResponse, diagnoseOp, paintWoodGrain } from './wood.js';

const $ = id => document.getElementById(id), RAPID = 7000;
const defaultBoard = () => ({ on: false, x: 20, y: 20, w: 160, h: 110, link: true });
const cfg = { watt: '10', wood: 'tilo', sMax: 1000, maxX: 0, maxY: 0, accel: 800, bedW: 200, bedH: 150, fp: 1, air: true, board: defaultBoard() };
try { Object.assign(cfg, JSON.parse(localStorage.laserCfg || '{}')); } catch {}
if (!WOOD_LIST.some(w => w.id === cfg.wood)) cfg.wood = 'tilo';
cfg.board = { ...defaultBoard(), ...(cfg.board || {}) };
let board = { ...cfg.board };
const saveCfg = () => { cfg.board = { ...board }; localStorage.laserCfg = JSON.stringify(cfg); };

let objs = [], sel = null, anchor = [0, 0];
let curSheet = 0, sheetCount = 1, nextId = 1;
let activeTab = 'prepare';
let realView = false;
let g = null, simulated = false, busy = false;
let liveOv = { feed: 100, power: 100 };
let preparedJob = null, preparedTp = null, jobStale = false, pending = null;

const COL = { outline: '#1787e0', detail: '#12823a', cut: '#e0261b' };
const imgCache = new Map(); // src -> { bmp, alpha }
const undoStack = [], redoStack = [];
let preEditSnap = null, editDirty = false;

let toastT;
function toast(m) {
  $('toast').textContent = m; $('toast').className = 'on';
  clearTimeout(toastT); toastT = setTimeout(() => { $('toast').className = ''; }, 6000);
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
const r2 = v => Math.round(v * 100) / 100;
const newId = () => 'o' + (nextId++);
const sheetObjs = (s = curSheet) => objs.filter(o => (o.sheet || 0) === s);
const maxUsedSheet = () => objs.reduce((m, o) => Math.max(m, o.sheet || 0), 0);
const totalSheetsCount = () => Math.max(sheetCount, maxUsedSheet() + 1, curSheet + 1);

function defaultRing() { return { on: false, d: 4, w: 3, ang: 90 }; }
function defaultDetail() { // potencia del material y velocidad orientativa: el manual no trae estos ajustes
  return { on: false, mode: 'stroke', amount: 60, width: 2.5, minLen: 3, margin: 1.5, power: ENGRAVE[cfg.watt][1][1], speed: 2000, passes: 1 };
}
function defaultCut() {
  const c = CUT[cfg.watt][0];
  return { on: false, kind: 'outer', offset: 2, threshold: 0.15, power: 100, speed: c ? c[2] : 100, passes: c ? c[3] : 1 };
}

// ---------- Deshacer / rehacer ----------
function cloneObjData(o) {
  if (o.type === 'panel') {
    return {
      id: o.id, type: 'panel', group: o.group, name: o.name,
      w: o.w, h: o.h, rot: o.rot, cx: o.cx, cy: o.cy, sheet: o.sheet || 0,
      loop: o.loop.map(pt => [pt[0], pt[1]]),
      cut: { ...o.cut }, fixed: o.fixed || null,
    };
  }
  return {
    id: o.id, type: 'image', name: o.name, src: o.src,
    sheet: o.sheet || 0, on: o.on || null,
    cx: o.cx, cy: o.cy, w: o.w, h: o.h, rot: o.rot, flip: !!o.flip, lock: o.lock !== false,
    outline: { ...o.outline },
    shade: { dotStep: 0.5, dotMs: 12, ...o.shade },
    detail: { ...defaultDetail(), ...(o.detail || {}) },
    ring: { ...defaultRing(), ...(o.ring || {}) },
    cut: { ...o.cut }, back: o.back ? { ...o.back } : null,
  };
}
function snapshot() {
  return {
    objs: objs.map(cloneObjData),
    curSheet,
    sheetCount,
    selId: sel?.id || null,
    board: { ...board },
  };
}
function pushUndo(snap = snapshot()) {
  undoStack.push(snap);
  if (undoStack.length > 60) undoStack.shift();
  redoStack.length = 0;
  syncHistoryButtons();
}
function applySnap(snap) {
  objs = snap.objs.map(d => {
    const o = cloneObjData(d);
    if (o.type !== 'panel') {
      const im = imgCache.get(o.src);
      if (im) Object.assign(o, im);
    }
    return o;
  });
  curSheet = snap.curSheet;
  sheetCount = Math.max(1, snap.sheetCount, maxUsedSheet() + 1, curSheet + 1);
  if (snap.board) { board = { ...defaultBoard(), ...snap.board }; saveCfg(); }
  sel = objs.find(o => o.id === snap.selId) || null;
  if (sel && (sel.sheet || 0) !== curSheet) curSheet = sel.sheet || 0;
  invalidateJob();
  syncHistoryButtons();
  refresh();
}
function undo() {
  commitEditUndo();
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  applySnap(undoStack.pop());
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  applySnap(redoStack.pop());
}
function syncHistoryButtons() {
  $('undoBtn').disabled = !undoStack.length;
  $('redoBtn').disabled = !redoStack.length;
}

// ---------- Pestañas ----------
function setTab(tab) {
  activeTab = tab;
  document.querySelectorAll('#tabs .tab').forEach(b => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('view-prepare').hidden = tab !== 'prepare';
  $('view-preview').hidden = tab !== 'preview';
  $('view-machine').hidden = tab !== 'machine';
  if (tab === 'prepare') draw();
  if (tab === 'preview') { updatePreviewUI(); drawPreview(); }
  else stopPvPlay();
}
document.querySelectorAll('#tabs .tab').forEach(b => {
  b.onclick = () => setTab(b.dataset.tab);
});
$('goMachine').onclick = () => setTab('machine');
$('topProgress').onclick = () => setTab('machine');
$('miniConn').onclick = () => $('conn').click();
$('miniHome').onclick = () => $('home').click();

// ---------- Imágenes y piezas ----------
async function loadImage(src) {
  if (imgCache.has(src)) return imgCache.get(src);
  const im = new Image(); im.src = src;
  try { await im.decode(); } catch { throw new Error('No se puede leer esa imagen'); }
  const w0 = im.naturalWidth || 1000, h0 = im.naturalHeight || 1000, k = Math.min(1, 4000 / Math.max(w0, h0));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w0 * k)), Math.max(1, Math.round(h0 * k)));
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(im, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let t = 0;
  for (let p = 3; p < d.length; p += 4) if (d[p] < 128) t++;
  const alpha = t > d.length / 4 * 0.001;
  // Quitar el margen vacío para que las medidas sean las del dibujo
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0, p = 0; y < c.height; y++) for (let q = 0; q < c.width; q++, p += 4) {
    if (d[p + 3] < 20 || (!alpha && Math.min(d[p], d[p + 1], d[p + 2]) > 235)) continue;
    if (q < x0) x0 = q; if (q > x1) x1 = q; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) throw new Error('Esa imagen está vacía');
  const o = new OffscreenCanvas(x1 - x0 + 1, y1 - y0 + 1);
  o.getContext('2d').drawImage(c, -x0, -y0);
  const res = { bmp: o, alpha };
  imgCache.set(src, res);
  return res;
}
const dataUrl = f => new Promise((ok, no) => {
  const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(f);
});

async function addFile(f) {
  const src = await dataUrl(f), im = await loadImage(src), { width: iw, height: ih } = im.bmp;
  const tw = board.on ? board.w : cfg.bedW, th = board.on ? board.h : cfg.bedH;
  const k = Math.min(80 / Math.max(iw, ih), tw * 0.85 / iw, th * 0.85 / ih);
  const [, p, s, i] = ENGRAVE[cfg.watt][1], c = CUT[cfg.watt][0];
  pushUndo();
  const o = {
    id: newId(), type: 'image', name: f.name, src, ...im,
    sheet: curSheet, on: null,
    cx: r2(board.on ? board.x + board.w / 2 : cfg.bedW / 2),
    cy: r2(board.on ? board.y + board.h / 2 : cfg.bedH / 2),
    w: r2(iw * k), h: r2(ih * k), rot: 0, flip: false, lock: true,
    outline: { on: true, kind: 'outer', offset: 0, threshold: 0.15, power: p, speed: 3000, passes: 1 },
    shade: { on: true, mode: 'dither', brightness: 0, contrast: 0, gamma: 1, invert: false, threshold: 0.5, interval: i, dotStep: 0.5, dotMs: 12, speed: s, pMin: 0, pMax: p, passes: 1 },
    detail: defaultDetail(), ring: defaultRing(),
    cut: { on: false, kind: 'outer', offset: 2, threshold: 0.15, power: 100, speed: c ? c[2] : 100, passes: c ? c[3] : 1 },
  };
  objs.push(o);
  invalidateJob();
  select(o);
}
const addFiles = guard(async fs => {
  for (const f of fs) if (f.type.startsWith('image/')) await addFile(f); else toast(`${f.name} no es una imagen`);
});

// Caja que ocupa la pieza ya girada
function box(o) {
  const a = o.rot * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const w = o.w * c + o.h * s, h = o.w * s + o.h * c;
  return { x: o.cx - w / 2, y: o.cy - h / 2, w, h };
}
function render(o, mm) {
  const b = box(o), W = Math.max(1, Math.round(b.w / mm)), H = Math.max(1, Math.round(b.h / mm));
  const x = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  if (!o.alpha) { x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); }
  x.translate(W / 2, H / 2); x.scale(W / b.w, H / b.h); x.rotate(-o.rot * Math.PI / 180);
  if (o.flip) x.scale(-1, 1);
  x.drawImage(o.bmp, -o.w / 2, -o.h / 2, o.w, o.h);
  return { d: x.getImageData(0, 0, W, H).data, W, H };
}
function cached(o, key, deps, fn) {
  const k = JSON.stringify([o.w, o.h, o.rot, o.flip || false, deps]), c = o.cache ||= {};
  if (c[key]?.k !== k) c[key] = { k, v: fn() };
  return c[key].v;
}
function levels(o) {
  const { mode, brightness, contrast, gamma, invert, threshold, interval, dotStep = 0.5 } = o.shade;
  const step = mode === 'dots' ? Math.max(0.2, dotStep) : interval;
  return cached(o, 'shade', [mode, brightness, contrast, gamma, invert, threshold, step], () => {
    const b = box(o), { d, W, H } = render(o, step);
    const dark = toDark(d, { brightness, contrast, gamma, invert });
    if (mode === 'dots') return { W, H, bW: b.w, bH: b.h, step, pts: stipple(dark, W, H, b.w, b.h) };
    return { W, H, l: shade(dark, W, H, mode, threshold) };
  });
}
function lines(o, op) {
  if (o.type === 'panel') {
    if (op !== 'cut') return [];
    return cached(o, 'cut', ['panel', o.loop.length], () => {
      const b = box(o), a = o.rot * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
      const pts = o.loop.map(([px, py]) => {
        const dx = px - o.w / 2, dy = py - o.h / 2;
        const rx = dx * ca - dy * sa, ry = dx * sa + dy * ca;
        return [b.w / 2 + rx, b.h / 2 - ry];
      });
      if (pts.length) pts.push([...pts[0]]);
      return [pts];
    });
  }
  if (op === 'detail') {
    const { mode, amount, width, minLen, margin } = o.detail, opts = { mode, amount, width, minLen, margin };
    return cached(o, op, opts, () => {
      const b = box(o), mm = Math.max(0.1, Math.max(b.w, b.h) / 1200), { d, W, H } = render(o, mm);
      return details(d, W, H, mm, opts);
    });
  }
  const { kind, offset, threshold } = o[op];
  const ring = op === 'cut' && o.ring?.on ? { d: o.ring.d, w: o.ring.w, ang: o.ring.ang } : null;
  return cached(o, op, [kind, offset, threshold, ring], () => {
    const b = box(o), mm = Math.max(0.05, Math.max(b.w, b.h) / 1500), { d, W, H } = render(o, mm);
    return contours(d, W, H, mm, { kind, offset, threshold, minArea: kind === 'all' ? 0.1 : 1, ring });
  });
}

// Movimiento acoplado de panel y sus imágenes
function moveObj(o, dx, dy) {
  if (o.fixed || (!dx && !dy)) return;
  o.cx += dx; o.cy += dy;
  if (o.type === 'panel') {
    for (const c of objs) if (c.on === o.id) { c.cx += dx; c.cy += dy; }
  }
}
// ---------- Dos caras ----------
// La cara A lleva back = { jig, guide, img, clearance, c }: molde, guía e imagen de detrás.
// El molde se deriva siempre de la cara A, así que nunca se mueve a mano.
function backShape(o, clearance) {
  const { kind, offset, threshold } = o.cut, ring = o.ring?.on ? { d: o.ring.d, w: o.ring.w, ang: o.ring.ang } : null;
  return cached(o, 'jig', [kind, offset, threshold, ring, clearance], () => {
    const b = box(o), mm = Math.max(0.05, Math.max(b.w, b.h) / 1500), { d, W, H } = render(o, mm);
    const r = jig(d, W, H, mm, { kind, offset, threshold, minArea: 1, ring }, clearance);
    return { loop: r.loop, cx: r.mirror(b.w / 2) };
  });
}
function updateBack(o) {
  const k = o.back;
  if (!k) return;
  const mold = objs.find(p => p.id === k.jig), guide = objs.find(p => p.id === k.guide), img = objs.find(p => p.id === k.img);
  if (!mold || !guide) { o.back = null; return; }
  const b = box(o), r = backShape(o, k.clearance);
  const pts = r.loop.slice(0, -1).map(([x, y]) => [b.x + x, b.y + b.h - y]);
  const X = pts.map(q => q[0]), Y = pts.map(q => q[1]), x0 = Math.min(...X), y0 = Math.min(...Y), w = Math.max(...X) - x0, h = Math.max(...Y) - y0;
  for (const q of [mold, guide]) {
    Object.assign(q, { w, h, rot: 0, cx: x0 + w / 2, cy: y0 + h / 2, loop: pts.map(([x, y]) => [x - x0, y - y0]) });
    q.cache = {};
  }
  const c = [b.x + r.cx, o.cy];
  if (img && k.c) { img.cx += c[0] - k.c[0]; img.cy += c[1] - k.c[1]; }
  k.c = c;
}
const updateBacks = () => { for (const o of [...objs]) if (o.back) updateBack(o); };

function makeBack(a, src, im, name) {
  const { loop, cx } = backShape(a, 0.1); // comprueba antes que la pieza sirve
  const b = box(a), first = maxUsedSheet() + 1;
  pushUndo();
  a.cut.on = true;
  // Ajustes orientativos para cartón: el manual de la Kortek no los trae
  const card = { on: true, power: 100, speed: { '2.5': 250, 5: 500, 10: 1000 }[cfg.watt], passes: 1 };
  const panel = (title, fixed, sheet, cut) => ({ id: newId(), type: 'panel', group: null, name: title, fixed, sheet, cut, w: 1, h: 1, rot: 0, cx: 0, cy: 0, loop: [] });
  const mold = panel('Molde (cartón)', 'jig', first, card), guide = panel('Pieza girada (guía)', 'guide', first + 1, { ...card, on: false });
  const { width: iw, height: ih } = im.bmp, k = Math.min(b.w / iw, b.h / ih);
  const img = {
    ...cloneObjData(a), id: newId(), name, src, ...im, sheet: first + 1, on: null, back: null, cache: {},
    w: iw * k, h: ih * k, rot: 0, flip: false, ring: defaultRing(), cut: { ...a.cut, on: false }, outline: { ...a.outline, on: false }, shade: { ...a.shade, on: true }, detail: defaultDetail(),
  };
  // Encoger hasta que todo el dibujo quede dentro de la pieza y no queme el cartón
  const dots = lines({ ...img, cache: {}, outline: { ...img.outline, kind: 'outer', offset: 1 } }, 'outline').flat().map(([x, y]) => [x - img.w / 2, y - img.h / 2]);
  const f = fitInside(dots, [cx, b.h / 2], loop);
  img.w = r2(img.w * f); img.h = r2(img.h * f); img.cx = b.x + cx; img.cy = a.cy;
  a.back = { jig: mold.id, guide: guide.id, img: img.id, clearance: 0.1, c: null };
  objs.push(mold, guide, img);
  sheetCount = totalSheetsCount();
  updateBack(a); invalidateJob(); refresh();
  toast(`Dos caras listo. Graba en orden: hoja ${(a.sheet || 0) + 1} (cara A), hoja ${first + 1} (molde) y hoja ${first + 2} (cara B)`);
}
// Qué hay que hacer con la madera antes de grabar esa hoja
function sheetNote(s) {
  const l = sheetObjs(s);
  if (l.some(o => o.fixed === 'jig')) return 'Quita la madera y pega a la base un cartón más fino que la pieza. No lo muevas hasta acabar. Vigílalo: el cartón prende con facilidad.';
  if (l.some(o => o.fixed === 'guide')) return 'Saca el recorte del cartón. Gira la pieza de izquierda a derecha, como la página de un libro, métela en el hueco y vuelve a enfocar.';
  return '';
}

function setObjCenter(o, cx, cy) { moveObj(o, cx - o.cx, cy - o.cy); }
function syncPanelGroupCut(panel) {
  if (panel.type !== 'panel' || !panel.group) return;
  for (const p of objs) {
    if (p !== panel && p.type === 'panel' && p.group === panel.group) {
      p.cut = { ...panel.cut };
    }
  }
}

// ---------- Hojas ----------
function switchSheet(s) {
  curSheet = Math.max(0, s);
  sheetCount = Math.max(sheetCount, curSheet + 1);
  if (sel && (sel.sheet || 0) !== curSheet) {
    sel = sheetObjs(curSheet)[0] || null;
  }
  if (preparedJob && preparedJob.sheet !== curSheet) invalidateJob();
  refresh();
}
$('addSheet').onclick = () => {
  sheetCount = totalSheetsCount() + 1;
  switchSheet(sheetCount - 1);
};

// ---------- Trabajo ----------
function buildJob() {
  const sObjs = sheetObjs(curSheet);
  updateBacks();
  if (!sObjs.length) throw new Error('Añade primero una imagen o crea una caja en esta hoja');
  const sMax = g?.settings[30] || cfg.sMax || 1000;
  const maxX = g?.settings[110] || cfg.maxX || Infinity;
  const maxY = g?.settings[111] || cfg.maxY || Infinity;
  const accel = g?.settings[120] || cfg.accel || 800;
  const j = new Job({ bedW: cfg.bedW, bedH: cfg.bedH, sMax, rapid: RAPID, air: cfg.air, maxX, maxY, accel });
  const ops = [];
  const track = (kind, label, fn) => {
    const startLine = j.lines.length, startSec = j.seconds;
    fn();
    if (j.lines.length > startLine) {
      ops.push({ kind, label, startLine, endLine: j.lines.length, seconds: j.seconds - startSec });
    }
  };
  const vec = (op, label, constant = false) => track(op, label, () => {
    for (const o of sObjs) if (o[op]?.on) {
      const b = box(o);
      j.paths(lines(o, op).map(l => l.map(([x, y]) => [b.x + x, b.y + b.h - y])), { ...o[op], constant });
    }
  });
  vec('outline', 'Contorno marcado', false);
  track('shade', 'Sombreado', () => {
    for (const o of sObjs) if (o.shade?.on) {
      const b = box(o), L = levels(o);
      if (o.shade.mode === 'dots') j.dots(L.pts, b.x, b.y, o.shade);
      else j.raster(L.l, L.W, L.H, b.x, b.y, b.w, b.h, { ...o.shade, gray: o.shade.mode === 'gray' });
    }
  });
  vec('detail', 'Detalles', false);
  vec('cut', 'Corte', true); // M3 constante para cortar esquinas limpias; siempre al final
  if (!j.bounds) throw new Error('No hay nada que grabar: activa contorno, sombreado, detalles o corte');
  if (j.outside()) throw new Error('Hay algo fuera del área de trabajo. Muévelo o hazlo más pequeño');
  j.finish();
  j.ops = ops;
  j.sheet = curSheet;
  j.pieceCount = sObjs.length;
  return j;
}

const dur = s => {
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const durPrecise = s => {
  if (s < 60) return `${Math.max(1, Math.round(s))} s`;
  const m = Math.floor(s / 60), sec = Math.round(s % 60);
  if (m < 60) return sec ? `${m} min ${sec} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};

function invalidateJob() {
  if (preparedJob) jobStale = true;
  stopPvPlay();
  ui();
  if (activeTab === 'preview') updatePreviewUI();
}
function isJobFresh() {
  return !!preparedJob && !jobStale && preparedJob.sheet === curSheet;
}
const prepareSheet = guard(() => {
  const job = buildJob();
  preparedJob = job;
  preparedTp = parseToolpath(job.lines, job.ops, job.sMax);
  jobStale = false;
  pvRenderer.reset();
  pvStep = preparedTp.count;
  stopPvPlay();
  resetPvCam();
  setTab('preview');
  updatePreviewUI();
  drawPreview();
  ui();
});
$('prep').onclick = prepareSheet;
$('pvPrepNow').onclick = prepareSheet;
$('pvRePrep').onclick = prepareSheet;

function ready() {
  if (!g) throw new Error('Conecta primero la máquina');
  if (busy) throw new Error('La máquina está trabajando');
  if (!g.homed) throw new Error('Haz primero el homing para que las coordenadas sean fiables');
}

async function execute(ls, eta, jobSheet = null) {
  busy = true; ui();
  let wake;
  try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  const t0 = Date.now();
  if (eta) {
    $('bar').hidden = false; $('bar').value = 0;
    $('topProgress').hidden = false; $('topProgress').textContent = '0 %';
  }
  try {
    if (!g) throw new Error('Se ha perdido la conexión con la máquina');
    g.on.progress = p => {
      if (!eta) return;
      const pct = Math.floor(p * 100);
      $('bar').value = p;
      $('eta').textContent = `${pct} % · lleva ${dur((Date.now() - t0) / 1000)} de unos ${dur(eta)}`;
      $('topProgress').textContent = `${pct} %`;
    };
    await g.run(ls);
    if (eta) {
      if (jobSheet !== null) {
        const nextSheets = [...new Set(objs.map(o => o.sheet || 0))].filter(s => s > jobSheet).sort((a, b) => a - b);
        if (nextSheets.length) {
          const next = nextSheets[0];
          toast(`Hoja ${jobSheet + 1} terminada. ${sheetNote(next) || `Pon la madera de la hoja ${next + 1}`}`);
          switchSheet(next);
        } else {
          toast(`Terminado en ${dur((Date.now() - t0) / 1000)}`);
        }
      } else {
        toast(`Terminado en ${dur((Date.now() - t0) / 1000)}`);
      }
    }
  } finally {
    busy = false; wake?.release();
    $('bar').hidden = true; $('eta').textContent = '';
    $('topProgress').hidden = true; $('topProgress').textContent = '';
    ui();
  }
}

// ---------- Máquina ----------
function log(s) { const l = $('log'); l.textContent = (l.textContent + s + '\n').slice(-8000); l.scrollTop = 1e6; }

async function connect(transport, isSim) {
  const m = new Grbl(transport, {
    log, status: showStatus,
    jobError: e => setTimeout(() => toast(e.message), 50),
    close: () => {
      if (g !== m) return;
      const was = busy; g = null; ui(); draw();
      if (was) setTimeout(() => toast('Conexión perdida. Si el láser sigue encendido, apaga la máquina.'), 50);
    },
  });
  g = m; simulated = isSim; ui();
  $('st').textContent = 'Conectando…';
  $('miniState').textContent = 'Conectando…';
  try { await m.start(); } catch (e) { m.close(); throw e; }
  if (m.settings[32] === 0) toast('Aviso: la máquina no está en modo láser ($32=0). En pausa el haz podría seguir encendido.');
  if (m.settings[30]) { cfg.sMax = m.settings[30]; $('sMax').value = cfg.sMax; }
  if (m.settings[110]) cfg.maxX = m.settings[110];
  if (m.settings[111]) cfg.maxY = m.settings[111];
  if (m.settings[120]) cfg.accel = m.settings[120];
  saveCfg();
  log(`Parámetros leídos: S máx ($30)=${m.settings[30] ?? 'sin dato (usando ' + cfg.sMax + ')'}, modo láser ($32)=${m.settings[32] ?? '?'}, vel. máx ($110)=${m.settings[110] ?? '?'} mm/min, acel. ($120)=${m.settings[120] ?? '?'} mm/s²`);
  const mw = m.settings[130], mh = m.settings[131];
  if (mw && mh && (mw !== cfg.bedW || mh !== cfg.bedH)) log(`La máquina indica un recorrido de ${mw} × ${mh} mm`);
  // Si $30 o límites de velocidad difieren del trabajo preparado, volver a preparar
  if (preparedJob && ((m.settings[30] || cfg.sMax || 1000) !== preparedJob.sMax || (m.settings[110] && m.settings[110] < preparedJob.maxX))) invalidateJob();
  liveOv = { feed: 100, power: 100 };
  syncOverrideUI();
  ui();
}

function syncOverrideUI() {
  const st = g?.status;
  const curF = st?.fs?.[0] || 0;
  $('ovFeed').value = liveOv.feed;
  $('ovPower').value = liveOv.power;
  $('ovFeedVal').textContent = `${liveOv.feed} %` + (curF > 0 ? ` · ${Math.round(curF)} mm/min` : '');
  $('ovPowerVal').textContent = `${liveOv.power} %`;
  $('ovFeedVal').classList.toggle('mod', liveOv.feed !== 100);
  $('ovPowerVal').classList.toggle('mod', liveOv.power !== 100);
  const dis = !g;
  $('ovFeed').disabled = $('ovPower').disabled = dis;
  $('ovReset').disabled = dis || (liveOv.feed === 100 && liveOv.power === 100);
  document.querySelectorAll('[data-ov]').forEach(b => { b.disabled = dis; });
}
function applyOverride(kind, pct) {
  const v = Math.max(10, Math.min(200, Math.round(pct)));
  liveOv[kind] = v;
  if (g) g.setOverride(kind, v);
  syncOverrideUI();
}

const STATES = { Idle: 'Lista', Run: 'Trabajando', Hold: 'En pausa', Jog: 'Moviendo', Alarm: 'Bloqueada', Door: 'Tapa abierta', Home: 'Buscando origen', Check: 'Prueba', Sleep: 'Dormida' };
function showStatus(s) {
  const k = s.state.split(':')[0];
  const label = (STATES[k] || k) + (simulated ? ' (simulada)' : '');
  $('st').textContent = label;
  $('miniState').textContent = label;
  $('xy').textContent = `X ${s.x.toFixed(1)}  Y ${s.y.toFixed(1)}`;
  $('unlock').hidden = k !== 'Alarm';
  $('pause').textContent = k === 'Hold' || k === 'Door' ? 'Seguir' : 'Pausa';
  const dot = $('connDot');
  dot.className = 'dot ' + (k === 'Run' ? 'run' : k === 'Alarm' || k === 'Door' ? 'warn' : 'ok');
  syncOverrideUI();
  draw();
}

function ui() {
  $('conn').textContent = g ? 'Desconectar' : 'Conectar por USB';
  $('sim').hidden = !!g;
  if (!g) {
    $('st').textContent = 'Sin conectar';
    $('miniState').textContent = 'Sin conectar';
    $('xy').textContent = '';
    $('unlock').hidden = true;
    $('connDot').className = 'dot';
  }
  const fresh = isJobFresh();
  $('prep').hidden = fresh || busy;
  $('run').hidden = !fresh && !busy;
  $('move').disabled = $('frame').disabled = $('zero').disabled = !g || busy;
  $('run').disabled = !g || busy || !fresh;
  $('pause').disabled = !g || !busy;
  $('stop').disabled = !g;
  $('stopMirror').disabled = !g;
  $('stop').classList.toggle('busy-pulse', busy);
  $('conn').disabled = busy;
  $('machJobInfo').textContent = fresh
    ? `Hoja ${curSheet + 1} de ${totalSheetsCount()} · Preparada (${dur(preparedJob.seconds)})`
    : `Hoja ${curSheet + 1} de ${totalSheetsCount()} · ${preparedJob ? 'Cambiada (prepara de nuevo)' : 'Sin preparar'}`;
  $('boardToHead').disabled = $('boardCenterHead').disabled = $('boardFrame').disabled = busy;
  $('frameObj').disabled = busy || !sel;
  $('tbFrame').disabled = busy || !sel;
  $('miniConn').hidden = !!g;
  $('miniHome').hidden = !g;
  $('miniHome').disabled = busy;
  syncOverrideUI();
}

$('conn').onclick = guard(async () => {
  if (g) return g.close();
  if (!navigator.serial) throw new Error('El acceso al USB no está disponible');
  let port, t;
  try { port = await navigator.serial.requestPort(); } catch { throw new Error('No se encuentra la máquina. Comprueba que está encendida, el cable USB y el driver CH340.'); }
  try { t = await openSerial(port); } catch { throw new Error('No se puede abrir el puerto. Cierra CutLabX u otro programa que lo esté usando.'); }
  await connect(t, false);
});
$('sim').onclick = guard(() => connect(simulator({ speedup: 5 }), true));
$('home').onclick = guard(async () => {
  $('move').disabled = $('run').disabled = $('frame').disabled = true;
  try { await g.home(); } finally { ui(); }
  await new Promise(r => setTimeout(r, 700));
  const s = g?.status;
  if (s && (s.x < -5 || s.y < -5 || s.x > cfg.bedW + 5 || s.y > cfg.bedH + 5)) {
    g.homed = false;
    toast(`Tras el homing la máquina indica X ${s.x} Y ${s.y}, fuera del área configurada. No grabes hasta revisarlo.`);
  }
});
$('unlock').onclick = guard(() => g.cmd('$X'));
$('zero').onclick = guard(() => g.originHere());
$('go').onclick = guard(() => moveTo(+$('gx').value, +$('gy').value));
document.querySelectorAll('[data-j]').forEach(b => {
  b.onclick = guard(() => { const [x, y] = b.dataset.j.split(','), s = +$('step').value; return g.jog(x * s, y * s, 3000); });
});
function moveTo(x, y) {
  ready();
  if (x < 0 || y < 0 || x > cfg.bedW || y > cfg.bedH) throw new Error('Ese punto está fuera del área');
  return g.goTo(x, y, 5000);
}
async function runFrameRect(x0, y0, x1, y1) {
  ready();
  if (x0 < -0.01 || y0 < -0.01 || x1 > cfg.bedW + 0.01 || y1 > cfg.bedH + 0.01) {
    throw new Error('Se sale del área de trabajo. Muévelo o hazlo más pequeño');
  }
  const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0);
  const cx1 = Math.min(cfg.bedW, x1), cy1 = Math.min(cfg.bedH, y1);
  const s = Math.round(cfg.fp / 100 * (g.settings[30] || cfg.sMax || 1000));
  const p = (x, y) => `X${x.toFixed(2)} Y${y.toFixed(2)}`;
  await execute(['G21', 'G90', 'M5 S0', `G0 ${p(cx0, cy0)}`, `M3 S${s}`, `G1 F3000 ${p(cx1, cy0)}`, `G1 ${p(cx1, cy1)}`, `G1 ${p(cx0, cy1)}`, `G1 ${p(cx0, cy0)}`, 'M5 S0']);
}
function pieceBounds(o) {
  const b = box(o);
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
  for (const op of ['outline', 'detail', 'cut']) {
    if (o[op]?.on) {
      for (const l of lines(o, op)) {
        for (const [lx, ly] of l) {
          const mx = b.x + lx, my = b.y + b.h - ly;
          if (mx < x0) x0 = mx; if (mx > x1) x1 = mx;
          if (my < y0) y0 = my; if (my > y1) y1 = my;
        }
      }
    }
  }
  return { x0, y0, x1, y1 };
}
$('frame').onclick = guard(async () => {
  ready();
  const job = isJobFresh() ? preparedJob : buildJob();
  const { x0, y0, x1, y1 } = job.bounds;
  await runFrameRect(x0, y0, x1, y1);
});
$('frameObj').onclick = guard(async () => {
  if (!sel) throw new Error('Selecciona primero una pieza');
  const { x0, y0, x1, y1 } = pieceBounds(sel);
  await runFrameRect(x0, y0, x1, y1);
});
$('run').onclick = guard(() => {
  ready();
  if (!isJobFresh()) throw new Error('Prepara primero la hoja actual');
  pending = preparedJob;
  const b = pending.bounds;
  const steps = pending.ops.map(op => op.kind === 'outline' ? 'contorno' : ({ shade: 'sombreado', detail: 'detalles', cut: 'corte' })[op.kind]);
  const ovNote = (liveOv.feed !== 100 || liveOv.power !== 100) ? ` Ajuste en directo activo: velocidad ${liveOv.feed} %, potencia ${liveOv.power} %.` : '';
  $('sum').textContent = `Hoja ${curSheet + 1} de ${totalSheetsCount()}. Orden: ${steps.join(', ')}. Ocupa ${(b.x1 - b.x0).toFixed(1)} × ${(b.y1 - b.y0).toFixed(1)} mm desde X ${b.x0.toFixed(1)}, Y ${b.y0.toFixed(1)}. Unos ${dur(pending.seconds)}.${ovNote}`;
  const notes = [sheetNote(curSheet)];
  if (outsideBoard(curSheet)) notes.push('Aviso: parte del diseño sobresale de la tabla de madera colocada.');
  $('note').textContent = notes.filter(Boolean).join(' ');
  $('note').hidden = !$('note').textContent;
  $('dlg').showModal();
});
$('no').onclick = () => $('dlg').close();
$('yes').onclick = guard(async () => {
  $('dlg').close();
  ready();
  const j = pending;
  await execute(j.lines, j.seconds, j.sheet);
});
$('pause').onclick = () => { if (/^(Hold|Door)/.test(g.status.state)) g.resume(); else g.pause(); };
$('stop').onclick = guard(() => g.stop());
$('stopMirror').onclick = () => $('stop').click();
$('ovFeed').oninput = () => applyOverride('feed', +$('ovFeed').value);
$('ovPower').oninput = () => applyOverride('power', +$('ovPower').value);
document.querySelectorAll('[data-ov]').forEach(b => {
  b.onclick = () => {
    const [k, d] = b.dataset.ov.split(',');
    applyOverride(k, liveOv[k] + (+d));
  };
});
$('ovReset').onclick = () => {
  liveOv = { feed: 100, power: 100 };
  if (g) g.resetOverrides();
  syncOverrideUI();
};
$('cmdf').onsubmit = e => { e.preventDefault(); sendCmd(); };
const sendCmd = guard(async () => {
  if (!g) throw new Error('Conecta primero la máquina');
  const c = $('cmd').value.trim(); if (!c) return;
  $('cmd').value = ''; log('> ' + c); await g.cmd(c);
});
window.pirolabBusy = () => busy;

// ---------- Panel izquierdo, árbol y hojas ----------
function refresh() { sync(); draw(); later(); }
function select(o) {
  sel = o;
  if (o && (o.sheet || 0) !== curSheet) {
    curSheet = o.sheet || 0;
    if (preparedJob && preparedJob.sheet !== curSheet) invalidateJob();
  }
  refresh();
}

function syncSheetsBar() {
  const n = totalSheetsCount();
  const tabs = [];
  for (let s = 0; s < n; s++) {
    const cnt = sheetObjs(s).length;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sh-tab' + (s === curSheet ? ' on' : '');
    b.innerHTML = `Hoja ${s + 1} <span class="sh-cnt">${cnt}</span>`;
    b.onclick = () => switchSheet(s);
    tabs.push(b);
  }
  $('sheetTabs').replaceChildren(...tabs);
}

function syncTree() {
  const n = totalSheetsCount();
  const nodes = [];
  for (let s = 0; s < n; s++) {
    const group = document.createElement('div');
    group.className = 'tree-sheet';
    const items = sheetObjs(s);

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'tree-sh-head' + (s === curSheet ? ' on' : '');
    head.innerHTML = `<span>Hoja ${s + 1}</span><span>${items.length}</span>`;
    head.onclick = () => switchSheet(s);
    group.append(head);

    // Ordenar: paneles con sus imágenes debajo, y el resto normal
    const ordered = [];
    const byParent = new Map();
    for (const o of items) {
      if (o.on) {
        if (!byParent.has(o.on)) byParent.set(o.on, []);
        byParent.get(o.on).push(o);
      }
    }
    for (const o of items) {
      if (o.on && items.some(p => p.id === o.on)) continue;
      ordered.push({ o, child: false });
      const kids = byParent.get(o.id);
      if (kids) for (const k of kids) ordered.push({ o: k, child: true });
    }

    for (const { o, child } of ordered) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tree-item' + (o === sel ? ' on' : '') + (child ? ' child' : '');
      const name = document.createElement('span');
      name.className = 'tree-name';
      name.textContent = o.name;
      const marks = document.createElement('span');
      marks.className = 'marks';
      if (o.outline?.on) { const i = document.createElement('i'); i.className = 'm1'; i.title = 'Contorno'; marks.append(i); }
      if (o.shade?.on) { const i = document.createElement('i'); i.className = 'm2'; i.title = 'Sombreado'; marks.append(i); }
      if (o.detail?.on) { const i = document.createElement('i'); i.className = 'm4'; i.title = 'Detalles'; marks.append(i); }
      if (o.cut?.on) { const i = document.createElement('i'); i.className = 'm3'; i.title = 'Corte'; marks.append(i); }
      b.append(name, marks);
      b.onclick = () => select(o);
      group.append(b);
    }
    nodes.push(group);
  }
  $('list').replaceChildren(...nodes);
}

function syncCutWarn() {
  const w = $('cutWarn');
  if (sel && sel.type !== 'panel' && sel.cut?.on && ['outer', 'circle', 'rect'].includes(sel.cut.kind) && sel.cutPieces > 1) {
    w.textContent = `Saldrán ${sel.cutPieces} trozos sueltos. Sube la separación para unirlos`;
    w.hidden = false;
  } else {
    w.hidden = true;
  }
}

function syncToolbar() {
  const has = !!sel, isPanel = sel?.type === 'panel';
  $('tbCenter').disabled = !has || !!sel?.fixed;
  $('tbFrame').disabled = !has || busy;
  $('tbRot90').disabled = !has || isPanel;
  $('tbFlip').disabled = !has || isPanel;
  $('tbDup').disabled = !has || !!sel?.fixed;
  $('tbDel').disabled = !has;
  syncHistoryButtons();
}

function outsideBoard(s = curSheet) {
  if (!board.on) return false;
  for (const o of sheetObjs(s)) {
    if (o.fixed === 'guide') continue;
    const hasOp = o.type === 'panel' ? o.cut?.on : (o.outline?.on || o.shade?.on || o.detail?.on || o.cut?.on);
    if (!hasOp) continue;
    const b = box(o);
    if (b.x < board.x - 0.1 || b.y < board.y - 0.1 || b.x + b.w > board.x + board.w + 0.1 || b.y + b.h > board.y + board.h + 0.1) return true;
  }
  return false;
}
function boardOverhangsBed() {
  return board.on && (board.x < -0.05 || board.y < -0.05 || board.x + board.w > cfg.bedW + 0.05 || board.y + board.h > cfg.bedH + 0.05);
}
function syncBoardUI() {
  $('boardOn').checked = !!board.on;
  $('boardBody').hidden = !board.on;
  $('boardBtn').classList.toggle('on', !!board.on);
  $('boardCm').textContent = `${r2(board.w / 10)} × ${r2(board.h / 10)} cm`;
  const active = document.activeElement;
  for (const [id, k] of [['boardW', 'w'], ['boardH', 'h'], ['boardX', 'x'], ['boardY', 'y']]) {
    const el = $(id);
    if (el !== active) el.value = r2(board[k]);
  }
  $('boardLink').checked = board.link !== false;
  $('center').textContent = board.on ? 'En tabla' : 'Centrar';
  $('center').title = board.on ? 'Centrar pieza en la tabla de madera' : 'Centrar pieza en la mesa';
  $('tbCenter').title = $('center').title;
  const w = $('boardWarn');
  if (outsideBoard(curSheet)) {
    w.textContent = '⚠ Parte del diseño sobresale de la tabla de madera';
    w.hidden = false;
  } else if (boardOverhangsBed()) {
    w.textContent = `La tabla sobresale del recorrido (${cfg.bedW} × ${cfg.bedH} mm); graba dentro de la zona clara`;
    w.hidden = false;
  } else if (realView) {
    const diags = sheetWoodDiagnostics(curSheet);
    const issue = diags.find(d => !d.ok);
    w.textContent = issue
      ? `⚠ ${issue.opLabel}: ${issue.text}`
      : `Acabado estimado en ${getWood(cfg.wood).name} (${cfg.watt.replace('.', ',')} W)`;
    w.hidden = false;
  } else {
    w.hidden = true;
  }
}
function setBoardPos(nx, ny) {
  const dx = r2(nx) - board.x, dy = r2(ny) - board.y;
  if (!dx && !dy) return;
  board.x = r2(nx); board.y = r2(ny);
  if (board.link !== false) {
    for (const o of sheetObjs(curSheet)) if (!o.fixed && !o.on) moveObj(o, dx, dy);
    updateBacks();
  }
  saveCfg();
  if (board.link !== false) invalidateJob();
}

function sync() {
  syncSheetsBar();
  syncTree();
  syncToolbar();
  syncBoardUI();
  ui();
  $('none').hidden = !!sel;
  $('props').hidden = !sel;
  if (!sel) return;

  const isPanel = sel.type === 'panel';
  $('selName').textContent = sel.name;
  $('selType').textContent = sel.fixed ? 'Dos caras' : isPanel ? 'Pieza de caja' : (sel.on ? 'Grabado en caja' : 'Imagen');

  // Selector de hoja de la pieza
  const nSheets = totalSheetsCount();
  const shSel = $('objSheet');
  shSel.replaceChildren(...Array.from({ length: nSheets }, (_, i) => new Option(`Hoja ${i + 1}`, i)));
  shSel.value = String(sel.sheet || 0);
  shSel.disabled = !!sel.fixed;

  document.querySelectorAll('#props .img-only').forEach(el => { el.hidden = isPanel; });
  document.querySelectorAll('#props .panel-only').forEach(el => { el.hidden = !isPanel; });

  document.querySelectorAll('#props .box-only').forEach(el => { el.hidden = !isPanel || !sel.group; });
  $('posSec').hidden = !!sel.fixed; $('fixedHint').hidden = !sel.fixed;
  $('dup').parentElement.hidden = !!sel.fixed; $('cutSec').hidden = sel.fixed === 'guide'; // la guía nunca se corta
  $('backSec').hidden = isPanel || !!sel.on || objs.some(o => o.back?.img === sel.id);
  $('backNew').hidden = !!sel.back; $('backOn').hidden = !sel.back;
  if (sel.back && document.activeElement !== $('backClr')) $('backClr').value = sel.back.clearance;

  const b = box(sel);
  const v = { x: b.x + b.w * anchor[0], y: b.y + b.h * anchor[1], w: sel.w, h: sel.h, rot: sel.rot };
  const active = document.activeElement;
  document.querySelectorAll('[data-g]').forEach(i => {
    if (i.type === 'checkbox') i.checked = sel.lock !== false;
    else if (i !== active) i.value = r2(v[i.dataset.g]);
  });

  document.querySelectorAll('[data-p]').forEach(i => {
    const [a, k] = i.dataset.p.split('.');
    if (!sel[a]) return;
    if (i.type === 'checkbox') i.checked = !!sel[a][k];
    else if (i !== active) i.value = sel[a][k];
  });

  if (!isPanel) {
    $('ringAngVal').textContent = `${Math.round(sel.ring.ang)}°`;
  }
  for (const op of ['outline', 'shade', 'detail', 'ring', 'cut']) {
    const chk = document.querySelector(`[data-p="${op}.on"]`);
    if (!chk) continue;
    const det = chk.closest('details');
    if (sel[op]) det.querySelector('.body').hidden = !sel[op].on;
  }
  if (!isPanel) {
    $('detWidth').hidden = sel.detail.mode !== 'stroke';
    if (sel.detail.on) {
      const n = sel.detailCount;
      $('detInfo').textContent = n == null ? 'Calculando líneas…' : n ? `${n} ${n === 1 ? 'línea' : 'líneas'} en verde` : 'No sale ninguna línea. Sube la cantidad o cambia el tipo';
    }
    document.querySelectorAll('[data-if]').forEach(e => { e.hidden = sel.shade.mode !== e.dataset.if; });
    document.querySelectorAll('[data-not]').forEach(e => { e.hidden = sel.shade.mode === e.dataset.not; });
  }
  syncCutWarn();
}

// Evitar que pulsar el checkbox de una sección colapse el <details>
document.querySelectorAll('details.op summary .op-chk').forEach(lbl => {
  lbl.addEventListener('click', e => e.stopPropagation());
});

// Referencia de 9 puntos
for (let r = 2; r >= 0; r--) for (let c = 0; c < 3; c++) {
  const b = document.createElement('button'); b.type = 'button';
  b.ariaLabel = `Referencia ${['abajo', 'centro', 'arriba'][r]} ${['izquierda', 'centro', 'derecha'][c]}`;
  b.className = !r && !c ? 'on' : '';
  b.onclick = () => {
    anchor = [c / 2, r / 2];
    document.querySelectorAll('#anchor button').forEach(x => { x.className = x === b ? 'on' : ''; });
    sync();
  };
  $('anchor').append(b);
}
function placeAnchor(o, x, y) {
  const b = box(o);
  setObjCenter(o, x - b.w * anchor[0] + b.w / 2, y - b.h * anchor[1] + b.h / 2);
}

// Historial en campos numéricos / sliders: una edición = un paso
function commitEditUndo() {
  if (editDirty && preEditSnap) {
    const s = preEditSnap;
    preEditSnap = null; editDirty = false;
    pushUndo(s);
  } else {
    preEditSnap = null; editDirty = false;
  }
}
function bindEditUndo(el) {
  if (el.type === 'checkbox' || el.tagName === 'SELECT') return;
  const start = () => { if (!preEditSnap) { preEditSnap = snapshot(); editDirty = false; } };
  el.addEventListener('focus', start);
  el.addEventListener('pointerdown', start);
  el.addEventListener('change', commitEditUndo);
  el.addEventListener('blur', commitEditUndo);
}

document.querySelectorAll('[data-g]').forEach(i => {
  bindEditUndo(i);
  i.oninput = () => {
    const k = i.dataset.g, v = +i.value, o = sel;
    if (!o) return;
    if (k === 'lock') { commitEditUndo(); pushUndo(); o.lock = i.checked; return; }
    if (o.type === 'panel' && (k === 'w' || k === 'h' || k === 'rot')) return;
    if (i.value === '' || !Number.isFinite(v)) return;
    if (!preEditSnap) preEditSnap = snapshot();
    editDirty = true;
    const b = box(o);
    let x = b.x + b.w * anchor[0], y = b.y + b.h * anchor[1];
    if (k === 'x') x = v;
    else if (k === 'y') y = v;
    else if (k === 'rot') o.rot = ((v % 360) + 360) % 360;
    else {
      if (v < 1 || v > 1000) return;
      if (o.lock) { const f = v / o[k], q = k === 'w' ? 'h' : 'w'; o[q] = Math.max(1, r2(o[q] * f)); }
      o[k] = v;
    }
    placeAnchor(o, x, y);
    invalidateJob();
    refresh();
  };
  i.onblur = () => setTimeout(sync);
});

document.querySelectorAll('[data-p]').forEach(i => {
  bindEditUndo(i);
  i.oninput = () => {
    if (!sel) return;
    const [a, k] = i.dataset.p.split('.');
    if (!sel[a]) return;
    if (i.type === 'checkbox' || i.tagName === 'SELECT') { commitEditUndo(); pushUndo(); }
    else { if (!preEditSnap) preEditSnap = snapshot(); editDirty = true; }

    if (i.type === 'checkbox') {
      sel[a][k] = i.checked;
      const det = i.closest('details');
      if (det && k === 'on') det.open = i.checked;
      if (a === 'ring' && k === 'on' && i.checked) {
        sel.cut.on = true;
        const cutDet = document.querySelector('[data-p="cut.on"]')?.closest('details');
        if (cutDet) cutDet.open = true;
      }
    } else if (i.tagName === 'SELECT') {
      sel[a][k] = i.value;
    } else {
      if (i.value === '') return;
      const v = Math.min(+i.max, Math.max(+i.min, +i.value));
      sel[a][k] = k === 'passes' || k === 'speed' ? Math.round(v) : v;
      if (a === 'ring' && k === 'ang') $('ringAngVal').textContent = `${Math.round(v)}°`;
    }
    if (a === 'cut' && sel.type === 'panel') syncPanelGroupCut(sel);
    invalidateJob();
    refresh();
  };
  i.onblur = () => setTimeout(sync);
});

$('objSheet').onchange = () => {
  if (!sel) return;
  const s = +$('objSheet').value;
  if (s === (sel.sheet || 0)) return;
  pushUndo();
  sel.sheet = s;
  if (sel.type === 'panel') {
    for (const c of objs) if (c.on === sel.id) c.sheet = s;
  }
  curSheet = s;
  invalidateJob();
  refresh();
};

function presets() {
  for (const [op, T] of [['shade', ENGRAVE], ['cut', CUT]]) {
    const s = document.querySelector(`[data-preset=${op}]`), t = T[cfg.watt];
    s.replaceChildren(new Option(t.length ? 'Elegir ajustes del manual…' : 'El manual no recomienda cortar', ''), ...t.map((r, i) => new Option(r[0], i)));
    s.onchange = () => {
      if (s.value === '' || !sel) return;
      pushUndo();
      const [, p, v, x] = t[s.value];
      Object.assign(sel[op], op === 'shade' ? { pMax: p, speed: v, interval: x } : { power: p, speed: v, passes: x });
      if (op === 'cut' && sel.type === 'panel') syncPanelGroupCut(sel);
      s.value = '';
      invalidateJob();
      refresh();
    };
  }
}

const act = fn => guard(() => {
  if (!sel) return;
  pushUndo();
  fn(sel);
  invalidateJob();
  refresh();
});
$('center').onclick = act(o => setObjCenter(o, board.on ? board.x + board.w / 2 : cfg.bedW / 2, board.on ? board.y + board.h / 2 : cfg.bedH / 2));
$('toHead').onclick = act(o => { ready(); placeAnchor(o, g.status.x, g.status.y); });
$('flip').onclick = act(o => { if (o.type !== 'panel') o.flip = !o.flip; });
$('dup').onclick = () => {
  if (!sel || sel.fixed) return;
  pushUndo();
  const o = cloneObjData(sel);
  o.id = newId();
  o.on = null; o.back = null;
  if (o.type !== 'panel') Object.assign(o, imgCache.get(o.src) || {});
  o.cx += 5; o.cy -= 5;
  objs.push(o);
  invalidateJob();
  select(o);
};
function remove() {
  if (!sel) return;
  if (sel.fixed) { toast('Para quitarlo, usa «Quitar dos caras» en la pieza de delante'); return; }
  pushUndo();
  const target = sel, k = target.back;
  objs = objs.filter(o => o !== target && o.on !== target.id && !(k && [k.jig, k.guide, k.img].includes(o.id)));
  const leftOnSheet = sheetObjs(curSheet);
  sel = leftOnSheet.at(-1) || null;
  invalidateJob();
  refresh();
}
$('del').onclick = remove;
$('delBox').onclick = () => {
  if (!sel || sel.type !== 'panel' || !sel.group) return;
  pushUndo();
  const grp = sel.group;
  const ids = new Set(objs.filter(o => o.type === 'panel' && o.group === grp).map(o => o.id));
  objs = objs.filter(o => !(o.type === 'panel' && o.group === grp) && !ids.has(o.on));
  sel = sheetObjs(curSheet).at(-1) || null;
  invalidateJob();
  refresh();
};

$('backSame').onclick = guard(() => { if (sel) makeBack(sel, sel.src, { bmp: sel.bmp, alpha: sel.alpha }, `Detrás: ${sel.name}`); });
$('backPick').onclick = () => $('fileB').click();
$('fileB').onchange = guard(async e => {
  const f = e.target.files[0], a = sel; e.target.value = '';
  if (!f || !a) return;
  const src = await dataUrl(f), im = await loadImage(src);
  if (objs.includes(a)) makeBack(a, src, im, `Detrás: ${f.name}`);
});
bindEditUndo($('backClr'));
$('backClr').oninput = () => {
  const v = +$('backClr').value;
  if (!sel?.back || $('backClr').value === '' || !Number.isFinite(v)) return;
  if (!preEditSnap) preEditSnap = snapshot();
  editDirty = true;
  sel.back.clearance = Math.min(2, Math.max(-0.5, v));
  invalidateJob(); refresh();
};
$('backDel').onclick = act(o => {
  const k = o.back; o.back = null;
  if (k) objs = objs.filter(p => ![k.jig, k.guide, k.img].includes(p.id));
});

// Barra vertical sobre la mesa
$('tbCenter').onclick = () => $('center').click();
$('tbFrame').onclick = () => $('frameObj').click();
$('tbRot90').onclick = act(o => { if (o.type !== 'panel') o.rot = (o.rot + 90) % 360; });
$('tbFlip').onclick = () => $('flip').click();
$('tbDup').onclick = () => $('dup').click();
$('tbDel').onclick = () => $('del').click();
$('undoBtn').onclick = undo;
$('redoBtn').onclick = redo;

// ---------- Tabla de madera ----------
function toggleBoard(on) {
  pushUndo();
  board.on = on;
  saveCfg();
  sync();
  draw();
  if (activeTab === 'preview') drawPreview();
}
$('boardOn').onchange = () => toggleBoard($('boardOn').checked);
$('boardBtn').onclick = () => toggleBoard(!board.on);
$('boardLink').onchange = () => { board.link = $('boardLink').checked; saveCfg(); };

for (const [id, k] of [['boardW', 'w'], ['boardH', 'h'], ['boardX', 'x'], ['boardY', 'y']]) {
  const el = $(id);
  bindEditUndo(el);
  el.oninput = () => {
    const v = +el.value;
    if (el.value === '' || !Number.isFinite(v)) return;
    if ((k === 'w' || k === 'h') && (v < 10 || v > 1000)) return;
    if (!preEditSnap) preEditSnap = snapshot();
    editDirty = true;
    if (k === 'x') setBoardPos(v, board.y);
    else if (k === 'y') setBoardPos(board.x, v);
    else { board[k] = r2(v); saveCfg(); }
    sync(); draw();
    if (activeTab === 'preview') drawPreview();
  };
  el.onblur = () => setTimeout(sync);
}
$('boardZero').onclick = () => { pushUndo(); setBoardPos(0, 0); sync(); draw(); };
$('boardCenter').onclick = () => {
  pushUndo();
  setBoardPos((cfg.bedW - board.w) / 2, (cfg.bedH - board.h) / 2);
  sync(); draw();
};
$('boardRot').onclick = () => {
  pushUndo();
  const cx = board.x + board.w / 2, cy = board.y + board.h / 2;
  const nw = board.h, nh = board.w;
  board.w = nw; board.h = nh;
  board.x = r2(Math.max(0, cx - nw / 2));
  board.y = r2(Math.max(0, cy - nh / 2));
  saveCfg(); sync(); draw();
  if (activeTab === 'preview') drawPreview();
};
$('boardToHead').onclick = guard(() => {
  ready();
  pushUndo();
  setBoardPos(g.status.x, g.status.y);
  sync(); draw();
});
$('boardCenterHead').onclick = guard(() => {
  ready();
  pushUndo();
  setBoardPos(g.status.x - board.w / 2, g.status.y - board.h / 2);
  sync(); draw();
});
$('boardFrame').onclick = guard(async () => {
  ready();
  if (!board.on) throw new Error('Activa primero la tabla de madera');
  const x0 = Math.max(0, board.x), y0 = Math.max(0, board.y);
  const x1 = Math.min(cfg.bedW, board.x + board.w), y1 = Math.min(cfg.bedH, board.y + board.h);
  if (x1 <= x0 || y1 <= y0) throw new Error('La tabla está fuera del área alcanzable por el láser');
  if (x0 !== board.x || y0 !== board.y || x1 !== board.x + board.w || y1 !== board.y + board.h) {
    toast('La tabla sobresale del recorrido: encuadrando la zona alcanzable');
  }
  await runFrameRect(x0, y0, x1, y1);
});

// ---------- Mesa (Preparar) con zoom y desplazamiento ----------
const cv = $('bed'), ctx = cv.getContext('2d');
const V = { k: 1, x: 0, y: 0 }, cam = { zoom: 1, panX: 0, panY: 0 };
let drag = null, dragMoved = false, preDragSnap = null, timer, raf, spaceDown = false;
let boardHandle = null;
const sx = x => V.x + x * V.k, sy = y => V.y + (cfg.bedH - y) * V.k;

function viewBounds() {
  const x0 = board.on ? Math.min(0, board.x) : 0;
  const y0 = board.on ? Math.min(0, board.y) : 0;
  const x1 = board.on ? Math.max(cfg.bedW, board.x + board.w) : cfg.bedW;
  const y1 = board.on ? Math.max(cfg.bedH, board.y + board.h) : cfg.bedH;
  return { x0, y0, x1, y1, w: Math.max(10, x1 - x0), h: Math.max(10, y1 - y0) };
}

function computeBedView(W, H, cObj, outV, padL = 96, padR = 26, padT = 38, padB = 74) {
  const usableW = Math.max(40, W - padL - padR);
  const usableH = Math.max(40, H - padT - padB);
  const vb = viewBounds();
  const baseK = Math.max(0.1, Math.min(usableW / vb.w, usableH / vb.h));
  outV.k = baseK * cObj.zoom;
  const left = padL + (usableW - vb.w * outV.k) / 2 + cObj.panX;
  const top = padT + (usableH - vb.h * outV.k) / 2 + cObj.panY;
  outV.x = left - vb.x0 * outV.k;
  outV.y = top + (vb.y1 - cfg.bedH) * outV.k;
  return baseK;
}
function resetBedCam() { cam.zoom = 1; cam.panX = 0; cam.panY = 0; draw(); }
$('fitBed').onclick = resetBedCam;
$('realView').onclick = () => {
  realView = !realView;
  $('realView').classList.toggle('on', realView);
  syncBoardUI();
  draw();
};

function draw() { raf ||= requestAnimationFrame(() => { raf = 0; paint(); }); }
function later() {
  clearTimeout(timer);
  timer = setTimeout(guard(() => {
    updateBacks();
    sheetObjs(curSheet).forEach(preview);
    syncCutWarn();
    draw();
  }), 160);
}

function preview(o) {
  const b = box(o), p = { w: b.w, h: b.h };
  if (o.type === 'panel') {
    const ls = lines(o, 'cut');
    const q = new Path2D();
    for (const l of ls) { l.forEach(([x, y], i) => { if (i) q.lineTo(x, y); else q.moveTo(x, y); }); q.closePath(); }
    p.fill = q;
    if (o.cut.on) p.cut = q;
    o.cutPieces = 1;
    o.pv = p;
    return;
  }
  if (o.shade.on) {
    const L = levels(o);
    const picKey = JSON.stringify([cfg.wood, cfg.watt, o.shade.mode, o.shade.pMax, o.shade.pMin, o.shade.speed, o.shade.passes, o.shade.interval, o.shade.dotMs]);
    if (L !== o.lv || o.picKey !== picKey) {
      if (L.pts) {
        const { fluence } = calcFluence({ watt: cfg.watt, power: o.shade.pMax, dotMs: o.shade.dotMs, passes: o.shade.passes, mode: 'dots' });
        const br = burnResponse(cfg.wood, fluence);
        const wInfo = getWood(cfg.wood);
        const pxPerMm = Math.min(14, Math.max(5, 900 / Math.max(L.bW, L.bH)));
        const c = new OffscreenCanvas(Math.max(1, Math.round(L.bW * pxPerMm)), Math.max(1, Math.round(L.bH * pxPerMm)));
        const x = c.getContext('2d');
        const grow = 1 + br.overburn * 0.55;
        const rad = Math.max(0.65, 0.125 * pxPerMm * grow);
        if (br.overburn > 0.18) {
          x.fillStyle = `rgba(${wInfo.toast[0]},${wInfo.toast[1]},${wInfo.toast[2]},${(br.overburn * 0.22).toFixed(3)})`;
          for (const [px, py] of L.pts) {
            x.beginPath();
            x.arc(px * pxPerMm, (L.bH - py) * pxPerMm, rad * 1.9, 0, Math.PI * 2);
            x.fill();
          }
        }
        x.fillStyle = `rgba(${br.r}, ${br.g}, ${br.b}, ${Math.min(0.98, br.alpha + 0.06).toFixed(3)})`;
        for (const [px, py] of L.pts) {
          x.beginPath();
          x.arc(px * pxPerMm, (L.bH - py) * pxPerMm, rad, 0, Math.PI * 2);
          x.fill();
        }
        o.lv = L; o.picKey = picKey; o.pic = c;
      } else {
        const c = new OffscreenCanvas(L.W, L.H), x = c.getContext('2d'), im = x.createImageData(L.W, L.H);
        const isGray = o.shade.mode === 'gray';
        const lutR = new Uint8Array(256), lutG = new Uint8Array(256), lutB = new Uint8Array(256), lutA = new Uint8Array(256);
        for (let v = 1; v < 256; v++) {
          const pwr = isGray ? (o.shade.pMin + (o.shade.pMax - o.shade.pMin) * (v / 255)) : o.shade.pMax;
          const { fluence } = calcFluence({
            watt: cfg.watt, power: pwr, speed: o.shade.speed,
            passes: o.shade.passes, interval: o.shade.interval, mode: 'raster',
          });
          const br = burnResponse(cfg.wood, fluence);
          lutR[v] = br.r; lutG[v] = br.g; lutB[v] = br.b;
          lutA[v] = Math.round(br.alpha * (isGray ? 255 : v));
        }
        for (let i = 0, q = 0; i < L.l.length; i++, q += 4) {
          const v = L.l[i];
          if (!v) continue;
          im.data[q] = lutR[v];
          im.data[q + 1] = lutG[v];
          im.data[q + 2] = lutB[v];
          im.data[q + 3] = lutA[v];
        }
        x.putImageData(im, 0, 0);
        o.lv = L; o.picKey = picKey; o.pic = c;
      }
    }
    p.pic = o.pic;
  }
  if (o.detail.on) {
    const ls = lines(o, 'detail'), q = p.detail = new Path2D();
    for (const l of ls) l.forEach(([x, y], i) => { if (i) q.lineTo(x, y); else q.moveTo(x, y); });
    o.detailCount = ls.length;
    if (o === sel) $('detInfo').textContent = ls.length ? `${ls.length} ${ls.length === 1 ? 'línea' : 'líneas'} en verde` : 'No sale ninguna línea. Sube la cantidad o cambia el tipo';
  }
  for (const op of ['outline', 'cut']) if (o[op].on) {
    const ls = lines(o, op);
    const q = p[op] = new Path2D();
    for (const l of ls) { l.forEach(([x, y], i) => { if (i) q.lineTo(x, y); else q.moveTo(x, y); }); q.closePath(); }
    if (op === 'cut') o.cutPieces = ['outer', 'circle', 'rect'].includes(o.cut.kind) ? pieces(ls) : 1;
  } else if (op === 'cut') {
    o.cutPieces = 1;
  }
  o.pv = p;
}

const CANVAS_FONT = '-apple-system, "Segoe UI Variable Text", "Segoe UI", sans-serif';

function drawLaserReticle(c, x, y, active = true) {
  c.save();
  // Halo suave estilo iOS
  const grad = c.createRadialGradient(x, y, 1, x, y, 13);
  grad.addColorStop(0, active ? 'rgba(255, 69, 58, 0.34)' : 'rgba(255, 69, 58, 0.18)');
  grad.addColorStop(1, 'rgba(255, 69, 58, 0)');
  c.fillStyle = grad;
  c.beginPath();
  c.arc(x, y, 13, 0, Math.PI * 2);
  c.fill();

  // Cruz limpia con separación central y sombra sutil de contraste
  c.shadowColor = 'rgba(0, 0, 0, 0.35)';
  c.shadowBlur = 3;
  c.strokeStyle = '#ff453a';
  c.lineWidth = 1.75;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(x - 11.5, y); c.lineTo(x - 4.8, y);
  c.moveTo(x + 4.8, y); c.lineTo(x + 11.5, y);
  c.moveTo(x, y - 11.5); c.lineTo(x, y - 4.8);
  c.moveTo(x, y + 4.8); c.lineTo(x, y + 11.5);
  c.stroke();

  // Anillo y punto central nítido
  c.lineWidth = 1.4;
  c.beginPath();
  c.arc(x, y, 5.2, 0, Math.PI * 2);
  c.stroke();

  c.shadowBlur = 0;
  c.fillStyle = active ? '#ff453a' : '#1c202b';
  c.strokeStyle = '#ffffff';
  c.lineWidth = 1.4;
  c.beginPath();
  c.arc(x, y, 2.5, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  c.restore();
}

function drawWoodPlank(c, rx, ry, rw, rh) {
  const w = getWood(cfg.wood);
  c.save();
  c.shadowColor = 'rgba(0, 0, 0, 0.45)';
  c.shadowBlur = 22;
  c.shadowOffsetY = 6;
  c.fillStyle = `rgb(${w.base[0]},${w.base[1]},${w.base[2]})`;
  c.fillRect(rx, ry, rw, rh);
  c.restore();

  paintWoodGrain(c, cfg.wood, rx, ry, rw, rh);

  c.strokeStyle = `rgba(${w.grainCol[0]}, ${w.grainCol[1]}, ${w.grainCol[2]}, 0.85)`;
  c.lineWidth = 1.25;
  c.strokeRect(rx, ry, rw, rh);
}

function drawGridAndBed(c, outV, W, H, mode) {
  // mode: 'prepare' | 'preview-dark' | 'preview-wood'
  const dark = mode === 'preview-dark';
  const bx = outV.x, by = outV.y, bw = cfg.bedW * outV.k, bh = cfg.bedH * outV.k;
  const gx = x => outV.x + x * outV.k, gy = y => outV.y + (cfg.bedH - y) * outV.k;
  if (mode === 'prepare') boardHandle = null;

  if (dark) {
    c.save();
    c.shadowColor = 'rgba(0, 0, 0, 0.45)';
    c.shadowBlur = 22;
    c.shadowOffsetY = 6;
    c.fillStyle = '#151821';
    c.fillRect(bx, by, bw, bh);
    c.restore();
    if (board.on) {
      const wx = gx(board.x), wy = gy(board.y + board.h), ww = board.w * outV.k, wh = board.h * outV.k;
      c.fillStyle = 'rgba(233, 211, 173, 0.065)';
      c.fillRect(wx, wy, ww, wh);
      c.strokeStyle = 'rgba(218, 174, 112, 0.72)';
      c.lineWidth = 1.3;
      c.setLineDash([6, 4]);
      c.strokeRect(wx, wy, ww, wh);
      c.setLineDash([]);
      c.font = `500 11px ${CANVAS_FONT}`;
      c.fillStyle = '#e5c391';
      c.textAlign = 'left';
      c.fillText(`Tabla ${r2(board.w)} × ${r2(board.h)} mm`, wx + 8, wy + 16);
    }
    c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    c.lineWidth = 1;
    c.strokeRect(bx, by, bw, bh);
  } else if (board.on) {
    // Rejilla metálica de la máquina + tabla de madera colocada encima
    c.save();
    c.shadowColor = 'rgba(0, 0, 0, 0.45)';
    c.shadowBlur = 22;
    c.shadowOffsetY = 6;
    c.fillStyle = '#171b24';
    c.fillRect(bx, by, bw, bh);
    c.restore();
    const wx = gx(board.x), wy = gy(board.y + board.h), ww = board.w * outV.k, wh = board.h * outV.k;
    drawWoodPlank(c, wx, wy, ww, wh);

    // Oscurecer la parte de la tabla que quede fuera del recorrido alcanzable (0..bedW, 0..bedH)
    if (boardOverhangsBed()) {
      c.save();
      c.beginPath();
      c.rect(wx, wy, ww, wh);
      c.rect(bx, by + bh, bw, -bh); // agujero interior en sentido inverso
      c.fillStyle = 'rgba(12, 14, 19, 0.48)';
      c.fill('evenodd');
      c.restore();
    }

    c.save();
    c.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    c.lineWidth = 1.2;
    c.setLineDash([6, 4]);
    c.strokeRect(bx, by, bw, bh);
    c.restore();

    if (mode === 'prepare') {
      const label = `✥ Tabla ${r2(board.w)} × ${r2(board.h)} mm`;
      c.save();
      c.font = `600 11px ${CANVAS_FONT}`;
      const tw = Math.ceil(c.measureText(label).width) + 18, th = 22;
      const hx = wx + 8, hy = wy + 8;
      c.shadowColor = 'rgba(0, 0, 0, 0.3)';
      c.shadowBlur = 8;
      c.shadowOffsetY = 2;
      c.fillStyle = 'rgba(22, 24, 32, 0.82)';
      c.beginPath();
      c.roundRect(hx, hy, tw, th, 999);
      c.fill();
      c.shadowColor = 'transparent';
      c.shadowBlur = 0;
      c.shadowOffsetY = 0;
      c.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      c.lineWidth = 1;
      c.stroke();
      c.fillStyle = '#f5f6f8';
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      c.fillText(label, hx + 9, hy + th / 2 + 0.5);
      c.restore();
      boardHandle = { x: hx, y: hy, w: tw, h: th };
    }
  } else {
    drawWoodPlank(c, bx, by, bw, bh);
  }

  c.font = `500 11px ${CANVAS_FONT}`; c.lineWidth = 1;
  const onDarkGrid = dark || board.on;
  const minor = onDarkGrid ? 'rgba(255, 255, 255, 0.045)' : 'rgba(0, 0, 0, 0.05)';
  const major = onDarkGrid ? 'rgba(255, 255, 255, 0.115)' : 'rgba(0, 0, 0, 0.14)';
  const labelCol = '#8e95a5';
  const step = outV.k < 1.2 ? 50 : 10;
  const rule = (n, a, b, label) => {
    c.strokeStyle = n % 50 ? minor : major;
    c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke();
    if (n % 50 === 0) { c.fillStyle = labelCol; label(); }
  };
  for (let x = 0; x <= cfg.bedW; x += step) {
    rule(x, [gx(x), gy(0)], [gx(x), gy(cfg.bedH)], () => { c.textAlign = 'center'; c.fillText(x, gx(x), gy(0) + 16); });
  }
  for (let y = 0; y <= cfg.bedH; y += step) {
    rule(y, [gx(0), gy(y)], [gx(cfg.bedW), gy(y)], () => { if (y > 0) { c.textAlign = 'right'; c.fillText(y, gx(0) - 8, gy(y) + 4); } });
  }
}

function paint() {
  const D = devicePixelRatio, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  const w = Math.round(W * D), h = Math.round(H * D);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  ctx.setTransform(D, 0, 0, D, 0, 0);
  ctx.clearRect(0, 0, W, H);
  computeBedView(W, H, cam, V);
  $('zoomVal').textContent = `${Math.round(cam.zoom * 100)} %`;

  drawGridAndBed(ctx, V, W, H, 'prepare');

  const cur = sheetObjs(curSheet);
  // Dibujar paneles primero y las imágenes encima
  const ordered = [...cur.filter(o => o.type === 'panel'), ...cur.filter(o => o.type !== 'panel')];
  for (const o of ordered) {
    const b = box(o), p = o.pv;
    if (p) {
      ctx.save();
      ctx.translate(sx(b.x), sy(b.y + b.h));
      ctx.scale(b.w / p.w * V.k, b.h / p.h * V.k);
      ctx.imageSmoothingQuality = 'high';
      if (o.type === 'panel' && p.fill) {
        ctx.fillStyle = 'rgba(176, 128, 72, 0.28)';
        ctx.fill(p.fill);
        if (!o.cut.on) {
          ctx.strokeStyle = 'rgba(110, 78, 42, 0.7)';
          ctx.lineWidth = 1.2 / V.k;
          ctx.stroke(p.fill);
        }
      }
      if (p.pic && o.shade?.on) ctx.drawImage(p.pic, 0, 0, p.w, p.h);
      for (const op of ['outline', 'detail', 'cut']) if (p[op] && o[op]?.on) {
        if (realView) {
          const wInfo = getWood(cfg.wood);
          if (op === 'cut') {
            const diag = diagnoseOp(cfg.wood, 'cut', o.cut, cfg.watt);
            if (diag.cutThrough) {
              ctx.strokeStyle = `rgba(${wInfo.toast[0]},${wInfo.toast[1]},${wInfo.toast[2]},0.30)`;
              ctx.lineWidth = Math.max(0.55, 2.2 / V.k);
              ctx.stroke(p[op]);
              ctx.strokeStyle = 'rgba(14, 10, 8, 0.96)';
              ctx.lineWidth = Math.max(0.28, 1.35 / V.k);
              ctx.stroke(p[op]);
            } else {
              const { fluence } = calcFluence({ watt: cfg.watt, power: o.cut.power, speed: o.cut.speed, passes: o.cut.passes, mode: 'cut' });
              const br = burnResponse(cfg.wood, fluence);
              ctx.strokeStyle = `rgba(${br.r},${br.g},${br.b},${br.alpha.toFixed(3)})`;
              ctx.lineWidth = Math.max(0.18, 1.0 / V.k);
              ctx.stroke(p[op]);
            }
          } else {
            const { fluence } = calcFluence({ watt: cfg.watt, power: o[op].power, speed: o[op].speed, passes: o[op].passes, mode: 'vector' });
            const br = burnResponse(cfg.wood, fluence);
            const widthMm = 0.16 + br.overburn * 0.16;
            if (br.overburn > 0.16) {
              ctx.strokeStyle = `rgba(${wInfo.toast[0]},${wInfo.toast[1]},${wInfo.toast[2]},${(br.overburn * 0.25).toFixed(3)})`;
              ctx.lineWidth = Math.max(widthMm * 2.2, 2.4 / V.k);
              ctx.stroke(p[op]);
            }
            ctx.strokeStyle = `rgba(${br.r},${br.g},${br.b},${br.alpha.toFixed(3)})`;
            ctx.lineWidth = Math.max(widthMm, 1.15 / V.k);
            ctx.stroke(p[op]);
          }
        } else {
          ctx.strokeStyle = COL[op];
          ctx.lineWidth = 2 / V.k;
          ctx.stroke(p[op]);
        }
      }
      ctx.restore();
    }
    if (o.type === 'panel' && b.w * V.k > 44 && b.h * V.k > 20 && !realView) {
      const hasChild = cur.some(c => c.on === o.id);
      ctx.save();
      ctx.font = `500 11px ${CANVAS_FONT}`;
      ctx.fillStyle = 'rgba(72, 46, 20, 0.85)';
      if (hasChild) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(o.name, sx(b.x) + 10, sy(b.y + b.h) + 10, b.w * V.k - 20);
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(o.name, sx(o.cx), sy(o.cy), b.w * V.k - 10);
      }
      ctx.restore();
    }
    if (o === sel && !realView) {
      const rx = sx(b.x), ry = sy(b.y + b.h), rw = b.w * V.k, rh = b.h * V.k;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.shadowColor = 'rgba(10, 132, 255, 0.32)';
      ctx.shadowBlur = 6;
      ctx.strokeStyle = '#0a84ff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
      if (o.type !== 'panel') {
        for (const [x, y] of corners(b)) {
          const cx = sx(x), cy = sy(y);
          ctx.save();
          ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
          ctx.shadowBlur = 5;
          ctx.shadowOffsetY = 1.5;
          ctx.fillStyle = '#0a84ff';
          ctx.beginPath();
          ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }
  if (g) {
    drawLaserReticle(ctx, sx(g.status.x), sy(g.status.y), true);
  }
}

const corners = b => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
const toMm = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left - V.x) / V.k, cfg.bedH - (e.clientY - r.top - V.y) / V.k]; };
function hit(x, y) {
  const cur = sheetObjs(curSheet);
  const ordered = [...cur.filter(o => o.type === 'panel'), ...cur.filter(o => o.type !== 'panel')];
  return ordered.findLast(o => { const b = box(o); return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; });
}
const corner = (x, y) => sel && sel.type !== 'panel' && (sel.sheet || 0) === curSheet
  ? corners(box(sel)).findIndex(([a, b]) => Math.abs(a - x) * V.k < 10 && Math.abs(b - y) * V.k < 10)
  : -1;

function hitBoardHandle(e) {
  if (!board.on || !boardHandle) return false;
  const r = cv.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  return px >= boardHandle.x && px <= boardHandle.x + boardHandle.w && py >= boardHandle.y && py <= boardHandle.y + boardHandle.h;
}

function wheelZoom(e, canvasEl, camObj, outV, redraw, padArgs) {
  e.preventDefault();
  const r = canvasEl.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  const W = canvasEl.clientWidth, H = canvasEl.clientHeight;
  const mmX = (mx - outV.x) / outV.k;
  const mmY = cfg.bedH - (my - outV.y) / outV.k;
  const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
  camObj.zoom = Math.max(0.25, Math.min(25, camObj.zoom * factor));
  const [padL, padR, padT, padB] = padArgs;
  const usableW = Math.max(40, W - padL - padR), usableH = Math.max(40, H - padT - padB);
  const vb = viewBounds();
  const baseK = Math.max(0.1, Math.min(usableW / vb.w, usableH / vb.h));
  const newK = baseK * camObj.zoom;
  const cx0 = padL + (usableW - vb.w * newK) / 2 - vb.x0 * newK;
  const cy0 = padT + (usableH - vb.h * newK) / 2 + (vb.y1 - cfg.bedH) * newK;
  camObj.panX = mx - cx0 - mmX * newK;
  camObj.panY = my - cy0 - (cfg.bedH - mmY) * newK;
  redraw();
}

cv.addEventListener('wheel', e => wheelZoom(e, cv, cam, V, draw, [96, 26, 38, 74]), { passive: false });

cv.onpointerdown = e => {
  cv.focus();
  cv.setPointerCapture(e.pointerId);
  if (e.button === 1 || (spaceDown && e.button === 0)) {
    e.preventDefault();
    drag = { pan: true, sx: e.clientX, sy: e.clientY, px: cam.panX, py: cam.panY };
    cv.style.cursor = 'grabbing';
    return;
  }
  if (e.button !== 0) return;
  const [x, y] = toMm(e);
  if (hitBoardHandle(e)) {
    preDragSnap = snapshot();
    dragMoved = false;
    drag = { board: true, sx: x, sy: y, bx: board.x, by: board.y };
    cv.style.cursor = 'move';
    return;
  }
  const c = corner(x, y);
  preDragSnap = snapshot();
  dragMoved = false;
  if (c >= 0) {
    drag = { fix: corners(box(sel))[(c + 2) % 4], right: c === 1 || c === 2, top: c >= 2, w: sel.w, h: sel.h, b: box(sel) };
    return;
  }
  const o = hit(x, y) || null;
  if (o !== sel) select(o);
  if (o) drag = { dx: o.cx - x, dy: o.cy - y };
};
cv.onpointermove = e => {
  if (drag?.pan) {
    cam.panX = drag.px + (e.clientX - drag.sx);
    cam.panY = drag.py + (e.clientY - drag.sy);
    draw();
    return;
  }
  const [x, y] = toMm(e);
  if (!drag) {
    if (spaceDown) { cv.style.cursor = 'grab'; return; }
    if (hitBoardHandle(e)) { cv.style.cursor = 'move'; return; }
    const c = corner(x, y);
    cv.style.cursor = c >= 0 ? (c % 2 ? 'nwse-resize' : 'nesw-resize') : hit(x, y) ? 'move' : 'default';
    return;
  }
  dragMoved = true;
  if (drag.board) {
    setBoardPos(Math.round((drag.bx + x - drag.sx) * 10) / 10, Math.round((drag.by + y - drag.sy) * 10) / 10);
    sync(); draw();
    return;
  }
  if (drag.fix) {
    const [fx, fy] = drag.fix;
    const kx = Math.max(0, drag.right ? x - fx : fx - x) / drag.b.w;
    const ky = Math.max(0, drag.top ? y - fy : fy - y) / drag.b.h;
    if (sel.lock || sel.rot % 180) {
      const k = Math.max(kx, ky, 1 / drag.w, 1 / drag.h); sel.w = r2(drag.w * k); sel.h = r2(drag.h * k);
    } else {
      sel.w = Math.max(1, r2(drag.w * kx)); sel.h = Math.max(1, r2(drag.h * ky));
    }
    const b = box(sel);
    setObjCenter(sel, fx + (drag.right ? b.w : -b.w) / 2, fy + (drag.top ? b.h : -b.h) / 2);
    later();
  } else {
    const b = box(sel);
    const ncx = Math.round((x + drag.dx - b.w / 2) * 10) / 10 + b.w / 2;
    const ncy = Math.round((y + drag.dy - b.h / 2) * 10) / 10 + b.h / 2;
    setObjCenter(sel, ncx, ncy);
  }
  invalidateJob();
  sync(); draw();
};
cv.onpointerup = cv.onpointercancel = () => {
  if (drag && !drag.pan && dragMoved && preDragSnap) pushUndo(preDragSnap);
  drag = null; dragMoved = false; preDragSnap = null;
  if (spaceDown) cv.style.cursor = 'grab';
};
cv.ondblclick = guard(e => {
  if (spaceDown) return;
  const [x, y] = toMm(e);
  if (!hit(x, y)) return moveTo(x, y);
});
cv.onkeydown = e => {
  if (!sel) return;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  const s = e.shiftKey ? 10 : e.ctrlKey ? 0.1 : 1;
  if (d) {
    if (!e.repeat) pushUndo();
    moveObj(sel, d[0] * s, d[1] * s);
    e.preventDefault();
    invalidateJob();
    sync(); draw();
  } else if (e.key === 'Delete') {
    remove();
  }
};
new ResizeObserver(draw).observe($('stage'));

// Atajos globales: Espacio (pan), Ctrl+Z / Ctrl+Y
window.addEventListener('keydown', e => {
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SUMMARY';
  if (e.code === 'Space' && !typing && !$('boxDlg').open && !$('dlg').open) {
    spaceDown = true;
    if (activeTab === 'prepare' && !drag) cv.style.cursor = 'grab';
    if (activeTab === 'preview' && !pvDrag) pvCv.style.cursor = 'grab';
    e.preventDefault();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !['INPUT', 'TEXTAREA'].includes(tag) && !$('boxDlg').open && !$('dlg').open) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  }
});
window.addEventListener('keyup', e => {
  if (e.code === 'Space') {
    spaceDown = false;
    if (!drag) cv.style.cursor = 'default';
    if (!pvDrag) pvCv.style.cursor = 'default';
  }
});

// ---------- Vista previa del recorrido ----------
const pvCv = $('pvCanvas'), pvCtx = pvCv.getContext('2d');
const PV = { k: 1, x: 0, y: 0 }, pvCam = { zoom: 1, panX: 0, panY: 0 };
const pvRenderer = new ToolpathRenderer();
let pvStep = 0, pvPlaying = false, pvColorMode = 'op', pvShowRapids = true;
let pvRaf = 0, pvPlayRaf = 0, pvLastT = 0, pvDrag = null;

function resetPvCam() { pvCam.zoom = 1; pvCam.panX = 0; pvCam.panY = 0; drawPreview(); }
$('pvFit').onclick = resetPvCam;

function drawPreview() { pvRaf ||= requestAnimationFrame(() => { pvRaf = 0; paintPreview(); }); }

function paintPreview() {
  const D = devicePixelRatio, W = pvCv.clientWidth, H = pvCv.clientHeight;
  if (!W || !H) return;
  const w = Math.round(W * D), h = Math.round(H * D);
  if (pvCv.width !== w || pvCv.height !== h) { pvCv.width = w; pvCv.height = h; }
  pvCtx.setTransform(D, 0, 0, D, 0, 0);
  pvCtx.clearRect(0, 0, W, H);

  computeBedView(W, H, pvCam, PV, 46, 26, 40, 78);
  $('pvZoomVal').textContent = `${Math.round(pvCam.zoom * 100)} %`;
  drawGridAndBed(pvCtx, PV, W, H, pvColorMode === 'wood' ? 'preview-wood' : 'preview-dark');

  if (preparedTp && preparedTp.count > 0) {
    const showRap = pvColorMode === 'wood' ? false : pvShowRapids;
    const sampleShade = sheetObjs(preparedJob?.sheet ?? curSheet).find(o => o.type !== 'panel' && o.shade?.on);
    const woodOpts = { wood: cfg.wood, watt: cfg.watt, interval: sampleShade?.shade?.interval || 0.1 };
    const off = pvRenderer.render(preparedTp, pvStep, w, h, D, PV, cfg.bedH, pvColorMode, showRap, woodOpts);
    pvCtx.save();
    pvCtx.setTransform(1, 0, 0, 1, 0, 0);
    pvCtx.drawImage(off, 0, 0);
    pvCtx.restore();

    // Posición del cabezal en el paso actual
    if (pvStep > 0 && pvStep <= preparedTp.count) {
      const idx = pvStep - 1;
      const hx = PV.x + preparedTp.x1[idx] * PV.k;
      const hy = PV.y + (cfg.bedH - preparedTp.y1[idx]) * PV.k;
      const k = preparedTp.kind[idx];
      drawLaserReticle(pvCtx, hx, hy, k !== KIND_RAPID);
    }
  }
}

function updatePvInfo() {
  if (!preparedTp || !preparedTp.count) {
    $('pvInfo').textContent = '—';
    return;
  }
  const step = Math.max(0, Math.min(preparedTp.count, pvStep));
  if (step === 0) {
    $('pvInfo').textContent = `Inicio · 0 / ${preparedTp.totalLines.toLocaleString('es-ES')} líneas`;
    return;
  }
  const idx = step - 1;
  const ln = preparedTp.lineIdx[idx] + 1;
  const k = preparedTp.kind[idx];
  const pwr = Math.round(preparedTp.power[idx] / 255 * 100);
  const opTxt = k === KIND_RAPID ? 'Rápido' : `${OP_NAME[k]} · ${pwr} %`;
  $('pvInfo').textContent = `Línea ${ln.toLocaleString('es-ES')} / ${preparedTp.totalLines.toLocaleString('es-ES')} · ${opTxt}`;
}

function sheetWoodDiagnostics(s = curSheet) {
  const items = sheetObjs(s).filter(o => o.fixed !== 'guide');
  const out = [];
  const seen = new Set();
  const labels = { outline: 'Contorno', shade: 'Sombreado', detail: 'Detalles', cut: 'Corte' };
  for (const o of items) {
    if (o.type === 'panel') {
      if (o.cut?.on && !seen.has('cut')) {
        seen.add('cut');
        out.push({ op: 'cut', opLabel: 'Corte', ...diagnoseOp(cfg.wood, 'cut', o.cut, cfg.watt) });
      }
      continue;
    }
    for (const op of ['outline', 'shade', 'detail', 'cut']) {
      if (o[op]?.on && !seen.has(op)) {
        seen.add(op);
        out.push({ op, opLabel: labels[op], ...diagnoseOp(cfg.wood, op, o[op], cfg.watt) });
      }
    }
  }
  return out;
}
function renderWoodDiagUI() {
  const boxEl = $('pvWoodDiag');
  if (!boxEl) return;
  const s = preparedJob ? preparedJob.sheet : curSheet;
  const diags = sheetWoodDiagnostics(s);
  if (!diags.length) {
    boxEl.innerHTML = '<p class="hint" style="margin:0">Activa una operación en la hoja para ver cómo responde esta madera.</p>';
    return;
  }
  boxEl.innerHTML = diags.map(d => {
    const cls = d.level === 'bad' ? 'wd-item bad' : d.level === 'warn' ? 'wd-item warn' : 'wd-item';
    const badge = d.level === 'good' ? '✓' : '⚠';
    return `<div class="${cls}"><strong><span>${d.opLabel}</span><span>${badge}</span></strong><div>${d.text}</div></div>`;
  }).join('');
}

function updatePreviewUI() {
  const has = !!preparedJob && !!preparedTp;
  const stale = has && (jobStale || preparedJob.sheet !== curSheet);
  $('pvEmpty').hidden = has;
  $('pvStale').hidden = !stale;
  pvCv.classList.toggle('stale', stale);

  const slider = $('pvSlider');
  slider.max = has ? preparedTp.count : 0;
  slider.value = has ? Math.min(pvStep, preparedTp.count) : 0;
  slider.disabled = !has;
  $('pvPlay').disabled = !has;
  $('pvPlay').textContent = pvPlaying ? 'Pausa' : 'Reproducir';
  updatePvInfo();

  if (!has) {
    $('pvSummary').innerHTML = '<p class="hint">Prepara la hoja para ver los tiempos y medidas.</p>';
    return;
  }
  const j = preparedJob, b = j.bounds;
  const shortOp = { outline: 'Contorno', shade: 'Sombreado', detail: 'Detalles', cut: 'Corte' };
  const orderNames = j.ops.map(op => shortOp[op.kind] || op.label).join(' → ');
  const opsHtml = j.ops.map(op => {
    const col = op.kind === 'outline' ? '#4db3ff' : op.kind === 'shade' ? '#d8dce0' : op.kind === 'detail' ? '#5fd17a' : '#ff5a4f';
    return `<div class="sum-op"><i style="background:${col}"></i><span>${op.label}</span><strong>${durPrecise(op.seconds)}</strong></div>`;
  }).join('');

  $('pvSummary').innerHTML = `
    <div class="sum-row"><span>Hoja</span><strong>Hoja ${j.sheet + 1} de ${totalSheetsCount()}</strong></div>
    <div class="sum-row"><span>Madera</span><strong>${getWood(cfg.wood).name}</strong></div>
    <div class="sum-row"><span>Tiempo total</span><strong>${durPrecise(j.seconds)}</strong></div>
    <div class="sum-ops">${opsHtml}</div>
    <div class="sum-row"><span>Tamaño</span><strong>${(b.x1 - b.x0).toFixed(1)} × ${(b.y1 - b.y0).toFixed(1)} mm</strong></div>
    <div class="sum-row"><span>Posición</span><strong>X ${b.x0.toFixed(1)}, Y ${b.y0.toFixed(1)} mm</strong></div>
    <div class="sum-row"><span>Piezas</span><strong>${j.pieceCount}</strong></div>
    <div class="sum-row"><span>Orden</span><strong>${orderNames}</strong></div>
    <div class="sum-row"><span>Líneas G-code</span><strong>${j.lines.length.toLocaleString('es-ES')}</strong></div>
    <p class="hint">Al pulsar Grabar se enviará exactamente este recorrido.</p>
  `;
  renderWoodDiagUI();
}

function stopPvPlay() {
  pvPlaying = false;
  cancelAnimationFrame(pvPlayRaf);
  pvPlayRaf = 0;
  $('pvPlay').textContent = 'Reproducir';
}
function startPvPlay() {
  if (!preparedTp || !preparedTp.count) return;
  if (pvStep >= preparedTp.count) pvStep = 0;
  pvPlaying = true;
  $('pvPlay').textContent = 'Pausa';
  pvLastT = performance.now();
  const loop = now => {
    if (!pvPlaying) return;
    const dt = Math.min(0.1, (now - pvLastT) / 1000);
    pvLastT = now;
    const speed = +$('pvSpeed').value || 5;
    // Escalar para que cualquier trabajo se reproduzca suave (~20 s a 1x)
    const rate = Math.max(60, preparedTp.count / 20) * speed;
    pvStep = Math.min(preparedTp.count, Math.round(pvStep + rate * dt));
    $('pvSlider').value = pvStep;
    updatePvInfo();
    paintPreview();
    if (pvStep >= preparedTp.count) { stopPvPlay(); return; }
    pvPlayRaf = requestAnimationFrame(loop);
  };
  pvPlayRaf = requestAnimationFrame(loop);
}
$('pvPlay').onclick = () => { if (pvPlaying) stopPvPlay(); else startPvPlay(); };
$('pvSlider').oninput = () => {
  stopPvPlay();
  pvStep = +$('pvSlider').value;
  updatePvInfo();
  drawPreview();
};
function setPvMode(mode) {
  pvColorMode = mode;
  $('pvModeOp').classList.toggle('on', mode === 'op');
  $('pvModePwr').classList.toggle('on', mode === 'power');
  $('pvModeWood').classList.toggle('on', mode === 'wood');
  $('pvLegendOp').hidden = mode !== 'op';
  $('pvLegendPwr').hidden = mode !== 'power';
  $('pvLegendWood').hidden = mode !== 'wood';
  $('pvRapids').parentElement.hidden = mode === 'wood';
  drawPreview();
}
$('pvModeOp').onclick = () => setPvMode('op');
$('pvModePwr').onclick = () => setPvMode('power');
$('pvModeWood').onclick = () => setPvMode('wood');
$('pvRapids').onchange = () => { pvShowRapids = $('pvRapids').checked; drawPreview(); };

pvCv.addEventListener('wheel', e => wheelZoom(e, pvCv, pvCam, PV, drawPreview, [46, 26, 40, 78]), { passive: false });
pvCv.onpointerdown = e => {
  if (e.button === 1 || (spaceDown && e.button === 0) || e.button === 0) {
    pvCv.setPointerCapture(e.pointerId);
    pvDrag = { sx: e.clientX, sy: e.clientY, px: pvCam.panX, py: pvCam.panY };
    pvCv.style.cursor = 'grabbing';
  }
};
pvCv.onpointermove = e => {
  if (!pvDrag) return;
  pvCam.panX = pvDrag.px + (e.clientX - pvDrag.sx);
  pvCam.panY = pvDrag.py + (e.clientY - pvDrag.sy);
  drawPreview();
};
pvCv.onpointerup = pvCv.onpointercancel = () => {
  pvDrag = null;
  pvCv.style.cursor = spaceDown ? 'grab' : 'default';
};
new ResizeObserver(() => { if (activeTab === 'preview') drawPreview(); }).observe($('pvStage'));

// ---------- Generador de cajas ----------
let boxViewer = null, bxFingerAuto = true;
const boxDlg = $('boxDlg');

function parseThickness(name) {
  const m = /(\d+(?:[.,]\d+)?)\s*mm/i.exec(name || '');
  return m ? parseFloat(m[1].replace(',', '.')) : null;
}

function getBoxCutPreset() {
  const idx = $('bxMat').value;
  const list = CUT[cfg.watt];
  if (idx !== '' && list[+idx]) {
    const [, power, speed, passes] = list[+idx];
    return { on: true, power, speed, passes };
  }
  const def = list[0];
  return { on: true, power: 100, speed: def ? def[2] : 100, passes: def ? def[3] : 1 };
}

function populateBoxDialog() {
  const list = CUT[cfg.watt];
  const matSel = $('bxMat');
  matSel.replaceChildren(
    ...list.map((r, i) => new Option(r[0], String(i))),
    new Option('Personalizado', ''),
  );
  if (list.length) {
    matSel.value = '0';
    const th = parseThickness(list[0][0]);
    if (th) {
      $('bxT').value = th;
      $('bxFinger').value = r2(th * 3);
      bxFingerAuto = true;
    }
  } else {
    matSel.value = '';
    $('bxT').value = 3;
    $('bxFinger').value = 9;
    bxFingerAuto = true;
  }

  $('bxMatW').max = cfg.bedW;
  $('bxMatH').max = cfg.bedH;
  $('bxMatW').value = board.on ? Math.min(cfg.bedW, board.w) : cfg.bedW;
  $('bxMatH').value = board.on ? Math.min(cfg.bedH, board.h) : cfg.bedH;
  $('bxExplode').value = 0;

  // Imágenes disponibles en el proyecto (sin duplicar grabados ya pegados)
  const imgs = objs.filter(o => o.type !== 'panel' && !o.on);
  const imgSel = $('bxImg');
  imgSel.replaceChildren(new Option('Ninguna', ''), ...imgs.map(o => new Option(o.name, o.id)));
  imgSel.value = '';
  syncBoxFaces();
}

function syncBoxFaces() {
  const lid = $('bxLid').value;
  const faceSel = $('bxFace'), prev = faceSel.value;
  const opts = [
    ['Delantera', 'Delantera'],
    ['Trasera', 'Trasera'],
    ['Izquierda', 'Izquierda'],
    ['Derecha', 'Derecha'],
    ['Base', 'Base'],
  ];
  if (lid !== 'open') opts.push(['Tapa', 'Tapa']);
  opts.push(['all4', 'Las cuatro caras']);
  faceSel.replaceChildren(...opts.map(([v, l]) => new Option(l, v)));
  if (opts.some(([v]) => v === prev)) faceSel.value = prev;
  $('bxFaceWrap').hidden = $('bxImg').value === '';
}

function readBoxParams() {
  return {
    w: +$('bxW').value,
    d: +$('bxD').value,
    h: +$('bxH').value,
    t: +$('bxT').value,
    finger: +$('bxFinger').value,
    kerf: Math.max(0, +$('bxKerf').value || 0),
    lid: $('bxLid').value,
    inside: $('bxInside').value === '1',
    matW: Math.min(cfg.bedW, +$('bxMatW').value),
    matH: Math.min(cfg.bedH, +$('bxMatH').value),
  };
}

function getChosenBoxEngrave() {
  const id = $('bxImg').value;
  if (!id) return null;
  const imgObj = objs.find(o => o.id === id);
  if (!imgObj) return null;
  const f = $('bxFace').value;
  const faces = f === 'all4' ? new Set(['Delantera', 'Trasera', 'Izquierda', 'Derecha']) : new Set([f]);
  return { imgObj, bmp: imgObj.bmp, faces };
}

function updateBoxPreview(resetCamera = false) {
  syncBoxFaces();
  const p = readBoxParams();
  let testOk = false;
  try {
    const tp = makeTest({ t: p.t, finger: p.finger });
    pack(tp, p.matW, p.matH);
    testOk = true;
  } catch {}
  $('bxTest').disabled = !testOk;

  try {
    const panels = makeBox({ w: p.w, d: p.d, h: p.h, t: p.t, finger: p.finger, lid: p.lid, inside: p.inside });
    const packed = pack(panels, p.matW, p.matH);
    const numSheets = Math.max(...packed.map(r => r.sheet)) + 1;
    $('bxErr').hidden = true;
    $('bxCreate').disabled = false;
    $('bxStats').textContent = `${panels.length} piezas · ${numSheets} ${numSheets === 1 ? 'hoja' : 'hojas'}`;
    boxViewer?.setPanels(panels, getChosenBoxEngrave(), resetCamera);
  } catch (e) {
    $('bxErr').textContent = e.message;
    $('bxErr').hidden = false;
    $('bxCreate').disabled = true;
    $('bxStats').textContent = '';
    boxViewer?.setPanels([], null, false);
  }
}

function placePanelsIntoProject(panels, packed, kerf, cutSettings, engrave) {
  pushUndo();
  const startSheet = objs.length === 0 ? curSheet : maxUsedSheet() + 1;
  const groupId = 'box_' + Date.now() + '_' + (nextId++);
  const createdPanels = [];
  const createdImgs = [];

  panels.forEach((p, i) => {
    const pk = packed[i];
    const bw = pk.rot ? p.h : p.w, bh = pk.rot ? p.w : p.h;
    const panelObj = {
      id: newId(),
      type: 'panel',
      group: groupId,
      name: p.name,
      w: p.w,
      h: p.h,
      rot: pk.rot,
      cx: r2(pk.x + bw / 2),
      cy: r2(pk.y + bh / 2),
      sheet: startSheet + pk.sheet,
      loop: kerf > 0 ? grow(p.loop, kerf / 2) : p.loop.map(pt => [pt[0], pt[1]]),
      cut: { ...cutSettings },
    };
    createdPanels.push(panelObj);

    if (engrave && engrave.faces.has(p.name)) {
      const src = engrave.imgObj;
      const scale = Math.min((p.w * 0.7) / src.w, (p.h * 0.7) / src.h);
      const img = cloneObjData(src);
      img.id = newId();
      img.name = `${src.name.replace(/\.\w+$/, '')} (${p.name})`;
      img.on = panelObj.id;
      img.sheet = panelObj.sheet;
      img.w = Math.max(1, r2(src.w * scale));
      img.h = Math.max(1, r2(src.h * scale));
      img.cx = panelObj.cx;
      img.cy = panelObj.cy;
      img.rot = panelObj.rot;
      img.flip = false;
      img.ring = defaultRing();
      img.cut = { ...src.cut, on: false };
      Object.assign(img, imgCache.get(src.src) || { bmp: src.bmp, alpha: src.alpha });
      createdImgs.push(img);
    }
  });

  objs.push(...createdPanels, ...createdImgs);
  const maxS = Math.max(...createdPanels.map(p => p.sheet));
  sheetCount = Math.max(sheetCount, maxS + 1);
  curSheet = startSheet;
  sel = createdPanels[0] || null;
  invalidateJob();
  boxDlg.close();
  resetBedCam();
  refresh();
}

$('boxBtn').onclick = () => {
  populateBoxDialog();
  boxDlg.showModal();
  boxViewer?.dispose();
  boxViewer = new BoxViewer3D($('bx3d'));
  boxViewer.setWood(getWood(cfg.wood).base);
  updateBoxPreview(true);
};

$('bxMat').onchange = () => {
  const idx = $('bxMat').value;
  if (idx !== '' && CUT[cfg.watt][+idx]) {
    const th = parseThickness(CUT[cfg.watt][+idx][0]);
    if (th) {
      $('bxT').value = th;
      if (bxFingerAuto) $('bxFinger').value = r2(th * 3);
    }
  }
  updateBoxPreview(false);
};
$('bxT').oninput = () => {
  const t = +$('bxT').value;
  if (bxFingerAuto && Number.isFinite(t) && t > 0) $('bxFinger').value = r2(t * 3);
  updateBoxPreview(false);
};
$('bxFinger').oninput = () => { bxFingerAuto = false; updateBoxPreview(false); };
for (const id of ['bxW', 'bxD', 'bxH', 'bxInside', 'bxLid', 'bxKerf', 'bxMatW', 'bxMatH', 'bxImg', 'bxFace']) {
  $(id).oninput = $(id).onchange = () => updateBoxPreview(false);
}
$('bxExplode').oninput = () => boxViewer?.setExplode(+$('bxExplode').value);

$('bxCreate').onclick = guard(() => {
  const p = readBoxParams();
  const panels = makeBox({ w: p.w, d: p.d, h: p.h, t: p.t, finger: p.finger, lid: p.lid, inside: p.inside });
  const packed = pack(panels, p.matW, p.matH);
  placePanelsIntoProject(panels, packed, p.kerf, getBoxCutPreset(), getChosenBoxEngrave());
});

$('bxTest').onclick = guard(() => {
  const p = readBoxParams();
  const panels = makeTest({ t: p.t, finger: p.finger });
  const packed = pack(panels, p.matW, p.matH);
  placePanelsIntoProject(panels, packed, p.kerf, getBoxCutPreset(), null);
});

$('bxCancel').onclick = $('bxClose').onclick = () => boxDlg.close();
boxDlg.onclose = () => {
  boxViewer?.dispose();
  boxViewer = null;
};

// ---------- Archivos y ajustes ----------
function save(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data])); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const base = () => (sheetObjs(curSheet)[0]?.name || objs[0]?.name || 'trabajo').replace(/\.\w+$/, '');

$('newP').onclick = () => {
  if (objs.length && !confirm('¿Empezar un proyecto nuevo? Se perderán las piezas que no hayas guardado.')) return;
  pushUndo();
  objs = []; sel = null; curSheet = 0; sheetCount = 1;
  preparedJob = null; preparedTp = null; jobStale = false;
  pvRenderer.reset();
  resetBedCam();
  setTab('prepare');
  refresh();
};
$('add').onclick = () => $('file').click();
$('file').onchange = async e => { await addFiles([...e.target.files]); e.target.value = ''; };

$('nc').onclick = guard(() => {
  const job = isJobFresh() ? preparedJob : buildJob();
  const suffix = totalSheetsCount() > 1 ? `-hoja${curSheet + 1}` : '';
  save(base() + suffix + '.nc', job.lines.join('\n') + '\n');
});

$('saveP').onclick = guard(() => {
  if (!objs.length) throw new Error('No hay nada que guardar');
  save(base() + '.laser', JSON.stringify({
    v: 2,
    sheetCount: totalSheetsCount(),
    wood: cfg.wood,
    board: { ...board },
    objs: objs.map(cloneObjData),
  }));
});

$('openP').onclick = () => $('fileP').click();
$('fileP').onchange = guard(async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    if (!Array.isArray(parsed.objs)) throw new Error();
    const n = [];
    for (const raw of parsed.objs) {
      if (raw.type === 'panel') {
        if (!Array.isArray(raw.loop) || !raw.loop.length) throw new Error();
        const id = raw.id || newId();
        const m = /^o(\d+)$/.exec(id); if (m) nextId = Math.max(nextId, +m[1] + 1);
        n.push({
          id, type: 'panel', group: raw.group || null, name: raw.name || 'Pieza',
          w: +raw.w, h: +raw.h, rot: +raw.rot || 0, cx: +raw.cx, cy: +raw.cy,
          sheet: raw.sheet || 0,
          loop: raw.loop.map(pt => [+pt[0], +pt[1]]),
          cut: { ...defaultCut(), on: true, ...(raw.cut || {}) }, fixed: raw.fixed || null,
        });
      } else {
        if (!/^data:image\//.test(raw.src)) throw new Error();
        const id = raw.id || newId();
        const m = /^o(\d+)$/.exec(id); if (m) nextId = Math.max(nextId, +m[1] + 1);
        const im = await loadImage(raw.src);
        n.push({
          ...raw,
          id,
          type: 'image',
          sheet: raw.sheet || 0,
          on: raw.on || null, back: raw.back || null,
          shade: { dotStep: 0.5, dotMs: 12, ...(raw.shade || {}) },
          detail: { ...defaultDetail(), ...(raw.detail || {}) },
          ring: { ...defaultRing(), ...(raw.ring || {}) },
          cut: { ...defaultCut(), ...(raw.cut || {}) },
          ...im,
        });
      }
    }
    pushUndo();
    objs = n;
    curSheet = 0;
    sheetCount = Math.max(1, parsed.sheetCount || 1, maxUsedSheet() + 1);
    if (parsed.board) { board = { ...defaultBoard(), ...parsed.board }; saveCfg(); }
    if (parsed.wood && WOOD_LIST.some(w => w.id === parsed.wood)) {
      cfg.wood = parsed.wood;
      $('woodType').value = cfg.wood;
      $('pvWoodType').value = cfg.wood;
      saveCfg();
    }
    preparedJob = null; preparedTp = null; jobStale = false;
    pvRenderer.reset();
    sel = sheetObjs(0)[0] || objs[0] || null;
    if (sel) curSheet = sel.sheet || 0;
  } catch {
    throw new Error('Ese archivo no es un proyecto válido');
  } finally {
    e.target.value = '';
  }
  resetBedCam();
  setTab('prepare');
  refresh();
});

const st = $('stage');
st.ondragover = e => { e.preventDefault(); st.classList.add('drop'); };
st.ondragleave = () => { st.classList.remove('drop'); };
st.ondrop = e => { e.preventDefault(); st.classList.remove('drop'); addFiles([...e.dataTransfer.files]); };

// Selector de estilo de madera (sincronizado entre Preparar y Vista previa)
for (const selId of ['woodType', 'pvWoodType']) {
  const el = $(selId);
  el.replaceChildren(...WOOD_LIST.map(w => new Option(w.name, w.id)));
  el.value = cfg.wood;
  el.onchange = () => {
    cfg.wood = el.value;
    $('woodType').value = cfg.wood;
    $('pvWoodType').value = cfg.wood;
    saveCfg();
    pvRenderer.reset();
    sheetObjs(curSheet).forEach(preview);
    syncBoardUI();
    renderWoodDiagUI();
    draw();
    if (activeTab === 'preview') { updatePreviewUI(); drawPreview(); }
  };
}

for (const k of ['watt', 'sMax', 'bedW', 'bedH', 'fp', 'air']) {
  const i = $(k);
  if (k === 'air') i.checked = cfg[k]; else i.value = cfg[k];
  i.onchange = () => {
    const prevWatt = cfg.watt;
    if (k === 'air') cfg[k] = i.checked;
    else if (k === 'watt') cfg[k] = i.value;
    else { if (i.value !== '') cfg[k] = Math.min(+i.max, Math.max(+i.min, +i.value)); i.value = cfg[k]; }
    if (k === 'fp') $('fpObj').value = cfg.fp;
    if (k === 'watt' && cfg.watt !== prevWatt && objs.length) {
      const [, p, s, iv] = ENGRAVE[cfg.watt][1], c = CUT[cfg.watt][0];
      pushUndo();
      for (const o of objs) {
        if (o.type === 'panel' && !o.fixed && c) {
          o.cut = { ...o.cut, power: c[1], speed: c[2], passes: c[3] };
        } else if (o.type === 'image') {
          o.outline = { ...o.outline, power: p };
          o.shade = { ...o.shade, pMax: p, speed: s, interval: iv };
          o.detail = { ...o.detail, power: p };
          if (c) o.cut = { ...o.cut, power: c[1], speed: c[2], passes: c[3] };
        }
      }
      invalidateJob();
      refresh();
      toast(`Ajustes de las piezas actualizados para láser de ${cfg.watt.replace('.', ',')} W`);
    }
    saveCfg();
    presets();
    if (k === 'watt') { pvRenderer.reset(); later(); renderWoodDiagUI(); }
    if (k === 'bedW' || k === 'bedH' || k === 'air' || k === 'sMax') invalidateJob();
    syncBoardUI();
    draw();
    if (activeTab === 'preview') drawPreview();
  };
}
$('fpObj').value = cfg.fp;
$('fpObj').onchange = $('fpObj').oninput = () => {
  if ($('fpObj').value === '') return;
  cfg.fp = Math.min(+$('fpObj').max, Math.max(+$('fpObj').min, +$('fpObj').value));
  $('fp').value = cfg.fp;
  saveCfg();
};

presets();
syncHistoryButtons();
ui();
sync();
draw();
