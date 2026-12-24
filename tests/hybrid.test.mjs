// XenSound Studio — xs.hybrid@1 DSP core: definition, validation, kernel acceptance gates measured on
// the host-independent PCM harness (the same kernel source runs in the AudioWorklet; the browser
// equivalence check is tests/render-hybrid.mjs). Gates: docs/history/XENSOUND_STUDIO_ACCEPTANCE.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/instruments/index.mjs';
import {HYBRID, HYBRID_DESTINATIONS, HYBRID_SOURCES, HYBRID_LIMITS, checkHybrid, compileHybrid, hybridCost, hybridTableIds,
  validateRoutes, validateHybridSpectrum, voiceConfig, costRating} from '../src/synthesis/hybrid/definition.mjs';
import {renderHybrid, HYBRID_KERNEL as K} from '../src/synthesis/hybrid/render.mjs';
import {WAVETABLE_IDS, catalogueTable, validateCycle, cycleKey, customTable, cycleFromTable, decodeWav, cycleFromSamples,
  framePreview, CYCLE_LIMITS} from '../src/synthesis/hybrid/tables.mjs';
import * as A from '../src/synthesis/hybrid/analysis.mjs';

const values = (over = {}) => S.resolveValues(HYBRID, over);
const FLAT = {'amp.attack': 0.005, 'amp.decay': 0.1, 'amp.sustain': 1};
const held = (hz, extra = {}) => [{hz, onset: 0, release: null, ...extra}];

// ---- Definition and validation --------------------------------------------------------------------
test('definition: xs.hybrid@1 on engine xs-hybrid@1; defaults resolve, compile and pass the cross-field check', () => {
  assert.equal(HYBRID.definitionId, 'xs.hybrid'); assert.equal(HYBRID.version, 1);
  assert.equal(HYBRID.engine, 'xs-hybrid'); assert.equal(HYBRID.engineVersion, 1);
  const v = values();
  assert.equal(v['a.mode'], 'wavetable'); assert.equal(v['b.mode'], 'off');
  assert.doesNotThrow(() => checkHybrid(v));
  const cfg = compileHybrid(v);
  assert.ok(Object.isFrozen(cfg) && Object.isFrozen(cfg.slots[0]));
  assert.equal(compileHybrid(v), cfg, 'compiled once per resolved values object');
  assert.deepEqual(hybridTableIds(v), ['classic']);
  assert.ok(HYBRID_SOURCES.length >= 13 && HYBRID_DESTINATIONS.length >= 16);
});

test('validation: routes are bounded (16, known source/destination, amount within the destination bound, polarity)', () => {
  assert.deepEqual(validateRoutes([{source: 'lfo1', destination: 'pitch', amount: 30}]),
    [{source: 'lfo1', destination: 'pitch', amount: 30, polarity: 'natural'}]);
  assert.throws(() => validateRoutes(Array.from({length: 17}, () => ({source: 'lfo1', destination: 'pitch', amount: 1}))), /up to 16/);
  assert.throws(() => validateRoutes([{source: 'nope', destination: 'pitch', amount: 1}]), /unknown source/);
  assert.throws(() => validateRoutes([{source: 'lfo1', destination: 'nope', amount: 1}]), /unknown destination/);
  assert.throws(() => validateRoutes([{source: 'lfo1', destination: 'a.level', amount: 1.5}]), /±1/);
  assert.throws(() => validateRoutes([{source: 'lfo1', destination: 'pitch', amount: NaN}]), /finite/);
  assert.throws(() => validateRoutes([{source: 'lfo1', destination: 'pitch', amount: 1, polarity: 'sideways'}]), /polarity/);
  assert.throws(() => validateRoutes([{source: 'lfo1', destination: 'pitch', amount: 1, extra: 1}]), /unknown field/);
  assert.equal(HYBRID_LIMITS.routes, 16);
});

