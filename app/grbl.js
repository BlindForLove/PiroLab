// Comunicación con GRBL. No depende del navegador: recibe un "transporte"
// { write(Uint8Array), close(), onData, onClose }.
const RX = 120; // búfer de recepción de GRBL (128) con margen
const enc = new TextEncoder();

export const ERRORS = {
  1: 'comando no válido', 2: 'número no válido', 5: 'el homing está desactivado en la máquina ($22=0)',
  8: 'la máquina no está en reposo', 9: 'la máquina está bloqueada: haz homing o desbloquea',
  15: 'el movimiento se sale del área', 20: 'comando G-code no soportado', 22: 'falta la velocidad',
};
export const ALARMS = {
  1: 'ha tocado un final de carrera', 2: 'el movimiento se sale del área', 3: 'se paró en pleno movimiento, posición perdida',
  6: 'homing interrumpido', 7: 'homing interrumpido por la tapa', 8: 'homing: no se libera el final de carrera', 9: 'homing: no encuentra el final de carrera',
};

export class Grbl {
  constructor(transport, on = {}) {
    this.t = transport; this.on = on;
    this.buf = ''; this.dec = new TextDecoder();
    this.queue = []; this.sent = []; this.used = 0;
    this.job = null; this.settings = {}; this.wco = [0, 0];
    this.status = { state: '?', x: 0, y: 0, fs: [0, 0], ov: [100, 100, 100] };
    this.ov = { feed: 100, rapid: 100, power: 100 };
    this.wantOv = { feed: 100, power: 100 };
    this._ovT = null;
    this.homed = false; this.closed = false;
    transport.onData = d => this._data(d);
    transport.onClose = () => this._closed();
  }

