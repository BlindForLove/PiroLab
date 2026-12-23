import { toDark, shade, contours, Job } from './core.js';
import { Grbl, openSerial, simulator } from './grbl.js';
import { ENGRAVE, CUT } from './presets.js';

const $ = id => document.getElementById(id), RAPID = 7000;
const cfg = { watt: '10', bedW: 200, bedH: 150, fp: 1, air: true };
try { Object.assign(cfg, JSON.parse(localStorage.laserCfg || '{}')); } catch {}
let objs = [], sel = null, anchor = [0, 0], g = null, simulated = false, busy = false;
const COL = { outline: '#1787e0', cut: '#e0261b' };

let toastT;
function toast(m) {
  $('toast').textContent = m; $('toast').className = 'on';
  clearTimeout(toastT); toastT = setTimeout(() => { $('toast').className = ''; }, 6000);
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
const r2 = v => Math.round(v * 100) / 100;

// ---------- Piezas ----------
async function loadImage(src) {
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
  return { bmp: o, alpha };
}
const dataUrl = f => new Promise((ok, no) => {
  const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(f);
});

async function addFile(f) {
  const src = await dataUrl(f), im = await loadImage(src), { width: iw, height: ih } = im.bmp;
  const k = Math.min(80 / Math.max(iw, ih), cfg.bedW * 0.9 / iw, cfg.bedH * 0.9 / ih);
  const [, p, s, i] = ENGRAVE[cfg.watt][1], c = CUT[cfg.watt][0]; // contrachapado
  const o = {
    name: f.name, src, ...im, cx: cfg.bedW / 2, cy: cfg.bedH / 2, w: r2(iw * k), h: r2(ih * k), rot: 0, flip: false, lock: true,
    outline: { on: true, kind: 'outer', offset: 0, threshold: 0.15, power: p, speed: 3000, passes: 1 },
    shade: { on: true, mode: 'dither', brightness: 0, contrast: 0, gamma: 1, invert: false, threshold: 0.5, interval: i, speed: s, pMin: 0, pMax: p, passes: 1 },
    cut: { on: false, kind: 'outer', offset: 2, threshold: 0.15, power: 100, speed: c ? c[2] : 100, passes: c ? c[3] : 1 },
  };
  objs.push(o); select(o);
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
// Resultado calculado, reutilizado mientras no cambie nada que le afecte
function cached(o, key, deps, fn) {
  const k = JSON.stringify([o.w, o.h, o.rot, o.flip, deps]), c = o.cache ||= {};
  if (c[key]?.k !== k) c[key] = { k, v: fn() };
  return c[key].v;
}
function levels(o) {
  const { mode, brightness, contrast, gamma, invert, threshold, interval } = o.shade;
  return cached(o, 'shade', [mode, brightness, contrast, gamma, invert, threshold, interval], () => {
    const { d, W, H } = render(o, interval);
    return { W, H, l: shade(toDark(d, { brightness, contrast, gamma, invert }), W, H, mode, threshold) };
  });
}
function lines(o, op) {
  const { kind, offset, threshold } = o[op];
  return cached(o, op, [kind, offset, threshold], () => {
    const b = box(o), mm = Math.max(0.05, Math.max(b.w, b.h) / 1500), { d, W, H } = render(o, mm);
    return contours(d, W, H, mm, { kind, offset, threshold, minArea: kind === 'all' ? 0.1 : 1 });
  });
}

// ---------- Trabajo ----------
function buildJob() {
  if (!objs.length) throw new Error('Añade primero una imagen');
  const j = new Job({ bedW: cfg.bedW, bedH: cfg.bedH, sMax: g?.settings[30] || 1000, rapid: RAPID, air: cfg.air });
  const vec = op => {
    for (const o of objs) if (o[op].on) {
      const b = box(o);
      j.paths(lines(o, op).map(l => l.map(([x, y]) => [b.x + x, b.y + b.h - y])), o[op]);
    }
  };
  vec('outline');
  for (const o of objs) if (o.shade.on) {
    const b = box(o), { l, W, H } = levels(o);
    j.raster(l, W, H, b.x, b.y, b.w, b.h, { ...o.shade, gray: o.shade.mode === 'gray' });
  }
  vec('cut'); // siempre al final: la pieza puede soltarse
  if (!j.bounds) throw new Error('No hay nada que grabar: activa contorno, sombreado o corte');
  if (j.outside()) throw new Error('Hay algo fuera del área de trabajo. Muévelo o hazlo más pequeño');
  return j.finish();
}
const dur = s => {
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
function ready() {
  if (!g) throw new Error('Conecta primero la máquina');
  if (busy) throw new Error('La máquina está trabajando');
  if (!g.homed) throw new Error('Haz primero el homing para que las coordenadas sean fiables');
}

async function execute(ls, eta) {
  busy = true; ui();
  let wake;
  try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  const t0 = Date.now();
  if (eta) { $('bar').hidden = false; $('bar').value = 0; }
  try {
    if (!g) throw new Error('Se ha perdido la conexión con la máquina');
    g.on.progress = p => {
      if (!eta) return;
      $('bar').value = p;
      $('eta').textContent = `${Math.floor(p * 100)} % · lleva ${dur((Date.now() - t0) / 1000)} de unos ${dur(eta)}`;
    };
    await g.run(ls);
    if (eta) toast(`Terminado en ${dur((Date.now() - t0) / 1000)}`);
  } finally {
    busy = false; wake?.release(); $('bar').hidden = true; $('eta').textContent = ''; ui();
  }
}

// ---------- Máquina ----------
function log(s) { const l = $('log'); l.textContent = (l.textContent + s + '\n').slice(-8000); l.scrollTop = 1e6; }

async function connect(transport, isSim) {
  const m = new Grbl(transport, {
    log, status: showStatus,
    jobError: e => setTimeout(() => toast(e.message), 50), // después del aviso genérico de parada
    close: () => {
      if (g !== m) return;
      const was = busy; g = null; ui(); draw();
      if (was) setTimeout(() => toast('Conexión perdida. Si el láser sigue encendido, apaga la máquina.'), 50);
    },
  });
  g = m; simulated = isSim; ui(); $('st').textContent = 'Conectando…';
  try { await m.start(); } catch (e) { m.close(); throw e; }
  if (m.settings[32] === 0) toast('Aviso: la máquina no está en modo láser ($32=0). En pausa el haz podría seguir encendido.');
  const mw = m.settings[130], mh = m.settings[131];
  if (mw && mh && (mw !== cfg.bedW || mh !== cfg.bedH)) log(`La máquina indica un recorrido de ${mw} × ${mh} mm`);
}
const STATES = { Idle: 'Lista', Run: 'Trabajando', Hold: 'En pausa', Jog: 'Moviendo', Alarm: 'Bloqueada', Door: 'Tapa abierta', Home: 'Buscando origen', Check: 'Prueba', Sleep: 'Dormida' };
function showStatus(s) {
  const k = s.state.split(':')[0];
  $('st').textContent = (STATES[k] || k) + (simulated ? ' (simulada)' : '');
  $('xy').textContent = `X ${s.x.toFixed(1)}  Y ${s.y.toFixed(1)}`;
  $('unlock').hidden = k !== 'Alarm';
  $('pause').textContent = k === 'Hold' || k === 'Door' ? 'Seguir' : 'Pausa';
  draw();
}
function ui() {
  $('conn').textContent = g ? 'Desconectar' : 'Conectar por USB'; $('sim').hidden = !!g;
  if (!g) { $('st').textContent = 'Sin conectar'; $('xy').textContent = ''; $('unlock').hidden = true; }
  $('move').disabled = $('frame').disabled = $('run').disabled = $('zero').disabled = !g || busy;
  $('pause').disabled = !g || !busy; $('stop').disabled = !g; $('conn').disabled = busy;
}

$('conn').onclick = guard(async () => {
  if (g) return g.close();
  if (!navigator.serial) throw new Error('Abre el programa en Chrome o Edge para usar el USB');
  let port, t;
  try { port = await navigator.serial.requestPort(); } catch { throw new Error('No has elegido puerto. Si no aparece ninguno, revisa el cable y el driver CH340.'); }
  try { t = await openSerial(port); } catch { throw new Error('No se puede abrir el puerto. Cierra CutLabX u otro programa que lo esté usando.'); }
  await connect(t, false);
});
$('sim').onclick = guard(() => connect(simulator({ speedup: 5 }), true));
$('home').onclick = guard(async () => {
  $('move').disabled = $('run').disabled = $('frame').disabled = true;
  try { await g.home(); } finally { ui(); }
  await new Promise(r => setTimeout(r, 700)); // esperar a leer la posición nueva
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
$('frame').onclick = guard(async () => {
  ready();
  const { x0, y0, x1, y1 } = buildJob().bounds, s = Math.round(cfg.fp / 100 * (g.settings[30] || 1000));
  const p = (x, y) => `X${x.toFixed(2)} Y${y.toFixed(2)}`;
  await execute(['G21', 'G90', 'M5 S0', `G0 ${p(x0, y0)}`, `M3 S${s}`, `G1 F3000 ${p(x1, y0)}`, `G1 ${p(x1, y1)}`, `G1 ${p(x0, y1)}`, `G1 ${p(x0, y0)}`, 'M5 S0']);
});
let pending;
$('run').onclick = guard(() => {
  ready(); pending = buildJob();
  const b = pending.bounds;
  const steps = [['outline', 'contorno'], ['shade', 'sombreado'], ['cut', 'corte']].filter(([k]) => objs.some(o => o[k].on)).map(s => s[1]);
  $('sum').textContent = `Orden: ${steps.join(', ')}. Ocupa ${(b.x1 - b.x0).toFixed(1)} × ${(b.y1 - b.y0).toFixed(1)} mm desde X ${b.x0.toFixed(1)}, Y ${b.y0.toFixed(1)}. Unos ${dur(pending.seconds)}.`;
  $('dlg').showModal();
});
$('no').onclick = () => $('dlg').close();
$('yes').onclick = guard(async () => { $('dlg').close(); ready(); await execute(pending.lines, pending.seconds); });
$('pause').onclick = () => { if (/^(Hold|Door)/.test(g.status.state)) g.resume(); else g.pause(); };
$('stop').onclick = guard(() => g.stop());
$('cmdf').onsubmit = e => { e.preventDefault(); sendCmd(); };
const sendCmd = guard(async () => {
  if (!g) throw new Error('Conecta primero la máquina');
  const c = $('cmd').value.trim(); if (!c) return;
  $('cmd').value = ''; log('> ' + c); await g.cmd(c);
});
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

// ---------- Panel de la pieza ----------
function refresh() { sync(); draw(); later(); }
function select(o) { sel = o; refresh(); }
function sync() {
  $('list').replaceChildren(...objs.map(o => {
    const b = document.createElement('button');
    b.textContent = o.name; b.className = o === sel ? 'on' : ''; b.onclick = () => select(o);
    return b;
  }));
  $('none').hidden = objs.length > 0; $('props').hidden = !sel;
  if (!sel) return;
  const b = box(sel), v = { x: b.x + b.w * anchor[0], y: b.y + b.h * anchor[1], w: sel.w, h: sel.h, rot: sel.rot };
  const active = document.activeElement;
  document.querySelectorAll('[data-g]').forEach(i => {
    if (i.type === 'checkbox') i.checked = sel.lock; else if (i !== active) i.value = r2(v[i.dataset.g]);
  });
  document.querySelectorAll('[data-p]').forEach(i => {
    const [a, k] = i.dataset.p.split('.');
    if (i.type === 'checkbox') i.checked = sel[a][k]; else if (i !== active) i.value = sel[a][k];
  });
  for (const op of ['outline', 'shade', 'cut']) document.querySelector(`[data-p="${op}.on"]`).closest('fieldset').querySelector('.body').hidden = !sel[op].on;
  document.querySelectorAll('[data-if]').forEach(e => { e.hidden = sel.shade.mode !== e.dataset.if; });
}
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
  o.cx = x - b.w * anchor[0] + b.w / 2; o.cy = y - b.h * anchor[1] + b.h / 2;
}
document.querySelectorAll('[data-g]').forEach(i => {
  i.oninput = () => {
    const k = i.dataset.g, v = +i.value, o = sel;
    if (k === 'lock') { o.lock = i.checked; return; }
    if (i.value === '' || !Number.isFinite(v)) return;
    const b = box(o);
    let x = b.x + b.w * anchor[0], y = b.y + b.h * anchor[1];
    if (k === 'x') x = v;
    else if (k === 'y') y = v;
    else if (k === 'rot') o.rot = v % 360;
    else {
      if (v < 1 || v > 1000) return;
      if (o.lock) { const f = v / o[k], q = k === 'w' ? 'h' : 'w'; o[q] = Math.max(1, o[q] * f); }
      o[k] = v;
    }
    placeAnchor(o, x, y); refresh();
  };
  i.onblur = () => setTimeout(sync);
});
document.querySelectorAll('[data-p]').forEach(i => {
  i.oninput = () => {
    const [a, k] = i.dataset.p.split('.');
    if (i.type === 'checkbox') sel[a][k] = i.checked;
    else if (i.tagName === 'SELECT') sel[a][k] = i.value;
    else {
      if (i.value === '') return;
      const v = Math.min(+i.max, Math.max(+i.min, +i.value));
      sel[a][k] = k === 'passes' || k === 'speed' ? Math.round(v) : v;
    }
    refresh();
  };
  i.onblur = () => setTimeout(sync);
});
function presets() {
  for (const [op, T] of [['shade', ENGRAVE], ['cut', CUT]]) {
    const s = document.querySelector(`[data-preset=${op}]`), t = T[cfg.watt];
    s.replaceChildren(new Option(t.length ? 'Elegir ajustes del manual…' : 'El manual no recomienda cortar', ''), ...t.map((r, i) => new Option(r[0], i)));
    s.onchange = () => {
      if (s.value === '') return;
      const [, p, v, x] = t[s.value];
      Object.assign(sel[op], op === 'shade' ? { pMax: p, speed: v, interval: x } : { power: p, speed: v, passes: x });
      s.value = ''; refresh();
    };
  }
}
const act = fn => guard(() => { fn(sel); refresh(); });
$('center').onclick = act(o => { o.cx = cfg.bedW / 2; o.cy = cfg.bedH / 2; });
$('toHead').onclick = act(o => { ready(); placeAnchor(o, g.status.x, g.status.y); });
$('flip').onclick = act(o => { o.flip = !o.flip; });
$('dup').onclick = () => {
  const o = { ...sel, cache: {}, outline: { ...sel.outline }, shade: { ...sel.shade }, cut: { ...sel.cut } };
  o.cx += 5; o.cy -= 5; objs.push(o); select(o);
};
function remove() { objs = objs.filter(o => o !== sel); select(objs.at(-1) || null); }
$('del').onclick = remove;

// ---------- Mesa ----------
const cv = $('bed'), ctx = cv.getContext('2d'), V = { k: 1, x: 0, y: 0 };
let drag = null, timer, raf;
const sx = x => V.x + x * V.k, sy = y => V.y + (cfg.bedH - y) * V.k;
function draw() { raf ||= requestAnimationFrame(() => { raf = 0; paint(); }); }
function later() { clearTimeout(timer); timer = setTimeout(guard(() => { objs.forEach(preview); draw(); }), 180); }

function preview(o) { // lo que se ve es exactamente lo que se va a grabar
  const p = { w: box(o).w, h: box(o).h };
  if (o.shade.on) {
    const L = levels(o);
    if (L !== o.lv) {
      const c = new OffscreenCanvas(L.W, L.H), x = c.getContext('2d'), im = x.createImageData(L.W, L.H);
      for (let i = 0, q = 0; i < L.l.length; i++, q += 4) { im.data[q] = 45; im.data[q + 1] = 26; im.data[q + 2] = 12; im.data[q + 3] = L.l[i]; }
      x.putImageData(im, 0, 0); o.lv = L; o.pic = c;
    }
    p.pic = o.pic;
  }
  for (const op of ['outline', 'cut']) if (o[op].on) {
    const q = p[op] = new Path2D();
    for (const l of lines(o, op)) { l.forEach(([x, y], i) => { if (i) q.lineTo(x, y); else q.moveTo(x, y); }); q.closePath(); }
  }
  o.pv = p;
}

function paint() {
  const D = devicePixelRatio, W = cv.clientWidth, H = cv.clientHeight, w = Math.round(W * D), h = Math.round(H * D);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, W, H);
  V.k = Math.max(0.1, Math.min((W - 70) / cfg.bedW, (H - 90) / cfg.bedH));
  V.x = (W - cfg.bedW * V.k) / 2 + 10; V.y = (H - cfg.bedH * V.k) / 2 - 8;
  ctx.fillStyle = '#e9d3ad'; ctx.fillRect(V.x, V.y, cfg.bedW * V.k, cfg.bedH * V.k);
  ctx.font = '11px "Segoe UI"'; ctx.lineWidth = 1; ctx.fillStyle = '#a3adb5';
  const rule = (n, a, b, label) => {
    ctx.strokeStyle = n % 50 ? '#0000000d' : '#00000026';
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
    if (n % 50 === 0) label();
  };
  for (let x = 0; x <= cfg.bedW; x += 10) rule(x, [sx(x), sy(0)], [sx(x), sy(cfg.bedH)], () => { ctx.textAlign = 'center'; ctx.fillText(x, sx(x), sy(0) + 15); });
  for (let y = 0; y <= cfg.bedH; y += 10) rule(y, [sx(0), sy(y)], [sx(cfg.bedW), sy(y)], () => { ctx.textAlign = 'right'; ctx.fillText(y, sx(0) - 7, sy(y) + 4); });
  for (const o of objs) {
    const b = box(o), p = o.pv;
    if (p) {
      ctx.save(); ctx.translate(sx(b.x), sy(b.y + b.h)); ctx.scale(b.w / p.w * V.k, b.h / p.h * V.k);
      ctx.imageSmoothingQuality = 'high';
      if (p.pic && o.shade.on) ctx.drawImage(p.pic, 0, 0, p.w, p.h);
      for (const op of ['outline', 'cut']) if (p[op] && o[op].on) { ctx.strokeStyle = COL[op]; ctx.lineWidth = 2 / V.k; ctx.stroke(p[op]); }
      ctx.restore();
    }
    if (o === sel) {
      ctx.strokeStyle = '#8a5a00'; ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]); ctx.strokeRect(sx(b.x), sy(b.y + b.h), b.w * V.k, b.h * V.k); ctx.setLineDash([]);
      ctx.fillStyle = '#ffb224';
      for (const [x, y] of corners(b)) { ctx.fillRect(sx(x) - 5, sy(y) - 5, 10, 10); ctx.strokeRect(sx(x) - 5, sy(y) - 5, 10, 10); }
    }
  }
  if (g) {
    const X = sx(g.status.x), Y = sy(g.status.y);
    ctx.strokeStyle = '#c9281d'; ctx.lineWidth = 2; ctx.beginPath();
    ctx.moveTo(X - 11, Y); ctx.lineTo(X + 11, Y); ctx.moveTo(X, Y - 11); ctx.lineTo(X, Y + 11); ctx.stroke();
  }
}
const corners = b => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
const toMm = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left - V.x) / V.k, cfg.bedH - (e.clientY - r.top - V.y) / V.k]; };
const hit = (x, y) => objs.findLast(o => { const b = box(o); return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; });
const corner = (x, y) => sel ? corners(box(sel)).findIndex(([a, b]) => Math.abs(a - x) * V.k < 10 && Math.abs(b - y) * V.k < 10) : -1;