test('validation: additive spectra ≤ 256 partials, ratios to 1024; custom table needs a cycle; a patch needs a source', () => {
  const spectrum = n => ({format: 'xs-spectrum-1', partials: Array.from({length: n}, (_, i) => ({ratio: i + 1, amplitude: 1 / (i + 1)}))});
  assert.equal(validateHybridSpectrum(spectrum(256)).partials.length, 256);
  assert.throws(() => validateHybridSpectrum(spectrum(257)), /256/);
  assert.doesNotThrow(() => values({'a.mode': 'additive', 'a.spectrum': {format: 'xs-spectrum-1', partials: [{ratio: 1, amplitude: 1}, {ratio: 900, amplitude: 0.1}]}}));
  assert.ok(hybridCost(values({'a.mode': 'additive', 'a.spectrum': spectrum(256)})) > hybridCost(values({'a.mode': 'additive', 'a.spectrum': spectrum(32)})));
  assert.throws(() => checkHybrid(values({'a.table': 'custom'})), /custom wavetable/);
  assert.throws(() => checkHybrid(values({'a.mode': 'off'})), /no sound source/);
  assert.doesNotThrow(() => checkHybrid(values({'a.mode': 'off', 'noise.level': 0.2})));
  assert.throws(() => checkHybrid(values({'nyquist.start': 0.45, 'nyquist.end': 0.44})), /nyquist/);
});

test('cost: a positive preflight bound that grows with every stage; ratings are monotone', () => {
  const base = hybridCost(values());
  assert.ok(base > 0);
  for (const over of [{'a.unison': '3'}, {'b.mode': 'pm'}, {'drive.amount': 0.4}, {'sub.level': 0.3}, {'noise.level': 0.2},
    {'filter.mode': 'lowpass'}, {'a.oddEven': 0.5}, {routes: [{source: 'lfo1', destination: 'drive', amount: 0.3}]}])
    assert.ok(hybridCost(values(over)) > base, JSON.stringify(over));
  assert.ok(hybridCost(values({'drive.amount': 0.4})) > hybridCost(values({'drive.amount': 0.4, 'drive.oversample': '1'})));
  const ratings = [1, 10, 20, 40].map(costRating);
  assert.deepEqual(ratings, ['light', 'moderate', 'heavy', 'very heavy']);
});

// ---- Tables -----------------------------------------------------------------------------------------
test('tables: every catalogue table builds deterministic band-limited mip levels with unit-RMS frames', () => {
  for (const id of WAVETABLE_IDS) {
    const t = catalogueTable(id);
    assert.equal(catalogueTable(id), t, 'cached');
    assert.ok(t.frames >= 1 && t.levels.length >= 9, id);
    assert.ok(t.data.every(Number.isFinite), id);
    const L = t.levels[0];
    let e = 0;
    for (let i = 0; i < L.size; i++) e += t.data[L.offset + i] ** 2;
    assert.ok(Math.abs(Math.sqrt(e / L.size) - Math.SQRT1_2) < 1e-3, id + ' frame 0 RMS');
  }
});