  async start() {
    await new Promise(r => setTimeout(r, 1800)); // la placa puede reiniciarse al abrir el puerto
    if (this.closed) throw new Error('El puerto se ha cerrado');
    this.poll = setInterval(() => this.rt('?'), 250);
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('La máquina no responde. ¿Está encendida y es el puerto correcto?')), 5000); });
    try { await Promise.race([this.cmd('$$'), late]); } finally { clearTimeout(timer); }
  }

  rt(c) {
    if (this.closed) return;
    this.t.write(typeof c === 'number' ? Uint8Array.of(c) : c instanceof Uint8Array ? c : enc.encode(c));
  }

  // Ajuste en vivo (10..200 %) de velocidad ('feed') o potencia ('power') en pleno trabajo.
  // GRBL 1.1 usa banderas de un bit por ciclo: se envían espaciadas para no perder pulsos.
  setOverride(kind, pct) {
    const v = Math.max(10, Math.min(200, Math.round(pct)));
    if (kind !== 'feed' && kind !== 'power') return v;
    this.wantOv[kind] = v;
    this._kickOv();
    return v;
  }
  resetOverrides() {
    this.wantOv.feed = 100; this.wantOv.power = 100;
    this._kickOv();
  }
  _kickOv() {
    if (this.closed || this._ovT) return;
    const step = () => {
      this._ovT = null;
      if (this.closed) return;
      const bytes = [];
      const one = (k, rst, p10, m10, p1, m1) => {
        const w = this.wantOv[k], c = this.ov[k];
        if (w === c) return;
        if (w === 100) { bytes.push(rst); this.ov[k] = 100; return; }
        const d = w - c;
        if (d >= 10) { bytes.push(p10); this.ov[k] = Math.min(200, c + 10); }
        else if (d <= -10) { bytes.push(m10); this.ov[k] = Math.max(10, c - 10); }
        else if (d > 0) { bytes.push(p1); this.ov[k] = Math.min(200, c + 1); }
        else { bytes.push(m1); this.ov[k] = Math.max(10, c - 1); }
      };
      one('feed', 0x90, 0x91, 0x92, 0x93, 0x94);
      one('power', 0x99, 0x9a, 0x9b, 0x9c, 0x9d);
      if (bytes.length) this.rt(Uint8Array.from(bytes));
      if (this.ov.feed !== this.wantOv.feed || this.ov.power !== this.wantOv.power) {
        this._ovT = setTimeout(step, 35);
      }
    };
    step();
  }

  // Envía una línea y espera su "ok"
  cmd(line) {
    if (this.job) return Promise.reject(new Error('Hay un trabajo en marcha'));
    if (this.closed) return Promise.reject(new Error('Sin conexión'));
    return new Promise((ok, no) => { this.queue.push({ line, ok, no }); this._pump(); });
  }

  async home() {
    this.homed = false;
    await this.cmd('$H');
    this.homed = true; this.manual = false;
  }
  // Para máquinas sin homing: la posición actual pasa a ser 0,0
  async originHere() {
    await this.cmd('G92 X0 Y0');
    this.homed = this.manual = true;
  }

  jog(dx, dy, f) { return this.cmd(`$J=G91 G21 X${dx} Y${dy} F${f}`); }
  goTo(x, y, f) { return this.cmd(`$J=G90 G21 X${x.toFixed(3)} Y${y.toFixed(3)} F${f}`); }

  // Ejecuta un trabajo completo; se resuelve cuando la máquina termina de moverse.
  run(lines) {
    if (this.job || this.queue.length || this.sent.length) return Promise.reject(new Error('La máquina está ocupada'));
    if (this.closed) return Promise.reject(new Error('Sin conexión'));
    this._kickOv();
    return new Promise((ok, no) => {
      this.job = { lines, i: 0, acked: 0, ok, no, t0: Date.now() };
      this._pump();
    });
  }

  pause() { this.rt('!'); }
  resume() { this.rt('~'); }

  // Parada: frena y reinicia. Si la máquina no está en modo láser, "!" no apaga
  // el haz, así que se reinicia de inmediato aunque se pierda la posición.
  async stop() {
    this._abort(new Error('Trabajo detenido'));
    if (this.settings[32] === 1) {
      this.rt('!');
      await new Promise(r => setTimeout(r, 400));
    } else this.homed = false;
    if (this.manual) this.homed = false; // el reinicio borra el origen manual
    this.ov = { feed: 100, rapid: 100, power: 100 };
    clearTimeout(this._ovT); this._ovT = null;
    this.rt(0x18);
  }

  close() { this._closed(); return this.t.close(); }

  _abort(err) {
    const j = this.job, pend = [...this.sent, ...this.queue];
    this.job = null; this.queue = []; this.sent = []; this.used = 0;
    for (const p of pend) p.no?.(err);
    j?.no(err);
  }

  _closed() {
    if (this.closed) return;
    this.closed = true; clearInterval(this.poll); clearTimeout(this._ovT); this._ovT = null;
    this._abort(new Error('Se ha perdido la conexión con la máquina'));
    this.on.close?.();
  }

  _pump() {
    for (;;) {
      let it, fromJob = false;
      if (this.queue.length) it = this.queue[0];
      else if (this.job && this.job.i < this.job.lines.length) { it = { line: this.job.lines[this.job.i], job: true }; fromJob = true; }
      else return;
      const len = it.line.length + 1;
      // Los comandos "$" escriben en EEPROM: se envían de uno en uno
      if (this.sent.length && (this.used + len > RX || it.line[0] === '$')) return;
      if (fromJob) this.job.i++; else this.queue.shift();
      it.len = len; this.used += len; this.sent.push(it);
      this.t.write(enc.encode(it.line + '\n'));
    }
  }

  _data(d) {
    this.buf += this.dec.decode(d, { stream: true });
    const l = this.buf.split(/\r?\n/); this.buf = l.pop();
    for (const s of l) if (s.trim()) this._line(s.trim());
  }

  _line(s) {
    if (s === 'ok' || s.startsWith('error:')) return this._ack(s);
    if (s[0] === '<') return this._status(s);
    this.on.log?.(s);
    let m;
    if ((m = /^\$(\d+)=([-\d.]+)/.exec(s))) this.settings[m[1]] = +m[2];
    else if ((m = /^ALARM:(\d+)/.exec(s))) {
      this.homed = false;
      this._abort(new Error(`Alarma ${m[1]}: ${ALARMS[m[1]] || 'consulta el manual'}`));
      this.on.alarm?.(+m[1]);
    } else if (/^Grbl /i.test(s)) {
      this.ov = { feed: 100, rapid: 100, power: 100 };
      if (this.job || this.sent.length || this.queue.length) {
        // Reinicio inesperado: lo que hubiera en el búfer se ha perdido
        this.homed = false;
        this._abort(new Error('La máquina se ha reiniciado'));
      }
    }
  }

  _ack(s) {
    const it = this.sent.shift();
    if (!it) return;
    this.used -= it.len;
    if (s !== 'ok') {
      const n = s.slice(6), err = new Error(`Error ${n}: ${ERRORS[n] || 'consulta el manual'} (${it.line})`);
      this.on.log?.(err.message);
      if (it.job) { this.stop(); this.on.jobError?.(err); return; }
      it.no(err);
    } else if (it.job) {
      this.job.acked++;
      this.on.progress?.(this.job.acked / this.job.lines.length);
      if (this.job.acked === this.job.lines.length) this.job.doneAt = Date.now();
    } else it.ok();
    this._pump();
  }

  _status(s) {
    const f = s.slice(1, -1).split('|'), st = this.status;
    st.state = f[0];
    let mpos, wpos;
    for (const p of f.slice(1)) {
      const [k, v] = p.split(':');
      if (k === 'WCO') this.wco = v.split(',').map(Number);
      if (k === 'MPos') mpos = v.split(',').map(Number);
      if (k === 'WPos') wpos = v.split(',').map(Number);
      if (k === 'FS') st.fs = v.split(',').map(Number);
      if (k === 'Ov') {
        const ov = v.split(',').map(Number);
        if (ov.length >= 3) {
          st.ov = ov;
          if (!this._ovT) {
            this.ov.feed = ov[0]; this.ov.rapid = ov[1]; this.ov.power = ov[2];
            if (ov[0] !== this.wantOv.feed || ov[2] !== this.wantOv.power) this._kickOv();
          }
        }
      }
    }
    if (wpos) [st.x, st.y] = wpos;
    else if (mpos) { st.x = mpos[0] - this.wco[0]; st.y = mpos[1] - this.wco[1]; }
    this.on.status?.(st);
    // Margen para no confundir un estado previo al último movimiento con el final
    const j = this.job;
    if (j?.doneAt && Date.now() - j.doneAt > 300 && st.state === 'Idle') { this.job = null; j.ok(); }
  }
}