cv.onpointerdown = e => {
  const [x, y] = toMm(e), c = corner(x, y);
  cv.focus(); cv.setPointerCapture(e.pointerId);
  if (c >= 0) { drag = { fix: corners(box(sel))[(c + 2) % 4], right: c === 1 || c === 2, top: c >= 2, w: sel.w, h: sel.h, b: box(sel) }; return; }
  const o = hit(x, y) || null;
  if (o !== sel) select(o);
  if (o) drag = { dx: o.cx - x, dy: o.cy - y };
};
cv.onpointermove = e => {
  const [x, y] = toMm(e);
  if (!drag) {
    const c = corner(x, y);
    cv.style.cursor = c >= 0 ? (c % 2 ? 'nwse-resize' : 'nesw-resize') : hit(x, y) ? 'move' : 'default';
    return;
  }
  if (drag.fix) { // la esquina contraria no se mueve
    const [fx, fy] = drag.fix;
    const kx = Math.max(0, drag.right ? x - fx : fx - x) / drag.b.w, ky = Math.max(0, drag.top ? y - fy : fy - y) / drag.b.h;
    if (sel.lock || sel.rot % 180) { // girada: solo escala uniforme
      const k = Math.max(kx, ky, 1 / drag.w, 1 / drag.h); sel.w = r2(drag.w * k); sel.h = r2(drag.h * k);
    } else { sel.w = Math.max(1, r2(drag.w * kx)); sel.h = Math.max(1, r2(drag.h * ky)); }
    const b = box(sel);
    sel.cx = fx + (drag.right ? b.w : -b.w) / 2; sel.cy = fy + (drag.top ? b.h : -b.h) / 2;
    later();
  } else { // la esquina inferior izquierda se ajusta a décimas
    const b = box(sel);
    sel.cx = Math.round((x + drag.dx - b.w / 2) * 10) / 10 + b.w / 2;
    sel.cy = Math.round((y + drag.dy - b.h / 2) * 10) / 10 + b.h / 2;
  }
  sync(); draw();
};
cv.onpointerup = cv.onpointercancel = () => { drag = null; };
cv.ondblclick = guard(e => { const [x, y] = toMm(e); if (!hit(x, y)) return moveTo(x, y); });
cv.onkeydown = e => {
  if (!sel) return;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key], s = e.shiftKey ? 10 : e.ctrlKey ? 0.1 : 1;
  if (d) { sel.cx += d[0] * s; sel.cy += d[1] * s; e.preventDefault(); sync(); draw(); } else if (e.key === 'Delete') remove();
};
new ResizeObserver(draw).observe($('stage'));

