// XenSound Studio — hybrid voice DSP kernel (xs.hybrid@1).
//
// `createHybridKernel` is self-contained: it references nothing outside its own body, so the same
// source runs in the AudioWorklet (embedded with Function.prototype.toString, see engine.mjs) and in
// the host-independent PCM harness (render.mjs) under Node. Neither host may change its behaviour.
//
// Real-time rules (W3C Web Audio §2.1 "rendering thread"): Voice.process allocates nothing, logs
// nothing and assumes no block size. Every buffer is allocated in the constructor. Control-rate work
// (modulation, envelopes, filter coefficients, mip-level choice) runs every CONTROL samples of the
// voice's own clock; values that reach the signal are interpolated linearly per sample between
// control points, so a macro or envelope step never produces a step in the output.
//
// Pitch (decision D-009). f0(t) is the event's nominal frequency, delivered per sample by the
// `frequency` a-rate parameter and never modified. A source sounds f0 · ratio · 2^(cents/1200);
// acoustic offsets (vibrato, unison, the `detune` expression parameter) are separate, labelled terms.
// Oscillator phase is accumulated in binary64 cycles, so it is continuous across any glide or edit.
//
// Modulation precedence (fixed, tested in tests/hybrid.test.mjs):
//   1. base value from the patch;
//   2. + the sum of every route (amount × source value after its polarity mapping), routes in order;
//   3. clamp to the destination's legal range;
//   4. the expression parameters (`detune` cents, `cutoff` cents, `index` factor) apply after the
//      clamp; the filter frequency is then clamped again to [16 Hz, 0.45 fs].
// Phase reset rules: oscillator start phase per slot (reset 0, seeded random, or free = the phase a
// free-running oscillator would have at the event's project onset); LFOs in `voice` mode restart at
// their phase at the musical onset, in `global` mode follow project time (or project beats when
// synced), so a seek reproduces the same LFO phase; sample-and-hold steps are a seeded hash of the
// step index, never a running generator, so any seek yields the same sequence.
export function createHybridKernel() {
  const TWO_PI = 2 * Math.PI;
  const CONTROL = 16;
  const SINE_N = 4096;
  const SINE = new Float64Array(SINE_N + 1);
  for (let i = 0; i <= SINE_N; i++) SINE[i] = Math.sin(TWO_PI * i / SINE_N);
  // Phase in cycles [0, 1). Linear interpolation of a 4096-point table: error below 3e-7 (−130 dB).
  function sine(p) { const x = p * SINE_N, i = x | 0; return SINE[i] + (SINE[i + 1] - SINE[i]) * (x - i); }

  const SOURCES = ['macro1', 'macro2', 'macro3', 'macro4', 'ampEnv', 'filterEnv', 'modEnv', 'lfo1', 'lfo2',
    'sampleHold', 'velocity', 'key', 'random'];
  const BIPOLAR_SOURCES = [false, false, false, false, false, false, false, true, true, true, false, true, true];
  // [name, unit, amount bound, clamp low, clamp high]
  const DESTINATIONS = [
    ['pitch', 'cents', 2400, -Infinity, Infinity], ['a.pitch', 'cents', 2400, -Infinity, Infinity], ['b.pitch', 'cents', 2400, -Infinity, Infinity],
    ['a.level', 'gain', 1, 0, 1], ['b.level', 'gain', 1, 0, 1], ['a.pan', 'pan', 2, -1, 1], ['b.pan', 'pan', 2, -1, 1],
    ['a.position', 'position', 1, 0, 1], ['b.position', 'position', 1, 0, 1], ['a.tilt', 'tilt', 2, -1, 1], ['b.tilt', 'tilt', 2, -1, 1],
    ['a.oddEven', 'balance', 2, -1, 1], ['b.oddEven', 'balance', 2, -1, 1], ['a.morph', 'morph', 1, 0, 1], ['b.morph', 'morph', 1, 0, 1],
    ['a.index', 'factor', 8, 0, 9], ['b.index', 'factor', 8, 0, 9], ['filter.cutoff', 'cents', 9600, -Infinity, Infinity],
    ['filter.resonance', 'normalized', 1, 0, 1], ['drive', 'normalized', 1, 0, 1], ['amp', 'dB', 48, -120, 12],
    ['sub.level', 'gain', 1, 0, 1], ['noise.level', 'gain', 1, 0, 1], ['lfo1.rate', 'octaves', 4, -8, 8], ['lfo2.rate', 'octaves', 4, -8, 8],
    ['sh.rate', 'octaves', 4, -8, 8], ['a.unisonDetune', 'cents', 100, 0, 100], ['b.unisonDetune', 'cents', 100, 0, 100]
  ];
  const D = {}; DESTINATIONS.forEach((d, i) => { D[d[0]] = i; });
  const ND = DESTINATIONS.length;
  const LFO_SHAPES = ['sine', 'triangle', 'saw', 'square', 'ramp'];

  // ---- Envelope law, identical to sound/envelope.mjs (D-017): E(t) = ADS(t) · R(t − r) --------------
  // e = [attack, attackCurve, decay, decayCurve, sustain, release, releaseCurve]
  function shape(u, c) {
    if (!(u > 0)) return 0;
    if (u >= 1) return 1;
    if (c === 0) return u;
    const k = 6 * c;
    return (1 - Math.exp(-k * u)) / (1 - Math.exp(-k));
  }
  function envValue(e, t, rel) {
    if (rel >= 0 && t >= rel + e[5]) return 0;
    let ads;
    if (!(t > 0)) ads = 0;
    else if (t < e[0]) ads = shape(t / e[0], e[1]);
    else if (t - e[0] < e[2]) ads = 1 + (e[4] - 1) * shape((t - e[0]) / e[2], e[3]);
    else ads = e[4];
    if (rel < 0 || t <= rel) return ads;
    return ads * (1 - shape((t - rel) / e[5], e[6]));
  }

  // ---- Deterministic hashing (seeded random values by index) ----------------------------------------
  function hash32(a, b) {
    let h = (a ^ Math.imul(b + 0x9e3779b9 | 0, 0x85ebca6b)) >>> 0;
    h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0; h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0; h ^= h >>> 16;
    return h >>> 0;
  }
  const hashUnit = (a, b) => hash32(a, b) / 2147483648 - 1;   // [-1, 1)

  // ---- Halfband FIR (31 taps, Kaiser β = 8): 2× oversampling for PM feedback and saturation ---------
  // h[0] = 1/2, h[odd] = sinc(n/2)/2 · w(n), h[even ≠ 0] = 0. Group delay 15 samples at the high rate.
  const HB_M = 15, HB = new Float64Array(HB_M + 1);
  {
    const bessel = x => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / 2) / k; s += t * t; } return s; };
    const beta = 8, i0 = bessel(beta);
    let sum = 0;
    for (let n = 0; n <= HB_M; n++) {
      const sinc = n === 0 ? 0.5 : (n % 2 ? Math.sin(Math.PI * n / 2) / (Math.PI * n) : 0);
      const w = bessel(beta * Math.sqrt(1 - (n / HB_M) ** 2)) / i0;
      HB[n] = sinc * w; sum += n === 0 ? HB[n] : 2 * HB[n];
    }
    for (let n = 0; n <= HB_M; n++) HB[n] /= sum;   // unity DC gain
  }
  class Halfband {
    constructor() { this.x = new Float64Array(64); this.p = 0; }
    reset() { this.x.fill(0); this.p = 0; }
    push(v) { this.p = (this.p + 1) & 63; this.x[this.p] = v; }
    // Filtered value centred HB_M samples in the past.
    out() {
      const x = this.x, p = this.p;
      let y = HB[0] * x[(p - HB_M) & 63];
      for (let n = 1; n <= HB_M; n += 2) y += HB[n] * (x[(p - HB_M - n) & 63] + x[(p - HB_M + n) & 63]);
      return y;
    }
  }
  // Interpolator (×2, zero-stuffed then filtered with gain 2) followed by a decimator.
  class Oversampler {
    constructor() { this.up = new Halfband(); this.down = new Halfband(); this.y0 = 0; this.y1 = 0; }
    reset() { this.up.reset(); this.down.reset(); }
    upsample(v) { this.up.push(v); this.y0 = 2 * this.up.out(); this.up.push(0); this.y1 = 2 * this.up.out(); }
    downsample(a, b) { this.down.push(a); this.down.push(b); return this.down.out(); }
  }

  // ---- Wavetable lookup ------------------------------------------------------------------------------
  // A table (tables.mjs buildTable): {data: Float32Array, frames, frameStride, levels: [{harmonics,
  // size, offset}]}; level l holds harmonics 1..H_l = 512 >> l at 8× oversampling with guard samples
  // on both sides. Reads use 4-point third-order Lagrange interpolation (images ∝ (h/N)⁴); the weights
  // are computed once and shared by the two morph frames.
  function tableRead2(data, oA, oB, ff, size, phase) {
    const x = phase * size, i = x | 0, t = x - i;
    const tm1 = t - 1, tm2 = t - 2, tp1 = t + 1;
    const wm = -t * tm1 * tm2 / 6, w0 = tp1 * tm1 * tm2 / 2, w1 = -tp1 * t * tm2 / 2, w2 = tp1 * t * tm1 / 6;
    const a = oA + i;
    const va = wm * data[a - 1] + w0 * data[a] + w1 * data[a + 1] + w2 * data[a + 2];
    if (ff === 0) return va;
    const b = oB + i;
    const vb = wm * data[b - 1] + w0 * data[b] + w1 * data[b + 1] + w2 * data[b + 2];
    return va + (vb - va) * ff;
  }
  // Mip choice for frequency f (Hz): r = harmonics allowed below Nyquist. The richest level with
  // H ≤ r is mixed with the next poorer one by w = clampD((r/H − 1)/0.25): w = 1 when the richest
  // harmonic lies below 0.4 fs, 0 at Nyquist, so nothing ever aliases and the transition is continuous.
  function mipChoice(table, f, sr, out) {
    const r = 0.5 * sr / (f > 1e-9 ? f : 1e-9), levels = table.levels, n = levels.length;
    if (r < 1) { out[0] = n - 1; out[1] = 0; out[2] = 0; return; }   // fundamental above Nyquist: silent
    let l = 0;
    while (l < n - 1 && levels[l].harmonics > r) l++;
    const w = (r / levels[l].harmonics - 1) / 0.25;
    out[0] = l; out[1] = w >= 1 ? 1 : w <= 0 ? 0 : w; out[2] = 1;
  }

  function clampD(v, d) { const lo = DESTINATIONS[d][3], hi = DESTINATIONS[d][4]; return v < lo ? lo : v > hi ? hi : v; }
  function fix(v) { return (v > -1e-20 && v < 1e-20) ? 0 : v; }

  function taper(f, a, b) {
    if (f <= a) return 1;
    if (f >= b) return 0;
    return (1 + Math.cos(Math.PI * (f - a) / (b - a))) / 2;
  }

  // ---- The voice ---------------------------------------------------------------------------------------
  class Voice {
    /**
     * cfg: the compiled patch (definition.mjs compileHybrid) plus the voice's start data.
     * tables: Map tableId -> table. sampleRate: the host's rate.
     */
    constructor(cfg, tables, sampleRate) {
      const sr = this.sr = sampleRate, inv = this.inv = 1 / sampleRate;
      this.cfg = cfg;
      this.cutoffParam = 0; this.indexParam = 1; this.f0Last = cfg.onsetHz;
      this.startFrame = cfg.startFrame;
      this.age = cfg.startAge;                 // seconds since the musical onset at the next sample
      this.declick = cfg.startAge > 0 ? 0 : 1;  // seek entry: 3 ms fade-in instead of a replayed attack
      this.declickStep = 1 / (0.003 * sr);
      this.rel = -1;                            // release age (seconds), −1 while held
      this.sub = 0;                             // position within the control block
      this.seed = cfg.seed >>> 0;
      this.taperA = cfg.taper[0] * sr; this.taperB = cfg.taper[1] * sr;
      this.stereo = !!cfg.stereo;
      this.nanResets = 0;
      // Clock: project beats against voice age (piecewise linear), and project seconds at the onset.
      // A shared tempo table (G-2.3) arrives as Float64Arrays in project seconds with origin = the
      // voice's project onset; an inline clock is already relative to the onset (origin 0).
      const own = a => a instanceof Float64Array ? a : Float64Array.from(a);
      this.clockT = own(cfg.clock.t); this.clockB = own(cfg.clock.b);
      this.clockOrigin = cfg.clock.origin ?? 0;
      this.clockBpm = cfg.clock.bpm; this.clockI = this.clockT.length;   // first lookup searches
      // Sources and destinations.
      this.src = new Float64Array(SOURCES.length);
      this.acc = new Float64Array(ND);
      const R = cfg.routes;
      this.rN = R.src.length;
      this.rSrc = Int32Array.from(R.src); this.rDst = Int32Array.from(R.dst);
      this.rAmt = Float64Array.from(R.amount); this.rPol = Int8Array.from(R.pol);
      this.src[0] = cfg.macros[0]; this.src[1] = cfg.macros[1]; this.src[2] = cfg.macros[2]; this.src[3] = cfg.macros[3];
      this.src[10] = cfg.velocity;
      this.src[12] = hashUnit(this.seed, 0x5eed);
      this.amp = cfg.amp; this.fenv = cfg.fenv; this.menv = cfg.menv;
      // LFOs and sample-and-hold: phase in cycles.
      this.lfo = cfg.lfos.map((l, i) => ({shape: l.shape, rate: l.rate, cpb: l.cpb, global: l.global, phase: 0, fade: l.fade, base: l.phase, rateDst: D['lfo' + (i + 1) + '.rate']}));
      this.sh = {rate: cfg.sh.rate, cpb: cfg.sh.cpb, smooth: cfg.sh.smooth, phase: 0};
      const beat0 = this.beatAt(0), beatNow = this.beatAt(this.age);
      for (const l of this.lfo) {
        if (l.cpb > 0) l.phase = l.base + l.cpb * (l.global ? beatNow : beatNow - beat0);
        else l.phase = l.base + l.rate * (l.global ? cfg.projectSeconds + this.age : this.age);
      }
      this.sh.phase = this.sh.cpb > 0 ? this.sh.cpb * (beatNow - beat0) : this.sh.rate * this.age;
      this.lastBeat = beatNow;
      // Control values (previous / current) for per-sample interpolation.
      this.gainPrev = 0; this.gainNow = 0;
      this.mip = new Float64Array(3);
      this.fbuf = new Float64Array(4096);       // per-sample f0 for the current block (bounded quantum)
      this.slots = cfg.slots.map((s, k) => this.makeSlot(s, k, tables));
      this.subOsc = this.makeSub(cfg.sub, tables);
      this.noise = {level: cfg.noise.level, pink: cfg.noise.pink, x: (this.seed ^ 0xa5a5a5a5) >>> 0 || 1,
        b0: 0, b1: 0, b2: 0, lv0: 0, lv1: 0, sub: 0, lvSub0: 0, lvSub1: 0};
      const F = cfg.filter;
      this.filter = {mode: F.mode, cutoff: F.cutoff, res: F.res, keyTrack: F.keyTrack, ref: F.ref, envAmount: F.envAmount,
        a1: 0, a2: 0, a3: 0, k: 2, s1L: 0, s2L: 0, s1R: 0, s2R: 0};
      this.drive = {amount: cfg.drive.amount, over: cfg.drive.oversample === 2, now: 0, prev: 0, active: false,
        osL: new Oversampler(), osR: new Oversampler()};
      this.busL = new Float64Array(4096); this.busR = new Float64Array(4096);
      this.slotL = new Float64Array(4096); this.slotR = new Float64Array(4096);
      this.drive.active = cfg.drive.amount > 0 || this.hasRoute(D.drive);
      // Control values interpolate from the start to the end of each 16-sample block, sample j taking the
      // value at its own time. Initialise the start (the voice's age) and the end of the first block, so
      // envelopes and levels ramp from the first sample.
      this.control(true);
      this.control(false);
    }

    beatAt(voiceAge) {
      const t = this.clockT, b = this.clockB, n = t.length, age = voiceAge + this.clockOrigin;
      if (!n) return voiceAge * this.clockBpm / 60;
      if (age <= t[0]) return b[0] + (age - t[0]) * this.clockBpm / 60;
      let i = this.clockI;
      if (i >= n || t[i] > age) {   // binary search on a jump back (and the first call)
        let lo = 0, hi = n - 1;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m] <= age) lo = m; else hi = m - 1; }
        i = lo;
      }
      while (i + 1 < n && t[i + 1] <= age) i++;
      this.clockI = i;
      if (i + 1 >= n) {
        const slope = n > 1 ? (b[n - 1] - b[n - 2]) / (t[n - 1] - t[n - 2]) : this.clockBpm / 60;
        return b[n - 1] + (age - t[n - 1]) * slope;
      }
      return b[i] + (b[i + 1] - b[i]) * (age - t[i]) / (t[i + 1] - t[i]);
    }

    makeSlot(s, k, tables) {
      const X = 'ab'[k];
      const slot = {mode: s.mode, level: s.level, pan: s.pan, ratio: s.ratio, cents: s.cents, k,
        dLevel: D[X + '.level'], dPan: D[X + '.pan'], dPitch: D[X + '.pitch'], dPosition: D[X + '.position'], dOddEven: D[X + '.oddEven'],
        dTilt: D[X + '.tilt'], dMorph: D[X + '.morph'], dIndex: D[X + '.index'], dDetune: D[X + '.unisonDetune'],
        levelPrev: 0, levelNow: 0, gL0: 0, gR0: 0, gL1: 0, gR1: 0, multPrev: 1, multNow: 1};
      const phase0 = m => s.phaseMode === 0 ? 0 : s.phaseMode === 1 ? (hash32(this.seed, 977 * (k + 1) + m) / 4294967296)
        : ((s.ratio * this.cfg.onsetHz * this.cfg.projectSeconds) % 1 + 1) % 1;
      if (s.mode === 1) {
        const w = s.wt, table = tables.get(w.tableId);
        if (!table) throw new Error('XenSound hybrid: wavetable ' + w.tableId + ' is not loaded.');
        const U = w.unison;
        slot.table = table; slot.position = w.position; slot.tilt = w.tilt; slot.oddEven = w.oddEven;
        slot.unison = U; slot.detune = w.detune; slot.width = w.width;
        slot.phase = new Float64Array(U); slot.mMult = new Float64Array(U); slot.mL = new Float64Array(U); slot.mR = new Float64Array(U);
        for (let m = 0; m < U; m++) {
          slot.phase[m] = phase0(m);
          const spread = U === 1 ? 0 : m / (U - 1) * 2 - 1;
          const pan = Math.max(-1, Math.min(1, spread * w.width));
          const a = (pan + 1) * Math.PI / 4, norm = 1 / Math.sqrt(U);
          slot.mL[m] = Math.cos(a) * Math.SQRT2 * norm; slot.mR[m] = Math.sin(a) * Math.SQRT2 * norm;
        }
        slot.posPrev = w.position; slot.posNow = w.position;
        slot.oePrev = w.oddEven; slot.oeNow = w.oddEven;
        slot.lvl = 0; slot.w = 1; slot.ok = 1;
        slot.tiltG = 1; slot.tiltA = 0; slot.tL = 0; slot.tR = 0;
      } else if (s.mode === 2) {
        const a = s.add, n = a.n;
        slot.n = n; slot.morph = a.morph; slot.tilt = a.tilt ?? 0;
        slot.ra = Float64Array.from(a.ra); slot.aa = Float64Array.from(a.aa); slot.rb = Float64Array.from(a.rb); slot.ab = Float64Array.from(a.ab);
        slot.phase = Float64Array.from(a.pa, p => (((p / TWO_PI) % 1) + 1) % 1);
        if (s.phaseMode !== 0) for (let i = 0; i < n; i++) slot.phase[i] = (slot.phase[i] + phase0(i)) % 1;
        slot.decayK = Float64Array.from(a.da, d => d > 0 ? Math.exp(-1 / (d * this.sr)) : 1);
        slot.lv = Float64Array.from(a.da, d => d > 0 ? Math.exp(-this.age / d) : 1);
        slot.ratioNow = new Float64Array(n); slot.ampPrev = new Float64Array(n); slot.ampNow = new Float64Array(n);
      } else if (s.mode === 3) {
        const p = s.pm, n = p.ops.length;
        slot.n = n; slot.over = p.oversample === 2 ? 2 : 1;
        slot.ops = p.ops.map((o, i) => ({ratio: o.ratio, offset: o.offsetHz ?? 0, tau: o.tau ?? 0, level: o.level, index: o.index, feedback: o.feedback,
          env: o.env, carrier: o.carrier, phase: phase0(i), y1: 0, y2: 0, envPrev: 0, envNow: 0, gPrev: 0, gNow: 0}));
        slot.matrix = p.matrix; slot.order = Int32Array.from(p.order);
        slot.outs = new Float64Array(n);
        slot.idxPrev = 1; slot.idxNow = 1;
        slot.dec = new Halfband();
      } else if (s.mode === 4) {
        // Sample source: the voice's zone (definition.mjs voiceConfig) read at f0 · mult / referenceHz.
        const z = this.cfg.sample, t = z && tables.get(z.id);
        if (!t) throw new Error('XenSound hybrid: sample ' + (z ? z.id : '(no zone)') + ' is not loaded.');
        slot.data = t.data; slot.step = t.rate / (z.referenceHz * this.sr); slot.gain = z.gain;
        slot.loop = !!z.loop; slot.ls = z.loop ? z.loop[0] : 0; slot.le = z.loop ? z.loop[1] : 0;
        // A voice entered by a seek starts where an uninterrupted note at the onset pitch would be.
        let pos = this.age * this.cfg.onsetHz * s.ratio * Math.pow(2, s.cents / 1200) * t.rate / z.referenceHz;
        if (slot.loop && pos >= slot.le) pos = slot.ls + (pos - slot.le) % (slot.le - slot.ls);
        slot.pos = pos;
      }
      return slot;
    }

    makeSub(sub, tables) {
      if (!(sub.level > 0) && !this.hasRoute(D['sub.level'])) return null;
      const table = tables.get('classic');
      if (!table) throw new Error('XenSound hybrid: the classic table is not loaded (needed by the sub oscillator).');
      return {table, div: sub.div, frame: sub.frame, level: sub.level, phase: 0, prev: 0, now: 0, lvl: 0, w: 1, ok: 1};
    }

    hasRoute(dst) { for (let i = 0; i < this.rN; i++) if (this.rDst[i] === dst) return true; return false; }

    // ---- Control-rate update at the end of the coming control block ----------------------------------
    control(initial) {
      const cfg = this.cfg, sr = this.sr, dt = CONTROL / sr;
      const t = initial ? this.age : this.age + dt;
      const src = this.src, acc = this.acc;
      // Envelopes.
      src[4] = envValue(this.amp, t, this.rel);
      src[5] = envValue(this.fenv, t, this.rel);
      src[6] = envValue(this.menv, t, this.rel);
      // LFOs (advance by the modulated rate; the rate route uses last block's accumulation).
      const beat = this.beatAt(t), dBeat = initial ? 0 : beat - this.lastBeat;
      this.lastBeat = beat;
      for (let i = 0; i < 2; i++) {
        const l = this.lfo[i], mult = Math.pow(2, acc[l.rateDst]);
        if (!initial) l.phase += l.cpb > 0 ? l.cpb * mult * dBeat : l.rate * mult * dt;
        const p = l.phase - Math.floor(l.phase);
        let v;
        switch (l.shape) {
          case 0: v = sine(p); break;
          case 1: v = p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4; break;
          case 2: v = 2 * p - 1; break;
          case 3: v = p < 0.5 ? 1 : -1; break;
          default: v = 1 - 2 * p;
        }
        src[7 + i] = l.fade > 0 && t < l.fade ? v * t / l.fade : v;
      }
      {
        const h = this.sh, mult = Math.pow(2, acc[D['sh.rate']]);
        if (!initial) h.phase += h.cpb > 0 ? h.cpb * mult * dBeat : h.rate * mult * dt;
        const n = Math.floor(h.phase), f = h.phase - n, cur = hashUnit(this.seed ^ 0x51ab, n);
        src[9] = h.smooth > 0 && f < h.smooth ? hashUnit(this.seed ^ 0x51ab, n - 1) + (cur - hashUnit(this.seed ^ 0x51ab, n - 1)) * f / h.smooth : cur;
      }
      const f0 = this.f0Last;
      const key = Math.log2(f0 / 220) / 5;
      src[11] = key > 1 ? 1 : key < -1 ? -1 : key;
      // Routes.
      acc.fill(0);
      for (let r = 0; r < this.rN; r++) {
        const s = this.rSrc[r], pol = this.rPol[r];
        let v = src[s];
        if (pol === 1 && !BIPOLAR_SOURCES[s]) v = 2 * v - 1;
        else if (pol === 2 && BIPOLAR_SOURCES[s]) v = (v + 1) / 2;
        acc[this.rDst[r]] += this.rAmt[r] * v;
      }
      // Slots.
      const pitchAll = acc[0];
      for (let k = 0; k < 2; k++) {
        const s = this.slots[k];
        if (s.mode === 0) continue;
        s.levelPrev = s.levelNow; s.levelNow = clampD(s.level + acc[s.dLevel], s.dLevel);
        const pan = clampD(s.pan + acc[s.dPan], s.dPan), a = (pan + 1) * Math.PI / 4;
        s.gL0 = initial ? Math.cos(a) * Math.SQRT2 * s.levelNow : s.gL1; s.gR0 = initial ? Math.sin(a) * Math.SQRT2 * s.levelNow : s.gR1;
        s.gL1 = Math.cos(a) * Math.SQRT2 * s.levelNow; s.gR1 = Math.sin(a) * Math.SQRT2 * s.levelNow;
        s.multPrev = initial ? 0 : s.multNow;
        s.multNow = s.ratio * Math.pow(2, (s.cents + pitchAll + acc[s.dPitch]) / 1200);
        if (initial) s.multPrev = s.multNow;
        if (s.mode === 1) {
          s.posPrev = initial ? 0 : s.posNow;
          s.posNow = clampD(s.position + acc[s.dPosition], s.dPosition);
          if (initial) s.posPrev = s.posNow;
          s.oePrev = initial ? 0 : s.oeNow;
          s.oeNow = clampD(s.oddEven + acc[s.dOddEven], s.dOddEven);
          if (initial) s.oePrev = s.oeNow;
          const det = clampD(s.detune + acc[s.dDetune], s.dDetune);
          for (let m = 0; m < s.unison; m++) {
            const spread = s.unison === 1 ? 0 : m / (s.unison - 1) * 2 - 1;
            s.mMult[m] = Math.pow(2, spread * det / 1200);
          }
          const fMax = f0 * s.multNow * (s.unison > 1 ? Math.pow(2, det / 1200) : 1) ;
          mipChoice(s.table, fMax, sr, this.mip);
          s.lvl = this.mip[0]; s.w = this.mip[1]; s.ok = this.mip[2] * taper(f0 * s.multNow, this.taperA, this.taperB);
          // Harmonic tilt: one-pole high shelf at 2 · f, ±18 dB above the corner.
          const tilt = clampD(s.tilt + acc[s.dTilt], s.dTilt);
          s.tiltG = Math.pow(10, 18 * tilt / 20) - 1;
          const fc = Math.min(0.45 * sr, 2 * f0 * s.multNow), g = Math.tan(Math.PI * fc / sr);
          s.tiltA = g / (1 + g);
        } else if (s.mode === 2) {
          const morph = clampD(s.morph + acc[s.dMorph], s.dMorph), base = f0 * s.multNow;
          // Harmonic tilt, the wavetable law evaluated per partial: |1 + G · H(r)| with the one-pole
          // high-pass H(r) = (j r/2)/(1 + j r/2) (corner at twice the source pitch), G = 10^(18·tilt/20) − 1.
          const tilt = clampD(s.tilt + acc[s.dTilt], s.dTilt), G = tilt === 0 ? 0 : Math.pow(10, 18 * tilt / 20) - 1;
          for (let i = 0; i < s.n; i++) {
            const ratio = morph === 0 ? s.ra[i] : morph === 1 ? s.rb[i] : s.ra[i] * Math.pow(s.rb[i] / s.ra[i], morph);
            s.ratioNow[i] = ratio;
            s.ampPrev[i] = s.ampNow[i];
            let g = 1;
            if (G !== 0) { const x = ratio / 2, x2 = x * x, re = 1 + G * x2 / (1 + x2), im = G * x / (1 + x2); g = Math.sqrt(re * re + im * im); }
            s.ampNow[i] = g * (s.aa[i] + (s.ab[i] - s.aa[i]) * morph) * taper(base * ratio, this.taperA, this.taperB);
            if (initial) s.ampPrev[i] = s.ampNow[i];
          }
        } else if (s.mode === 3) {
          s.idxPrev = s.idxNow; s.idxNow = clampD(1 + acc[s.dIndex], s.dIndex);
          if (initial) s.idxPrev = s.idxNow;
          const base = f0 * s.multNow;
          for (let i = 0; i < s.n; i++) {
            const o = s.ops[i];
            o.envPrev = o.envNow; o.envNow = envValue(o.env, t, this.rel) * (o.tau > 0 ? Math.exp(-t / o.tau) : 1);
            o.gPrev = o.gNow; o.gNow = o.carrier ? o.level * taper(base * o.ratio, this.taperA, this.taperB) : 0;
            if (initial) { o.envPrev = o.envNow; o.gPrev = o.gNow; }
          }
        }
      }
      const sub = this.subOsc;
      if (sub) {
        sub.prev = initial ? 0 : sub.now;
        sub.now = clampD(sub.level + acc[D['sub.level']], D['sub.level']);
        if (initial) sub.prev = sub.now;
        const f = f0 / sub.div;
        mipChoice(sub.table, f, sr, this.mip);
        sub.lvl = this.mip[0]; sub.w = this.mip[1]; sub.ok = this.mip[2] * taper(f, this.taperA, this.taperB);
      }
      const nz = this.noise;
      nz.lv0 = initial ? 0 : nz.lv1; nz.lv1 = clampD(nz.level + acc[D['noise.level']], D['noise.level']);
      if (initial) nz.lv0 = nz.lv1;
      // Filter (coefficients per control block; cutoff key-tracked to the actual f0 in Hz).
      const F = this.filter;
      if (F.mode !== 0) {
        const cents = F.envAmount * src[5] + acc[D['filter.cutoff']] + this.cutoffParam;
        let fc = F.cutoff * Math.pow(f0 / F.ref, F.keyTrack) * Math.pow(2, cents / 1200);
        fc = fc < 16 ? 16 : fc > 0.45 * sr ? 0.45 * sr : fc;
        const res = clampD(F.res + acc[D['filter.resonance']], D['filter.resonance']);
        const g = Math.tan(Math.PI * fc / sr), kk = 2 * (1 - 0.97 * res);
        F.k = kk; F.a1 = 1 / (1 + g * (g + kk)); F.a2 = g * F.a1; F.a3 = g * F.a2;
      }
      const Dr = this.drive;
      Dr.prev = initial ? 0 : Dr.now; Dr.now = clampD(Dr.amount + acc[D.drive], D.drive);
      if (initial) Dr.prev = Dr.now;
      // VCA: amp envelope × dynamic × output level × amp route (dB).
      this.gainPrev = initial ? 0 : this.gainNow;
      const ampDb = clampD(acc[D.amp], D.amp);
      this.gainNow = src[4] * cfg.gain * (ampDb === 0 ? 1 : Math.pow(10, ampDb / 20));
      if (initial) this.gainPrev = this.gainNow;
      // Denormal and NaN protection of recursive states.
      F.s1L = fix(F.s1L); F.s2L = fix(F.s2L); F.s1R = fix(F.s1R); F.s2R = fix(F.s2R);
      if (!Number.isFinite(F.s1L + F.s2L + F.s1R + F.s2R)) { F.s1L = F.s2L = F.s1R = F.s2R = 0; this.nanResets++; }
      for (let k = 0; k < 2; k++) {
        const s = this.slots[k];
        if (s.mode === 1) { s.tL = fix(s.tL); s.tR = fix(s.tR); if (!Number.isFinite(s.tL + s.tR)) { s.tL = s.tR = 0; this.nanResets++; } }
        if (s.mode === 3) for (let q = 0; q < s.n; q++) { const o = s.ops[q]; if (!Number.isFinite(o.y1 + o.y2)) { o.y1 = o.y2 = 0; this.nanResets++; } }
      }
    }

    // ---- Wavetable slot: adds n samples starting at i into slotL/slotR ---------------------------------
    renderWavetable(s, i, n, fb) {
      const table = s.table, data = table.data, levels = table.levels, frames = table.frames, stride = table.frameStride;
      const L0 = levels[s.lvl], L1 = levels[s.lvl + 1 < levels.length ? s.lvl + 1 : s.lvl];
      const w = s.w, ok = s.ok, inv = this.inv, out = this.slotL, outR = this.slotR, stereo = this.stereo;
      const posStep = (s.posNow - s.posPrev) / CONTROL, oeStep = (s.oeNow - s.oePrev) / CONTROL;
      const multStep = (s.multNow - s.multPrev) / CONTROL, sub0 = this.sub;
      for (let m = 0; m < s.unison; m++) {
        let p = s.phase[m];
        const mm = s.mMult[m], gl = s.mL[m] * ok, gr = s.mR[m] * ok;
        for (let j = 0; j < n; j++) {
          const c = sub0 + j, pos = s.posPrev + posStep * c, oe = s.oePrev + oeStep * c;
          const fp = pos * (frames - 1), fi = fp | 0, ff = fp - fi, f2 = fi + 1 < frames ? fi + 1 : fi;
          let v = 0;
          const o0 = fi * stride, o1 = f2 * stride;
          if (w > 0) v += w * tableRead2(data, o0 + L0.offset, o1 + L0.offset, ff, L0.size, p);
          if (w < 1) v += (1 - w) * tableRead2(data, o0 + L1.offset, o1 + L1.offset, ff, L1.size, p);
          if (oe !== 0) {
            // Odd/even balance: x(φ) = even + odd, x(φ + ½) = even − odd.
            let q = p + 0.5; if (q >= 1) q -= 1;
            let u = 0;
            if (w > 0) u += w * tableRead2(data, o0 + L0.offset, o1 + L0.offset, ff, L0.size, q);
            if (w < 1) u += (1 - w) * tableRead2(data, o0 + L1.offset, o1 + L1.offset, ff, L1.size, q);
            const ge = oe > 0 ? 1 - oe : 1, go = oe < 0 ? 1 + oe : 1;
            v = ((ge + go) * v + (ge - go) * u) / 2;
          }
          out[i + j] += gl * v;
          if (stereo) outR[i + j] += gr * v;
          p += fb[i + j] * (s.multPrev + multStep * c) * mm * inv;
          if (p >= 1) p -= Math.floor(p);
        }
        s.phase[m] = p;
      }
    }

    renderAdditive(s, i, n, fb) {
      const inv = this.inv, out = this.slotL, multStep = (s.multNow - s.multPrev) / CONTROL, sub0 = this.sub;
      for (let k = 0; k < s.n; k++) {
        const a0 = s.ampPrev[k], aStep = (s.ampNow[k] - a0) / CONTROL, r = s.ratioNow[k], dk = s.decayK[k];
        let p = s.phase[k], lv = s.lv[k];
        if (a0 === 0 && aStep === 0) {
          for (let j = 0; j < n; j++) { p += fb[i + j] * (s.multPrev + multStep * (sub0 + j)) * r * inv; }
          p -= Math.floor(p);
          if (dk !== 1) lv *= Math.pow(dk, n);
        } else {
          for (let j = 0; j < n; j++) {
            const c = sub0 + j;
            out[i + j] += (a0 + aStep * c) * lv * sine(p);
            p += fb[i + j] * (s.multPrev + multStep * c) * r * inv;
            if (p >= 1) p -= Math.floor(p);
            lv *= dk;
          }
        }
        s.phase[k] = p; s.lv[k] = lv;
      }
    }

    // One PM sample at rate `rate` (sr or 2 sr) with nominal f; returns the carrier sum.
    pmTick(s, f, scale, c, rate) {
      const ops = s.ops, order = s.order, matrix = s.matrix, outs = s.outs, inv = 1 / rate;
      let y = 0;
      for (let q = 0; q < order.length; q++) {
        const k = order[q], o = ops[k], mods = matrix[k];
        let arg = o.feedback * (o.y1 + o.y2) / 2;
        for (let m = 0; m < mods.length; m++) { const j = mods[m]; arg += ops[j].index * scale * outs[j]; }
        let p = o.phase + arg / TWO_PI;
        p -= Math.floor(p);
        const v = sine(p) * (o.envPrev + (o.envNow - o.envPrev) * c);
        o.y2 = o.y1; o.y1 = v; outs[k] = v;
        if (o.carrier) y += (o.gPrev + (o.gNow - o.gPrev) * c) * v;
        let ph = o.phase + (f * o.ratio + o.offset) * inv;
        ph -= Math.floor(ph);
        o.phase = ph;
      }
      return y;
    }

    renderPm(s, i, n, fb) {
      const out = this.slotL, multStep = (s.multNow - s.multPrev) / CONTROL, sub0 = this.sub, idxParam = this.indexParam;
      for (let j = 0; j < n; j++) {
        const c = (sub0 + j) / CONTROL, f = fb[i + j] * (s.multPrev + multStep * (sub0 + j));
        const scale = (s.idxPrev + (s.idxNow - s.idxPrev) * c) * idxParam;
        if (s.over === 2) {
          // 2× oversampled: two ticks at 2 fs, then the halfband decimator.
          s.dec.push(this.pmTick(s, f, scale, c, 2 * this.sr));
          s.dec.push(this.pmTick(s, f, scale, c, 2 * this.sr));
          out[i + j] += s.dec.out();
        } else out[i + j] += this.pmTick(s, f, scale, c, this.sr);
      }
    }

    // Sample source: cubic Hermite (Catmull–Rom) interpolation, optional sustain loop [ls, le).
    renderSample(s, i, n, fb) {
      const out = this.slotL, data = s.data, len = data.length, multStep = (s.multNow - s.multPrev) / CONTROL, sub0 = this.sub;
      const loop = s.loop, ls = s.ls, le = s.le, span = le - ls, g = s.gain;
      const at = k => { if (loop && k >= le) k = ls + (k - le) % span; return k < 0 ? data[0] : k >= len ? 0 : data[k]; };
      let p = s.pos;
      for (let j = 0; j < n; j++) {
        const jj = Math.floor(p), t = p - jj;
        if (!loop && jj >= len - 1) { p = len; break; }
        const y0 = at(jj - 1), y1 = at(jj), y2 = at(jj + 1), y3 = at(jj + 2);
        out[i + j] += g * (y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0))));
        p += fb[i + j] * (s.multPrev + multStep * (sub0 + j)) * s.step;
        if (loop && p >= le) p = ls + (p - le) % span;
      }
      s.pos = p;
    }

    renderSub(i, n, fb) {
      const s = this.subOsc, t = s.table, L0 = t.levels[s.lvl], L1 = t.levels[s.lvl + 1 < t.levels.length ? s.lvl + 1 : s.lvl];
      const off = s.frame * t.frameStride, data = t.data, inv = this.inv / s.div, out = this.slotL, sub0 = this.sub;
      const step = (s.now - s.prev) / CONTROL;
      let p = s.phase;
      for (let j = 0; j < n; j++) {
        const lv = (s.prev + step * (sub0 + j)) * s.ok;
        let v = s.w * tableRead2(data, off + L0.offset, 0, 0, L0.size, p);
        if (s.w < 1) v += (1 - s.w) * tableRead2(data, off + L1.offset, 0, 0, L1.size, p);
        out[i + j] += lv * v;
        p += fb[i + j] * inv; if (p >= 1) p -= Math.floor(p);
      }
      s.phase = p;
    }

    renderNoise(i, n) {
      const z = this.noise, out = this.slotL, step = (z.lv1 - z.lv0) / CONTROL, sub0 = this.sub;
      let x = z.x;
      for (let j = 0; j < n; j++) {
        x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
        let v = (x / 2147483648 - 1) * 0.5;
        if (z.pink) {
          // Paul Kellet's economy pink filter (−3 dB/octave within ±0.5 dB above 40 Hz at 44.1–48 kHz).
          z.b0 = 0.99765 * z.b0 + v * 0.0990460; z.b1 = 0.96300 * z.b1 + v * 0.2965164; z.b2 = 0.57000 * z.b2 + v * 1.0526913;
          v = (z.b0 + z.b1 + z.b2 + v * 0.1848) * 0.25;
        }
        out[i + j] += (z.lv0 + step * (sub0 + j)) * v;
      }
      z.x = x;
    }

    /**
     * Render n samples into outL/outR (adding nothing else). frame0 is the host frame of sample 0.
     * P: {freq, detune, cutoff, index, gate} Float32Array views of length 1 or n.
     * Returns false once the voice is silent for good (released and past its release).
     */
    process(outL, outR, n, frame0, P) {
      if (n > 4096) throw new RangeError('XenSound hybrid: render quanta above 4096 frames are not supported.');
      let i = 0;
      if (frame0 + n <= this.startFrame) { for (let j = 0; j < n; j++) { outL[j] = 0; if (outR) outR[j] = 0; } return true; }
      if (frame0 < this.startFrame) { i = this.startFrame - frame0; for (let j = 0; j < i; j++) { outL[j] = 0; if (outR) outR[j] = 0; } }
      const sr = this.sr, fb = this.fbuf, freq = P.freq, det = P.detune, gate = P.gate;
      // Per-sample nominal frequency with the acoustic `detune` offset (D-009: f0 itself is untouched).
      const fConst = freq.length === 1, dConst = det.length === 1;
      const dm0 = dConst ? (det[0] === 0 ? 1 : Math.pow(2, det[0] / 1200)) : 1;
      for (let j = i; j < n; j++) fb[j] = (fConst ? freq[0] : freq[j]) * (dConst ? dm0 : Math.pow(2, det[j] / 1200));
      this.cutoffParam = P.cutoff.length === 1 ? P.cutoff[0] : P.cutoff[i];
      this.indexParam = P.index.length === 1 ? P.index[0] : P.index[i];
      let relAt = -1;
      if (this.rel < 0) {
        if (gate.length === 1) { if (gate[0] < 0.5) relAt = i; }
        else for (let j = i; j < n; j++) if (gate[j] < 0.5) { relAt = j; break; }
      }
      const L = this.busL, R = this.busR, SL = this.slotL, SR = this.slotR, stereo = this.stereo;
      while (i < n) {
        let m = CONTROL - this.sub;
        if (m > n - i) m = n - i;
        if (relAt >= i && relAt < i + m && this.rel < 0) {
          if (relAt > i) m = relAt - i;
          else this.rel = this.age;
        }
        for (let j = 0; j < m; j++) { L[i + j] = 0; R[i + j] = 0; }
        this.f0Last = fb[i + m - 1];
        for (let k = 0; k < 2; k++) {
          const s = this.slots[k];
          if (s.mode === 0 || (s.levelPrev === 0 && s.levelNow === 0)) {
            if (s.mode !== 0) this.advanceSilent(s, i, m, fb);
            continue;
          }
          for (let j = 0; j < m; j++) { SL[i + j] = 0; SR[i + j] = 0; }
          if (s.mode === 1) this.renderWavetable(s, i, m, fb);
          else if (s.mode === 2) this.renderAdditive(s, i, m, fb);
          else if (s.mode === 3) this.renderPm(s, i, m, fb);
          else this.renderSample(s, i, m, fb);
          if (s.mode === 1 && s.tiltG !== 0) {
            const A = s.tiltA, G = s.tiltG;
            let tl = s.tL, tr = s.tR;
            for (let j = 0; j < m; j++) {
              const x = SL[i + j], v = (x - tl) * A, lp = v + tl; tl = lp + v; SL[i + j] = x + G * (x - lp);
              if (stereo) { const y = SR[i + j], u = (y - tr) * A, lq = u + tr; tr = lq + u; SR[i + j] = y + G * (y - lq); }
            }
            s.tL = tl; s.tR = tr;
          }
          const c0 = this.sub;
          const stepL = (s.gL1 - s.gL0) / CONTROL, stepR = (s.gR1 - s.gR0) / CONTROL;
          const own = s.mode === 1 && stereo;   // stereo unison output
          for (let j = 0; j < m; j++) {
            const c = c0 + j, gl = s.gL0 + stepL * c, gr = s.gR0 + stepR * c;
            if (stereo) { L[i + j] += gl * SL[i + j]; R[i + j] += gr * (own ? SR[i + j] : SL[i + j]); }
            else L[i + j] += gl * SL[i + j];
          }
        }
        const hasNoise = this.noise.lv1 > 0 || this.noise.lv0 > 0;
        if (this.subOsc || hasNoise) {
          // Sub and noise are mono sources at centre (unit gain in both channels).
          for (let j = 0; j < m; j++) SL[i + j] = 0;
          if (this.subOsc) this.renderSub(i, m, fb);
          if (hasNoise) this.renderNoise(i, m);
          for (let j = 0; j < m; j++) { L[i + j] += SL[i + j]; if (stereo) R[i + j] += SL[i + j]; }
        }
        this.post(i, m, outL, outR);
        this.sub += m;
        this.age += m / sr;
        if (this.sub >= CONTROL) { this.sub = 0; this.control(false); }
        i += m;
        if (relAt >= 0 && relAt === i && this.rel < 0) this.rel = this.age;
      }
      if (this.rel >= 0 && this.age >= this.rel + this.amp[5] + 0.01) return false;
      return true;
    }

    advanceSilent(s, i, m, fb) {
      // A silent slot keeps its phase running, so it re-enters continuously.
      const inv = this.inv;
      let sum = 0;
      for (let j = 0; j < m; j++) sum += fb[i + j];
      const mult = (s.multPrev + s.multNow) / 2;
      if (s.mode === 1) for (let u = 0; u < s.unison; u++) { s.phase[u] = (s.phase[u] + sum * mult * s.mMult[u] * inv) % 1; }
      else if (s.mode === 2) for (let k = 0; k < s.n; k++) { s.phase[k] = (s.phase[k] + sum * mult * s.ratioNow[k] * inv) % 1; if (s.decayK[k] !== 1) s.lv[k] *= Math.pow(s.decayK[k], m); }
      else if (s.mode === 3) for (let q = 0; q < s.n; q++) { const o = s.ops[q]; o.phase = (o.phase + (sum * mult * o.ratio + o.offset * m) * inv) % 1; }
      else if (s.mode === 4) {
        let p = s.pos + sum * mult * s.step;
        if (s.loop && p >= s.le) p = s.ls + (p - s.le) % (s.le - s.ls);
        s.pos = p;
      }
    }

    // Filter, saturation, VCA and de-click, then write the host outputs.
    post(i, m, outL, outR) {
      const L = this.busL, R = this.busR, F = this.filter, stereo = this.stereo, c0 = this.sub;
      if (F.mode !== 0) {
        const a1 = F.a1, a2 = F.a2, a3 = F.a3, k = F.k, mode = F.mode;
        let s1 = F.s1L, s2 = F.s2L;
        for (let j = 0; j < m; j++) {
          const x = L[i + j], v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
          s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
          L[i + j] = mode === 1 ? v2 : mode === 2 ? k * v1 : mode === 3 ? x - k * v1 - v2 : x - k * v1;
        }
        F.s1L = s1; F.s2L = s2;
        if (stereo) {
          s1 = F.s1R; s2 = F.s2R;
          for (let j = 0; j < m; j++) {
            const x = R[i + j], v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
            s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
            R[i + j] = mode === 1 ? v2 : mode === 2 ? k * v1 : mode === 3 ? x - k * v1 - v2 : x - k * v1;
          }
          F.s1R = s1; F.s2R = s2;
        }
      }
      const Dr = this.drive;
      // The oversampled path runs whenever the patch can drive (amount > 0 or routed), so its fixed
      // 15-sample linear-phase latency never switches on or off mid-note; dry and saturated signals are
      // mixed at the high rate, so they stay time-aligned (no comb filtering at partial amounts).
      if (Dr.prev > 0 || Dr.now > 0 || (Dr.over && Dr.active)) {
        const step = (Dr.now - Dr.prev) / CONTROL;
        for (let ch = 0; ch < (stereo ? 2 : 1); ch++) {
          const B = ch ? R : L, os = ch ? Dr.osR : Dr.osL;
          for (let j = 0; j < m; j++) {
            const amt = Dr.prev + step * (c0 + j), g = 1 + 15 * amt, norm = 1 / Math.tanh(g), x = B[i + j];
            // Unity at amount 0 is exact through the crossfade: y = (1 − a)·x + a·tanh(g x)/tanh(g).
            if (Dr.over) {
              os.upsample(x);
              const y0 = os.y0, y1 = os.y1;
              B[i + j] = os.downsample(y0 + amt * (Math.tanh(g * y0) * norm - y0), y1 + amt * (Math.tanh(g * y1) * norm - y1));
            } else B[i + j] = (1 - amt) * x + amt * Math.tanh(g * x) * norm;
          }
        }
      }
      const g0 = this.gainPrev, gs = (this.gainNow - g0) / CONTROL;
      let dc = this.declick;
      for (let j = 0; j < m; j++) {
        let g = g0 + gs * (c0 + j);
        if (dc < 1) { dc += this.declickStep; if (dc > 1) dc = 1; g *= dc; }
        outL[i + j] = g * L[i + j];
        if (outR) outR[i + j] = g * (stereo ? R[i + j] : L[i + j]);
      }
      this.declick = dc;
    }
  }

  return {Voice, CONTROL, SOURCES, BIPOLAR_SOURCES, DESTINATIONS, LFO_SHAPES, envValue, hash32, hashUnit, HB, Halfband, Oversampler, mipChoice};
}