// ---------- Puerto USB real (Chrome / Edge) ----------
export async function openSerial(port) {
  await port.open({ baudRate: 115200, bufferSize: 65536 });
  // DTR y RTS a la vez: arranque normal en placas ESP32 con CH340
  try { await port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { /* no todos los drivers */ }
  const w = port.writable.getWriter(), r = port.readable.getReader();
  const t = {
    write: d => { w.write(d).catch(() => t.onClose?.()); },
    async close() {
      try { await r.cancel(); } catch {}
      try { await w.close(); } catch {}
      try { r.releaseLock(); w.releaseLock(); await port.close(); } catch {}
    },
  };
  (async () => {
    try { for (;;) { const { value, done } = await r.read(); if (done) break; t.onData?.(value); } } catch {}
    t.onClose?.();
  })();
  return t;
}

// ---------- Máquina simulada ----------
export function simulator({ speedup = 1 } = {}) {
  let x = 0, y = 0, busy = false, rx = [], cur = '', hold = false, alarm = true, dead = false, f = 1000, sp = 0, ovF = 100, ovS = 100, rel = false, g0 = true, rxBytes = 0;
  const say = s => setTimeout(() => !dead && t.onData?.(enc.encode(s + '\r\n')), 0);
  const step = async () => {
    if (busy) return; busy = true;
    while (rx.length && !dead) {
      const gen = t.gen;
      if (hold) { await new Promise(r => setTimeout(r, 20)); continue; }
      const l = rx[0]; let res = 'ok', wait = 0;
      if (l === '$$') { say('$22=1'); say('$30=1000'); say('$32=1'); say('$130=200.000'); say('$131=150.000'); }
      else if (l === '$H') { wait = 800; alarm = false; x = y = 0; }
      else if (l === '$X') alarm = false;
      else if (alarm) res = 'error:9';
      else {
        const jog = l.startsWith('$J='), s = jog ? l.slice(3) : l;
        t.log?.push(l);
        const r0 = rel; if (/G91/.test(s)) rel = true; if (/G90/.test(s)) rel = false;
        if (/G0\b/.test(s)) g0 = true; if (/G1\b/.test(s)) g0 = false;
        if (/M5|M2\b/.test(s)) sp = 0;
        const g = k => { const m = new RegExp(k + '(-?[\\d.]+)').exec(s); return m ? +m[1] : null; };
        const F = g('F') || f; if (!jog) f = F;
        const S = g('S'); if (S !== null) sp = S;
        const X = g('X'), Y = g('Y'), nx = X === null ? x : rel ? x + X : X, ny = Y === null ? y : rel ? y + Y : Y;
        const effF = g0 && !jog ? 7000 : F * (jog ? 1 : ovF / 100);
        if (jog && (nx < -0.001 || ny < -0.001 || nx > 200.001 || ny > 150.001)) res = 'error:15';
        else { wait = Math.hypot(nx - x, ny - y) / effF * 60000; x = nx; y = ny; }
        if (jog) rel = r0;
      }
      owed += wait / speedup;
      if (owed > 8) { await new Promise(r => setTimeout(r, owed)); owed = 0; }
      if (gen !== t.gen) continue;
      rx.shift(); rxBytes -= l.length + 1; say(res);
    }
    busy = false;
  };
  let owed = 0;
  const clampOv = v => Math.max(10, Math.min(200, v));
  const t = {
    gen: 0, log: null, maxRx: 0,
    get overrides() { return { feed: ovF, power: ovS }; },
    write(d) {
      for (const b of d) {
        const c = String.fromCharCode(b);
        if (c === '?') {
          const curF = rx.length && !hold ? Math.round(f * ovF / 100) : 0;
          const curS = rx.length && !hold && !g0 ? Math.min(1000, Math.round(sp * ovS / 100)) : 0;
          say(`<${alarm ? 'Alarm' : hold ? 'Hold:0' : rx.length ? 'Run' : 'Idle'}|MPos:${x.toFixed(3)},${y.toFixed(3)},0.000|FS:${curF},${curS}|Ov:${ovF},100,${ovS}>`);
        }
        else if (c === '!') hold = rx.length > 0;
        else if (c === '~') hold = false;
        else if (b === 0x18) { t.gen++; rx = []; cur = ''; rxBytes = 0; hold = false; ovF = 100; ovS = 100; sp = 0; say("Grbl 1.1f ['$' for help]"); }
        else if (b === 0x90) ovF = 100;
        else if (b === 0x91) ovF = clampOv(ovF + 10);
        else if (b === 0x92) ovF = clampOv(ovF - 10);
        else if (b === 0x93) ovF = clampOv(ovF + 1);
        else if (b === 0x94) ovF = clampOv(ovF - 1);
        else if (b === 0x99) ovS = 100;
        else if (b === 0x9a) ovS = clampOv(ovS + 10);
        else if (b === 0x9b) ovS = clampOv(ovS - 10);
        else if (b === 0x9c) ovS = clampOv(ovS + 1);
        else if (b === 0x9d) ovS = clampOv(ovS - 1);
        else if (b >= 0x80) { /* otros comandos en tiempo real */ }
        else if (c === '\n') { rx.push(cur); cur = ''; rxBytes++; step(); }
        else { cur += c; rxBytes++; }
        t.maxRx = Math.max(t.maxRx, rxBytes);
      }
    },
    async close() { dead = true; },
  };
  return t;
}