// ---------- Archivos y ajustes ----------
function save(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data])); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const base = () => (objs[0]?.name || 'trabajo').replace(/\.\w+$/, '');
$('add').onclick = () => $('file').click();
$('file').onchange = async e => { await addFiles([...e.target.files]); e.target.value = ''; };
$('nc').onclick = guard(() => save(base() + '.nc', buildJob().lines.join('\n') + '\n'));
$('saveP').onclick = guard(() => {
  if (!objs.length) throw new Error('No hay nada que guardar');
  save(base() + '.laser', JSON.stringify({ v: 1, objs: objs.map(({ bmp, alpha, cache, lv, pic, pv, ...o }) => o) }));
});
$('openP').onclick = () => $('fileP').click();
$('fileP').onchange = guard(async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const n = [];
    for (const o of JSON.parse(await f.text()).objs) {
      if (!/^data:image\//.test(o.src)) throw new Error();
      n.push({ ...o, ...await loadImage(o.src) });
    }
    objs = n;
  } catch { throw new Error('Ese archivo no es un proyecto válido'); } finally { e.target.value = ''; }
  select(objs[0] || null);
});
const st = $('stage');
st.ondragover = e => { e.preventDefault(); st.className = 'drop'; };
st.ondragleave = () => { st.className = ''; };
st.ondrop = e => { e.preventDefault(); st.className = ''; addFiles([...e.dataTransfer.files]); };
for (const k of ['watt', 'bedW', 'bedH', 'fp', 'air']) {
  const i = $(k);
  if (k === 'air') i.checked = cfg[k]; else i.value = cfg[k];
  i.onchange = () => {
    if (k === 'air') cfg[k] = i.checked;
    else if (k === 'watt') cfg[k] = i.value;
    else { if (i.value !== '') cfg[k] = Math.min(+i.max, Math.max(+i.min, +i.value)); i.value = cfg[k]; }
    localStorage.laserCfg = JSON.stringify(cfg); presets(); draw();
  };
}
presets(); ui(); sync(); draw();