test('tables: custom cycles validate, key by content, and round-trip through 16-bit WAV import', () => {
  const c = cycleFromTable('classic', 1, 512);
  assert.deepEqual(validateCycle(c), validateCycle(JSON.parse(JSON.stringify(c))));
  assert.equal(cycleKey(c), cycleKey(JSON.parse(JSON.stringify(c))));
  assert.match(cycleKey(c), /^custom:[0-9a-f]+:1x512$/);
  assert.equal(validateCycle(null), null);
  assert.throws(() => validateCycle({...c, frames: [c.frames[0].slice(0, 300)]}), /frame size/);
  const t = customTable(c);
  assert.equal(t.id, cycleKey(c));
  // Build a mono 16-bit PCM WAV holding 4 cycles of a 3-harmonic wave and import one cycle.
  const n = 400, pcm = new Int16Array(4 * n);
  for (let i = 0; i < pcm.length; i++) { const p = i / n; pcm[i] = Math.round(16000 * (Math.sin(2 * Math.PI * p) + 0.5 * Math.sin(6 * Math.PI * p))); }
  const bytes = new Uint8Array(44 + pcm.byteLength), view = new DataView(bytes.buffer);
  const str = (o, s) => [...s].forEach((ch, i) => view.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE'); str(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); str(36, 'data'); view.setUint32(40, pcm.byteLength, true);
  bytes.set(new Uint8Array(pcm.buffer), 44);
  const wav = decodeWav(bytes);
  assert.equal(wav.sampleRate, 48000); assert.equal(wav.samples.length, 4 * n);
  const cyc = cycleFromSamples(wav.samples, {cycles: 4, size: 512, name: 'test'});   // four frames of one cycle each
  assert.equal(cyc.frames.length, 4); assert.equal(cyc.frames[0].length, 512);
  const h = framePreview(cyc, 0, 64).harmonics;
  assert.ok(h[2] / h[0] > 0.45 && h[2] / h[0] < 0.55, 'third harmonic at half the fundamental: ' + (h[2] / h[0]));
  assert.ok(h[1] / h[0] < 1e-3, 'no second harmonic');
  assert.throws(() => decodeWav(new Uint8Array(CYCLE_LIMITS.wavBytes + 1)), /1 MiB|too large/i);
  assert.throws(() => decodeWav(new Uint8Array(12)), /WAV/);
});

// ---- Kernel gates -------------------------------------------------------------------------------------
test('pitch: every source type sounds f0 · ratio · 2^(cents/1200) within 0.1 cent from 30 Hz to 4 kHz (44.1 and 48 kHz)', () => {
  const kinds = [['wavetable', {}], ['additive', {'a.mode': 'additive', 'a.spectrum': {format: 'xs-spectrum-1', partials: [{ratio: 1, amplitude: 1}]}}],
    ['pm', {'a.mode': 'pm', 'a.pm.op2.index': 0}], ['ratio', {'a.ratio': 1.5, 'a.cents': 7}]];
  for (const sr of [44100, 48000]) for (const hz of [30, 261.6255653005986, 4000]) for (const [name, over] of kinds) {
    const v = values({...FLAT, ...over});
    const expected = hz * v['a.ratio'] * 2 ** (v['a.cents'] / 1200);
    const r = renderHybrid(v, held(hz), {seconds: 1.2, sampleRate: sr});
    const f = A.frequencyByPhase(r.left, sr, expected, {start: 0.2, end: 1.2});
    assert.ok(Math.abs(A.cents(f, expected)) < 0.1, `${name} ${hz} Hz @${sr}: ${A.cents(f, expected)} cents`);
  }
});

test('alias: out-of-model energy below −60 dBc for every catalogue table (frozen grid: positions 0, 1; 55, 880, 3520 Hz)', () => {
  let worst = -Infinity, at = null;
  for (const id of WAVETABLE_IDS) for (const position of [0, 1]) for (const hz of [55, 880, 3520]) {
    const v = values({...FLAT, 'a.table': id, 'a.position': position});
    const r = renderHybrid(v, held(hz), {seconds: 1, sampleRate: 48000});
    const o = A.outOfModel(r.left, 48000, hz, {start: 0.25, n: 32768});
    if (o.dBc > worst) { worst = o.dBc; at = [id, position, hz]; }
  }
  assert.ok(worst < -60, `worst ${worst.toFixed(1)} dBc at ${at}`);
});

test('determinism: identical renders; random start phase depends only on the voice seed', () => {
  const v = values({...FLAT, 'a.phase': 'random', 'a.unison': '3', 'noise.level': 0.1, routes: [{source: 'sampleHold', destination: 'a.position', amount: 0.5}]});
  const a = renderHybrid(v, held(220, {seed: 'x'}), {seconds: 0.3});
  const b = renderHybrid(v, held(220, {seed: 'x'}), {seconds: 0.3});
  const c = renderHybrid(v, held(220, {seed: 'y'}), {seconds: 0.3});
  assert.deepEqual(a.left, b.left); assert.deepEqual(a.right, b.right);
  assert.notDeepEqual(a.left, c.left);
  // Block size does not change the output (the kernel's control clock is the voice's own).
  const q = renderHybrid(v, held(220, {seed: 'x'}), {seconds: 0.3, quantum: 96});
  let d = 0; for (let i = 0; i < a.left.length; i++) d = Math.max(d, Math.abs(a.left[i] - q.left[i]));
  assert.ok(d < 1e-6, 'quantum independence ' + d);
});

test('robustness: extreme settings produce finite output and no NaN resets', () => {
  const extremes = [
    {'filter.mode': 'lowpass', 'filter.resonance': 1, 'filter.cutoff': 20000, 'filter.keyTrack': 1.5, 'drive.amount': 1},
    {'a.mode': 'pm', 'a.pm.algorithm': Object.keys(S.resolveValues(HYBRID, {}))[0] && '2>1', 'a.pm.op2.index': 16, 'a.pm.op1.feedback': 1, 'a.pm.op2.feedback': 1},
    {'filter.mode': 'bandpass', 'filter.resonance': 1, 'filter.cutoff': 20, routes: [{source: 'lfo1', destination: 'filter.cutoff', amount: 9600}]},
    {'a.unison': '4', 'a.unisonDetune': 100, 'b.mode': 'additive', 'sub.level': 1, 'noise.level': 1, 'noise.color': 'pink', 'drive.amount': 1}
  ];
  for (const over of extremes) for (const hz of [20, 8000]) {
    const v = values(over);
    const r = renderHybrid(v, [{hz, onset: 0, release: 0.3}], {seconds: 0.6});
    assert.ok(r.left.every(Number.isFinite) && r.right.every(Number.isFinite), JSON.stringify(over));
    assert.equal(r.voices[0].nanResets, 0);
  }
});

test('glide: phase is continuous across an exponential glide (no step in the waveform)', () => {
  const v = values({...FLAT, 'a.position': 0});
  const notes = [{hz: 220, points: [{offsetSeconds: 0.1, hz: 220}, {offsetSeconds: 0.4, hz: 330}], onset: 0, release: null}];
  const r = renderHybrid(v, notes, {seconds: 0.5});
  const dc = A.discontinuity(r.left, 2400);
  // A sine of amplitude a at frequency f changes by at most 2π f a / fs per sample.
  const a = A.rms(r.left, 2400) * Math.SQRT2, bound = 2 * Math.PI * 330 * a / 48000 * 1.05;
  assert.ok(dc.step < bound, `step ${dc.step} bound ${bound}`);
  const f = A.frequencyByPhase(r.left, 48000, 330, {start: 0.4, end: 0.5, cycles: 8});
  assert.ok(Math.abs(A.cents(f, 330)) < 0.1);
});

test('release: the voice ends after release + amp release, the tail is silent and there is no click at the gate', () => {
  const v = values({...FLAT, 'amp.release': 0.05, 'a.position': 0});
  const r = renderHybrid(v, [{hz: 440, onset: 0, release: 0.2013}], {seconds: 0.5});
  assert.equal(r.voices[0].alive, false);
  assert.equal(A.rms(r.left, Math.round(0.27 * 48000)), 0);
  const a = A.rms(r.left, 4800, 9600) * Math.SQRT2;
  const step = A.discontinuity(r.left, 9000, 13000).step;
  assert.ok(step < 2 * Math.PI * 440 * a / 48000 * 1.05, 'release step ' + step);
});

test('seek: a voice entered mid-note matches the uninterrupted envelope and modulation after a 3 ms entry fade', () => {
  const v = values({...FLAT, 'amp.attack': 0.2, 'amp.decay': 0.5, 'amp.sustain': 0.4, 'a.mode': 'additive',
    'a.spectrum': {format: 'xs-spectrum-1', partials: [{ratio: 1, amplitude: 1}]},
    routes: [{source: 'lfo1', destination: 'amp', amount: 6}], 'lfo1.rate': 3});
  const whole = renderHybrid(v, held(300), {seconds: 1.2});
  const seekAt = 0.5;   // the event began 0.5 s before the transport position
  const seek = renderHybrid(v, [{hz: 300, onset: 0, release: null, age: seekAt}], {seconds: 0.7});
  for (const t of [0.01, 0.1, 0.3, 0.6]) {
    const a = A.rms(whole.left, Math.round((seekAt + t) * 48000), Math.round((seekAt + t + 0.02) * 48000));
    const b = A.rms(seek.left, Math.round(t * 48000), Math.round((t + 0.02) * 48000));
    assert.ok(Math.abs(A.db(a / b)) < 0.1, `t=${t}: ${A.db(a / b)} dB`);
  }
  // Entry: no full-scale step at the first sample.
  assert.ok(Math.abs(seek.left[0]) < 0.01);
});

test('modulation precedence: base + routes, then clamp, then expression; polarity mapping', () => {
  // a.level 0.8 + macro1 (1) × 1 → clamped to 1: equals a.level 1 without routes.
  const routed = values({...FLAT, 'a.level': 0.8, macro1: 1, routes: [{source: 'macro1', destination: 'a.level', amount: 1}]});
  const plain = values({...FLAT, 'a.level': 1});
  const r1 = renderHybrid(routed, held(220), {seconds: 0.4}), r2 = renderHybrid(plain, held(220), {seconds: 0.4});
  assert.ok(Math.abs(A.db(A.rms(r1.left, 9600) / A.rms(r2.left, 9600))) < 0.01);
  // The detune expression applies after the clamp of `pitch` routes and adds in cents.
  const v = values({...FLAT, macro2: 1, routes: [{source: 'macro2', destination: 'pitch', amount: 100}]});
  const r = renderHybrid(v, held(220, {detune: () => 50}), {seconds: 1});
  const f = A.frequencyByPhase(r.left, 48000, 220 * 2 ** (150 / 1200), {start: 0.2, end: 1});
  assert.ok(Math.abs(A.cents(f, 220 * 2 ** (150 / 1200))) < 0.1);
  // Polarity: unipolar LFO (0..1) never lowers the level below base; bipolar macro maps 0..1 → −1..1.
  const voice = new K.Voice(voiceConfig(values({routes: [{source: 'lfo1', destination: 'a.position', amount: 0.5, polarity: 'unipolar'},
    {source: 'macro1', destination: 'b.position', amount: 0.5, polarity: 'bipolar'}]}), {hz: 220}), new Map([['classic', catalogueTable('classic')]]), 48000);
  const acc = voice.acc, D = Object.fromEntries(HYBRID_DESTINATIONS.map((d, i) => [d.id, i]));
  assert.ok(acc[D['a.position']] >= 0 && acc[D['a.position']] <= 0.5);
  assert.equal(acc[D['b.position']], -0.5);
});

test('tempo sync and global LFOs: synced periods follow the beat clock; global phase is the same after a seek', () => {
  const tables = new Map([['classic', catalogueTable('classic')]]);
  const lfoAt = (over, opts, seconds) => {
    const voice = new K.Voice(voiceConfig(values(over), {hz: 220, ...opts}), tables, 48000);
    const L = new Float32Array(128), R = new Float32Array(128), f = new Float32Array(128).fill(220), g = new Float32Array(128).fill(1);
    const P = {freq: f, gate: g, detune: new Float32Array([0]), cutoff: new Float32Array([0]), index: new Float32Array([1])};
    const out = [];
    for (let i = 0; i < Math.round(seconds * 48000 / 128); i++) { voice.process(L, R, 128, i * 128, P); out.push(voice.src[7]); }
    return out;
  };
  // 1 beat per cycle at 120 bpm (clock: beats = 2 · seconds) → 0.5 s period: the saw wraps every 187.5 blocks.
  const saw = lfoAt({'lfo1.shape': 'saw', 'lfo1.sync': '1'}, {clock: {t: [0, 10], b: [0, 20], bpm: 120}}, 1.1);
  const wraps = saw.map((v, i) => i > 0 && v < saw[i - 1] - 1 ? i : -1).filter(i => i >= 0);
  assert.equal(wraps.length, 2);
  assert.ok(Math.abs((wraps[1] - wraps[0]) * 128 / 48000 - 0.5) < 0.003);
  // Global free-running LFO: a voice starting at project 3.25 s equals a voice starting at 3 s, 0.25 s later.
  const a = lfoAt({'lfo1.mode': 'global', 'lfo1.rate': 1.7}, {projectSeconds: 3}, 0.5);
  const b = lfoAt({'lfo1.mode': 'global', 'lfo1.rate': 1.7}, {projectSeconds: 3.25}, 0.2);
  const k = Math.round(0.25 * 48000 / 128);
  assert.ok(Math.abs(a[k + 10] - b[10]) < 0.02, `${a[k + 10]} vs ${b[10]}`);
});

test('sample and hold: the step sequence is a function of the seed and the step index (seek-stable)', () => {
  const tables = new Map([['classic', catalogueTable('classic')]]);
  const seq = startAge => {
    const voice = new K.Voice(voiceConfig(values({'sh.rate': 10}), {hz: 220, startAge, seed: 's'}), tables, 48000);
    return voice.src[9];
  };
  assert.equal(seq(0.55), seq(0.55));
  assert.equal(seq(0.51), seq(0.59), 'same step (index 5)');
  assert.notEqual(seq(0.51), seq(0.61));
});

// ---- Factory bank -------------------------------------------------------------------------------------
test('bank: Init + 12 reference + 80 originals + 21 Classic and Spectral, stable unique IDs and complete metadata', async () => {
  const {HYBRID_BANK, FAMILIES} = await import('../src/synthesis/hybrid/bank.mjs');
  const {registerReferenceTone} = await import('../src/synthesis/assets.mjs');
  await registerReferenceTone();   // xs.sample-reference plays the generated reference tone
  const {BANK_CALIBRATION} = await import('../src/synthesis/hybrid/bank-calibration.mjs');
  const count = f => HYBRID_BANK.filter(e => e.family === f).length;
  assert.deepEqual(FAMILIES.map(count), [12, 10, 10, 10, 12, 10, 8, 8, 12, 14, 7, 1]);
  assert.equal(HYBRID_BANK.length, 114);
  assert.equal(new Set(HYBRID_BANK.map(e => e.preset.presetId)).size, 114);
  assert.deepEqual(HYBRID_BANK.filter(e => e.family === 'Reference').map(e => e.preset.name), ['Pure Interval', 'Satin Sub', 'Copper Pluck', 'Paper Tines',
    'Chorus Reed', 'Vowel Glass', 'Velvet Choir', 'Chrome Bell', 'Pulse Ribbon', '22edo Lantern', 'Ratio Loom', 'Tritave Glass']);
  const xen = HYBRID_BANK.filter(e => e.family === 'Xen reference').map(e => e.preset.tags);
  assert.deepEqual([xen.filter(t => t.includes('22edo') && t.includes('MOS')).length, xen.filter(t => t.includes('JI')).length, xen.filter(t => t.includes('13edt')).length], [4, 4, 4]);
  for (const e of HYBRID_BANK) {
    const id = e.preset.presetId, v = e.preset.values;
    // Factory IDs are never reused: xss.* for XenSound Studio patches, xs.* kept for the converted classics.
    assert.match(id, ['Classic', 'Spectral'].includes(e.family) ? /^xs\.[a-z0-9-]+$/ : /^xss\.[a-z0-9-]+$/);
    assert.ok(e.preset.description.length > 20, id);
    assert.equal(v.macros.length, 4);
    if (id !== 'xss.init') for (const m of ['macro1', 'macro2', 'macro3', 'macro4'])
      assert.ok(v.routes.some(r => r.source === m && r.amount !== 0), id + ' ' + m + ' is routed');
    assert.ok(e.register.lo < e.register.root && e.register.root < e.register.hi, id + ' register');
    for (const n of e.phrase) assert.ok(n.ratio > 0 && n.start >= 0 && n.duration > 0, id + ' phrase');
    assert.ok(e.chord.length >= 1 && e.costOVE > 0 && ['light', 'moderate', 'heavy', 'very heavy'].includes(e.costRating), id);
    assert.ok(e.costOVE <= 32, id + ' cost ' + e.costOVE);
    assert.ok(BANK_CALIBRATION[id], id + ' calibrated');
    assert.doesNotThrow(() => renderHybrid(v, [{hz: e.register.root, onset: 0, release: 0.05}], {seconds: 0.1}), id);
  }
});

test('bank: just-intonation partials keep exact provenance; mapped spectra keep their frozen derivation', async () => {
  const {bankEntry} = await import('../src/synthesis/hybrid/bank.mjs');
  const loom = bankEntry('xss.ratio-loom').preset.values['a.spectrum'];
  assert.ok(loom.partials.every(p => p.provenance.kind === 'exact'));
  assert.deepEqual(loom.partials.map(p => p.provenance.text), ['1/1', '5/2', '3/1', '7/2', '11/2', '13/2']);
  const lantern = bankEntry('xss.22edo-lantern').preset.values['a.spectrum'];
  assert.deepEqual(lantern.derivation.source, {kind: 'ed', divisions: 22, period: '2/1'});
  for (const p of lantern.partials) assert.ok(Math.abs(1200 * Math.log2(p.ratio) / (1200 / 22) - Math.round(1200 * Math.log2(p.ratio) / (1200 / 22))) < 1e-9);
});

test('additive tilt follows the wavetable shelf law per partial: |1 + G·H(r)|, H one-pole high-pass at r = 2', () => {
  const spectrum = {format: 'xs-spectrum-1', partials: [{ratio: 1, amplitude: 1}, {ratio: 4, amplitude: 1}]};
  const level = (tilt, ratio) => {
    const v = values({...FLAT, 'a.mode': 'additive', 'a.spectrum': spectrum, 'a.tilt': tilt});
    const r = renderHybrid(v, held(200), {seconds: 1});
    const p = A.powerSpectrum(r.left, 12000, 32768), bin = 48000 / 32768;
    let e = 0; for (let k = Math.round(200 * ratio / bin) - 6; k <= Math.round(200 * ratio / bin) + 6; k++) e += p[k];
    return 10 * Math.log10(e);
  };
  const G = 10 ** (18 / 20) - 1, mag = r => { const x = r / 2, re = 1 + G * x * x / (1 + x * x), im = G * x / (1 + x * x); return 20 * Math.log10(Math.hypot(re, im)); };
  const measured = (level(1, 4) - level(1, 1)) - (level(0, 4) - level(0, 1));
  assert.ok(Math.abs(measured - (mag(4) - mag(1))) < 0.05, measured + ' vs ' + (mag(4) - mag(1)));
});
