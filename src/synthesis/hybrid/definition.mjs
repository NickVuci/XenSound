// XenSound Studio — the xs.hybrid@1 instrument definition (registered by ../register.mjs).
//
// A patch is a validated, bounded set of instrument `values` inside the existing sound model
// (D-006 snapshot semantics; the project file format and `sound.version` are unchanged). Scalars
// are flat parameters so that differences, numeric editing and modulation destinations stay
// explicit; structured fields (spectra, the custom cycle, macro names, routes) are `data`
// parameters with strict validators that reject, never repair.
//
// Voice:   slot A + slot B (each off | wavetable | additive | pm | sample) + sub oscillator + noise
//          → multimode SVF filter → optional 2× oversampled saturation → amplitude envelope.
// Post:    per-instrument-instance effect chain (fx.mjs): drive, chorus, tempo-aware stereo delay,
//          reverb, output trim. Every effect at mix 0 (or drive 0) is bypassed and not built.
import {defineParameter as p} from '../../instruments/params.mjs';
import {definition} from '../../instruments/definitions.mjs';
import {harmonicSpectrum, validateSpectrum} from '../spectra.mjs';
import {ALGORITHMS, validateZones, selectZone} from '../definitions.mjs';
import {getSampleAsset} from '../assets.mjs';
import {createHybridKernel} from './kernel.mjs';
import {WAVETABLE_IDS, WAVETABLES, validateCycle, cycleKey, catalogueTable, customTable} from './tables.mjs';

const freeze = Object.freeze;
const K = createHybridKernel();
export const HYBRID_SOURCES = freeze([...K.SOURCES]);
export const HYBRID_DESTINATIONS = freeze(K.DESTINATIONS.map(([id, unit, bound, lo, hi]) => freeze({id, unit, bound, lo, hi})));
export const HYBRID_LIMITS = freeze({routes: 16, partials: 256, macroName: 24, unison: 4});
export const LFO_SHAPES = freeze([...K.LFO_SHAPES]);
// Tempo sync: one LFO cycle lasts this many beats of the project tempo map.
export const SYNC_BEATS = freeze({'8': 8, '4': 4, '2': 2, '1': 1, '1/2': 0.5, '1/3': 1 / 3, '1/4': 0.25, '1/6': 1 / 6, '1/8': 0.125});
export const DELAY_BEATS = freeze({'1': 1, '3/4': 0.75, '2/3': 2 / 3, '1/2': 0.5, '3/8': 0.375, '1/3': 1 / 3, '1/4': 0.25, '1/6': 1 / 6, '1/8': 0.125});
export const SOURCE_LABELS = freeze({macro1: 'Macro 1', macro2: 'Macro 2', macro3: 'Macro 3', macro4: 'Macro 4', ampEnv: 'Amp envelope',
  filterEnv: 'Filter envelope', modEnv: 'Mod envelope', lfo1: 'LFO 1', lfo2: 'LFO 2', sampleHold: 'Sample and hold', velocity: 'Velocity',
  key: 'Key (pitch)', random: 'Per-voice random'});
export const DESTINATION_LABELS = freeze({pitch: 'Pitch (all sources)', 'a.pitch': 'A pitch', 'b.pitch': 'B pitch', 'a.level': 'A level', 'b.level': 'B level',
  'a.pan': 'A pan', 'b.pan': 'B pan', 'a.position': 'A table position', 'b.position': 'B table position', 'a.tilt': 'A tilt', 'b.tilt': 'B tilt',
  'a.oddEven': 'A odd/even', 'b.oddEven': 'B odd/even', 'a.morph': 'A spectrum morph', 'b.morph': 'B spectrum morph', 'a.index': 'A PM index',
  'b.index': 'B PM index', 'filter.cutoff': 'Filter cutoff', 'filter.resonance': 'Filter resonance', drive: 'Drive', amp: 'Amplitude',
  'sub.level': 'Sub level', 'noise.level': 'Noise level', 'lfo1.rate': 'LFO 1 rate', 'lfo2.rate': 'LFO 2 rate', 'sh.rate': 'S&H rate',
  'a.unisonDetune': 'A unison detune', 'b.unisonDetune': 'B unison detune'});
export const DESTINATION_UNITS = freeze({cents: 'cents', gain: '', pan: '', position: '', tilt: '', balance: '', morph: '', factor: '× index',
  normalized: '', dB: 'dB', octaves: 'octaves'});

function deepFreeze(v) { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); freeze(v); } return v; }
function fail(path, message) { throw new RangeError(path + ': ' + message); }

/** Additive spectra for the hybrid engine: xs-spectrum-1 (up to 256 partials, ratios 1/64 to 1024). */
export function validateHybridSpectrum(s, path = 'spectrum') {
  const v = validateSpectrum(s);
  if (v.partials.length > HYBRID_LIMITS.partials) fail(path, 'at most ' + HYBRID_LIMITS.partials + ' partials per source.');
  return v;
}
const optionalSpectrum = (s, path) => s === null ? null : validateHybridSpectrum(s, path);

export function validateMacroNames(v, path = 'macros') {
  if (!Array.isArray(v) || v.length !== 4) fail(path, 'four macro names required.');
  return deepFreeze(v.map((name, i) => {
    if (typeof name !== 'string' || !name.trim() || name.length > HYBRID_LIMITS.macroName) fail(path, 'macro ' + (i + 1) + ' needs a name of 1–24 characters.');
    return name.trim();
  }));
}

const DEST_INDEX = new Map(HYBRID_DESTINATIONS.map((d, i) => [d.id, i]));
const SRC_INDEX = new Map(HYBRID_SOURCES.map((s, i) => [s, i]));
export const POLARITIES = freeze(['natural', 'bipolar', 'unipolar']);

/** Modulation routes: up to 16 {source, destination, amount (destination units), polarity}. */
export function validateRoutes(list, path = 'routes') {
  if (!Array.isArray(list) || list.length > HYBRID_LIMITS.routes) fail(path, 'up to ' + HYBRID_LIMITS.routes + ' routes.');
  return deepFreeze(list.map((r, i) => {
    const where = 'route ' + (i + 1) + ' ';
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail(path, where + 'must be an object.');
    for (const k of Object.keys(r)) if (!['source', 'destination', 'amount', 'polarity'].includes(k)) fail(path, where + 'has unknown field ' + k + '.');
    if (!SRC_INDEX.has(r.source)) fail(path, where + 'has unknown source ' + r.source + '.');
    if (!DEST_INDEX.has(r.destination)) fail(path, where + 'has unknown destination ' + r.destination + '.');
    const d = HYBRID_DESTINATIONS[DEST_INDEX.get(r.destination)];
    if (typeof r.amount !== 'number' || !Number.isFinite(r.amount) || Math.abs(r.amount) > d.bound)
      fail(path, where + 'amount must be a finite number within ±' + d.bound + ' ' + d.unit + '.');
    const polarity = r.polarity ?? 'natural';
    if (!POLARITIES.includes(polarity)) fail(path, where + 'polarity must be natural, bipolar or unipolar.');
    return {source: r.source, destination: r.destination, amount: r.amount, polarity};
  }));
}

function envelope(prefix, label, d) {
  return [
    p({path: prefix + '.attack', label: label + ' attack', unit: 'seconds', range: [0.001, 20], scale: 'log', default: d.attack}),
    p({path: prefix + '.attackCurve', label: label + ' attack curve', unit: 'shape', range: [-1, 1], default: d.attackCurve ?? 0}),
    p({path: prefix + '.decay', label: label + ' decay', unit: 'seconds', range: [0.001, 30], scale: 'log', default: d.decay}),
    p({path: prefix + '.decayCurve', label: label + ' decay curve', unit: 'shape', range: [-1, 1], default: d.decayCurve ?? 0.5}),
    p({path: prefix + '.sustain', label: label + ' sustain', unit: 'normalized', range: [0, 1], default: d.sustain}),
    p({path: prefix + '.release', label: label + ' release', unit: 'seconds', range: [0.005, 30], scale: 'log', default: d.release}),
    p({path: prefix + '.releaseCurve', label: label + ' release curve', unit: 'shape', range: [-1, 1], default: d.releaseCurve ?? 0.5})
  ];
}

function operator(X, n) {
  const o = X + '.pm.op' + n + '.';
  return [
    p({path: o + 'ratio', label: 'Operator ' + n + ' ratio', unit: 'ratio', range: [1 / 64, 64], scale: 'log', default: n === 2 ? 2 : 1}),
    p({path: o + 'level', label: 'Operator ' + n + ' carrier level', unit: 'gain', range: [0, 1], default: n === 1 ? 1 : 0.5}),
    p({path: o + 'offsetHz', label: 'Operator ' + n + ' fixed frequency offset', unit: 'hz', range: [-2000, 2000], default: 0}),
    p({path: o + 'index', label: 'Operator ' + n + ' modulation index (radians)', unit: 'normalized', range: [0, 32], default: n === 1 ? 0 : 1}),
    p({path: o + 'feedback', label: 'Operator ' + n + ' feedback (radians)', unit: 'normalized', range: [0, 1.5], default: 0}),
    p({path: o + 'expDecay', label: 'Operator ' + n + ' exponential decay time constant (0 = none)', unit: 'seconds', range: [0, 60], default: 0}),
    p({path: o + 'attack', label: 'Operator ' + n + ' attack', unit: 'seconds', range: [0.001, 20], scale: 'log', default: 0.002}),
    p({path: o + 'decay', label: 'Operator ' + n + ' decay', unit: 'seconds', range: [0.001, 30], scale: 'log', default: 0.6}),
    p({path: o + 'sustain', label: 'Operator ' + n + ' sustain', unit: 'normalized', range: [0, 1], default: 1}),
    p({path: o + 'release', label: 'Operator ' + n + ' release', unit: 'seconds', range: [0.005, 30], scale: 'log', default: 0.3})
  ];
}

function slot(X, defaults) {
  const name = X.toUpperCase();
  return [
    p({path: X + '.mode', label: 'Source ' + name + ' type', unit: 'enum', enumValues: ['off', 'wavetable', 'additive', 'pm', 'sample'], default: defaults.mode}),
    p({path: X + '.level', label: 'Source ' + name + ' level', unit: 'gain', range: [0, 1], default: defaults.level}),
    p({path: X + '.pan', label: 'Source ' + name + ' pan', unit: 'normalized', range: [-1, 1], default: 0}),
    p({path: X + '.ratio', label: 'Source ' + name + ' coarse ratio to the nominal pitch', unit: 'ratio', range: [1 / 16, 16], scale: 'log', default: 1}),
    p({path: X + '.cents', label: 'Source ' + name + ' fine offset', unit: 'cents', range: [-1200, 1200], default: 0}),
    p({path: X + '.phase', label: 'Source ' + name + ' start phase', unit: 'enum', enumValues: ['reset', 'random', 'free'], default: 'reset'}),
    p({path: X + '.table', label: 'Source ' + name + ' wavetable', unit: 'enum', enumValues: [...WAVETABLE_IDS, 'custom'], default: 'classic'}),
    p({path: X + '.position', label: 'Source ' + name + ' table position', unit: 'normalized', range: [0, 1], default: defaults.position ?? 0}),
    p({path: X + '.tilt', label: 'Source ' + name + ' harmonic tilt', unit: 'normalized', range: [-1, 1], default: 0}),
    p({path: X + '.oddEven', label: 'Source ' + name + ' odd/even balance', unit: 'normalized', range: [-1, 1], default: 0}),
    p({path: X + '.unison', label: 'Source ' + name + ' unison voices', unit: 'enum', enumValues: ['1', '2', '3', '4'], default: '1'}),
    p({path: X + '.unisonDetune', label: 'Source ' + name + ' unison detune (pitch offset)', unit: 'cents', range: [0, 100], default: 10}),
    p({path: X + '.unisonWidth', label: 'Source ' + name + ' unison stereo width', unit: 'normalized', range: [0, 1], default: 0.6}),
    p({path: X + '.cycle', label: 'Source ' + name + ' custom cycle', unit: 'data', validate: v => validateCycle(v, X + '.cycle'), default: null}),
    p({path: X + '.spectrum', label: 'Source ' + name + ' partials', unit: 'data', validate: v => validateHybridSpectrum(v, X + '.spectrum'), default: harmonicSpectrum(8)}),
    p({path: X + '.spectrumB', label: 'Source ' + name + ' morph target partials', unit: 'data', validate: v => optionalSpectrum(v, X + '.spectrumB'), default: null}),
    p({path: X + '.morph', label: 'Source ' + name + ' spectrum morph', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: X + '.pm.algorithm', label: 'Source ' + name + ' PM algorithm', unit: 'enum', enumValues: Object.keys(ALGORITHMS), default: '2>1'}),
    ...[1, 2, 3, 4].flatMap(n => operator(X, n)),
    p({path: X + '.pm.oversample', label: 'Source ' + name + ' PM oversampling', unit: 'enum', enumValues: ['1', '2'], default: '2'})
  ];
}

function lfo(n) {
  const o = 'lfo' + n + '.';
  return [
    p({path: o + 'shape', label: 'LFO ' + n + ' shape', unit: 'enum', enumValues: [...LFO_SHAPES], default: 'sine'}),
    p({path: o + 'rate', label: 'LFO ' + n + ' rate', unit: 'hz', range: [0.01, 40], scale: 'log', default: n === 1 ? 5 : 0.3}),
    p({path: o + 'sync', label: 'LFO ' + n + ' tempo sync (beats per cycle)', unit: 'enum', enumValues: ['off', ...Object.keys(SYNC_BEATS)], default: 'off'}),
    p({path: o + 'mode', label: 'LFO ' + n + ' phase (per voice or project time)', unit: 'enum', enumValues: ['voice', 'global'], default: 'voice'}),
    p({path: o + 'phase', label: 'LFO ' + n + ' start phase (cycles)', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: o + 'fadeIn', label: 'LFO ' + n + ' fade-in', unit: 'seconds', range: [0, 20], default: 0})
  ];
}

export const HYBRID = definition({
  definitionId: 'xs.hybrid', version: 1, engine: 'xs-hybrid', engineVersion: 1,
  name: 'Hybrid (XenSound Studio)',
  description: 'Two sources (wavetable, additive, phase modulation or sample) with sub and noise, filter, saturation, modulation matrix and effects.',
  parameters: [
    ...slot('a', {mode: 'wavetable', level: 0.8}), ...slot('b', {mode: 'off', level: 0.5}),
    p({path: 'sub.level', label: 'Sub oscillator level', unit: 'gain', range: [0, 1], default: 0}),
    p({path: 'sub.octave', label: 'Sub oscillator octave (below the nominal pitch)', unit: 'enum', enumValues: ['-1', '-2'], default: '-1'}),
    p({path: 'sub.wave', label: 'Sub oscillator waveform', unit: 'enum', enumValues: ['sine', 'triangle', 'square'], default: 'sine'}),
    p({path: 'sample.zones', label: 'Sample zones (Hz and dynamic ranges) for sources of type sample', unit: 'data', validate: validateZones,
      // The generated reference tone's seamless loop (assets.mjs generateReferenceTone: 10 × 2400 frames).
      default: validateZones([{assetId: 'xs.reference-tone', referenceHz: 220, loHz: 15, hiHz: 16001, loop: {start: 4800, end: 28800}}])}),
    p({path: 'noise.level', label: 'Noise level', unit: 'gain', range: [0, 1], default: 0}),
    p({path: 'noise.color', label: 'Noise colour', unit: 'enum', enumValues: ['white', 'pink'], default: 'white'}),
    p({path: 'filter.mode', label: 'Filter type', unit: 'enum', enumValues: ['off', 'lowpass', 'bandpass', 'highpass', 'notch'], default: 'off'}),
    p({path: 'filter.cutoff', label: 'Filter cutoff at the tracking reference', unit: 'hz', range: [20, 20000], scale: 'log', default: 4000}),
    p({path: 'filter.resonance', label: 'Filter resonance', unit: 'normalized', range: [0, 1], default: 0.1}),
    p({path: 'filter.keyTrack', label: 'Filter key tracking (0 fixed, 1 follows the actual Hz)', unit: 'normalized', range: [0, 1.5], default: 0.5}),
    p({path: 'filter.trackReference', label: 'Key-tracking reference frequency', unit: 'hz', range: [15, 16000], scale: 'log', default: 220}),
    p({path: 'filter.envAmount', label: 'Filter envelope amount', unit: 'cents', range: [-9600, 9600], default: 0}),
    p({path: 'drive.amount', label: 'Voice saturation', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: 'drive.oversample', label: 'Voice saturation oversampling', unit: 'enum', enumValues: ['1', '2'], default: '2'}),
    ...envelope('amp', 'Amplitude', {attack: 0.005, decay: 0.3, sustain: 0.85, release: 0.25}),
    ...envelope('fenv', 'Filter envelope', {attack: 0.005, decay: 0.4, sustain: 0.3, release: 0.3}),
    ...envelope('menv', 'Mod envelope', {attack: 0.01, decay: 0.8, sustain: 0, release: 0.3}),
    ...lfo(1), ...lfo(2),
    p({path: 'sh.rate', label: 'Sample-and-hold rate', unit: 'hz', range: [0.01, 40], scale: 'log', default: 6}),
    p({path: 'sh.sync', label: 'Sample-and-hold tempo sync (beats per step)', unit: 'enum', enumValues: ['off', ...Object.keys(SYNC_BEATS)], default: 'off'}),
    p({path: 'sh.smooth', label: 'Sample-and-hold glide (fraction of a step)', unit: 'normalized', range: [0, 1], default: 0}),
    ...[1, 2, 3, 4].map(n => p({path: 'macro' + n, label: 'Macro ' + n, unit: 'normalized', range: [0, 1], default: 0})),
    p({path: 'macros', label: 'Macro names', unit: 'data', validate: validateMacroNames, default: validateMacroNames(['Macro 1', 'Macro 2', 'Macro 3', 'Macro 4'])}),
    p({path: 'routes', label: 'Modulation routes', unit: 'data', validate: validateRoutes, default: validateRoutes([])}),
    p({path: 'fx.drive', label: 'Effect drive', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: 'fx.chorus.mix', label: 'Chorus mix', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: 'fx.chorus.rate', label: 'Chorus rate', unit: 'hz', range: [0.05, 5], scale: 'log', default: 0.5}),
    p({path: 'fx.chorus.depth', label: 'Chorus depth', unit: 'normalized', range: [0, 1], default: 0.4}),
    p({path: 'fx.delay.mix', label: 'Delay mix', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: 'fx.delay.sync', label: 'Delay time in beats (off: seconds)', unit: 'enum', enumValues: ['off', ...Object.keys(DELAY_BEATS)], default: '1/2'}),
    p({path: 'fx.delay.time', label: 'Delay time (seconds, when not synced)', unit: 'seconds', range: [0.01, 2], default: 0.375}),
    p({path: 'fx.delay.feedback', label: 'Delay feedback', unit: 'normalized', range: [0, 0.9], default: 0.35}),
    p({path: 'fx.delay.damping', label: 'Delay damping (low-pass in the loop)', unit: 'hz', range: [500, 20000], scale: 'log', default: 6000}),
    p({path: 'fx.delay.pingPong', label: 'Delay stereo ping-pong', unit: 'normalized', range: [0, 1], default: 0.5}),
    p({path: 'fx.reverb.mix', label: 'Reverb mix', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: 'fx.reverb.size', label: 'Reverb decay (seconds to −60 dB)', unit: 'seconds', range: [0.3, 8], default: 2}),
    p({path: 'fx.reverb.damping', label: 'Reverb damping', unit: 'normalized', range: [0, 1], default: 0.4}),
    p({path: 'fx.reverb.preDelay', label: 'Reverb pre-delay', unit: 'seconds', range: [0, 0.2], default: 0.02}),
    p({path: 'fx.trim', label: 'Output trim', unit: 'gain', range: [0, 4], default: 1}),
    p({path: 'nyquist.start', label: 'Nyquist taper start (fraction of sample rate)', unit: 'normalized', range: [0.3, 0.49], default: 0.40}),
    p({path: 'nyquist.end', label: 'Nyquist taper end (fraction of sample rate)', unit: 'normalized', range: [0.31, 0.5], default: 0.45}),
    p({path: 'output.level', label: 'Output level (loudness normalisation)', unit: 'gain', range: [0, 8], default: 1})
  ]
});

// ---- Cross-field checks and the compiled kernel configuration ----------------------------------------
const MODES = {off: 0, wavetable: 1, additive: 2, pm: 3, sample: 4};
const usesSamples = v => v['a.mode'] === 'sample' || v['b.mode'] === 'sample';
const sampleId = asset => 'sample:' + asset.manifest.assetId + ':' + asset.manifest.sha256;

/** Preflight for sample sources: every zone's asset must be registered (the engine's cost check calls it). */
export function requireSampleAssets(v) {
  if (!usesSamples(v)) return;
  for (const z of v['sample.zones']) if (!getSampleAsset(z.assetId))
    throw new RangeError('Sample asset ' + z.assetId + ' is unavailable (not loaded, or it failed its content-hash check).');
}
const PHASES = {reset: 0, random: 1, free: 2};
const envArray = (v, x) => [v[x + '.attack'], v[x + '.attackCurve'], v[x + '.decay'], v[x + '.decayCurve'], v[x + '.sustain'], v[x + '.release'], v[x + '.releaseCurve']];

/** Cross-field validation (atomic preflight: called from the cost model before any node exists). */
export function checkHybrid(v) {
  if (!(v['nyquist.end'] > v['nyquist.start'])) throw new RangeError('nyquist.end must be above nyquist.start.');
  for (const X of ['a', 'b']) if (v[X + '.mode'] === 'wavetable' && v[X + '.table'] === 'custom' && v[X + '.cycle'] === null)
    throw new RangeError('Source ' + X.toUpperCase() + ' uses a custom wavetable but has no custom cycle.');
  if (v['a.mode'] === 'off' && v['b.mode'] === 'off' && v['sub.level'] === 0 && v['noise.level'] === 0 &&
      !v.routes.some(r => r.destination === 'sub.level' || r.destination === 'noise.level'))
    throw new RangeError('The patch has no sound source: enable source A or B, the sub oscillator or noise.');
}

/** Table IDs a patch needs (catalogue IDs or custom content keys). */
export function hybridTableIds(v) {
  const ids = new Set();
  for (const X of ['a', 'b']) if (v[X + '.mode'] === 'wavetable') ids.add(v[X + '.table'] === 'custom' ? cycleKey(v[X + '.cycle']) : v[X + '.table']);
  if (v['sub.level'] > 0 || v.routes.some(r => r.destination === 'sub.level')) ids.add('classic');
  if (usesSamples(v)) for (const z of v['sample.zones']) { const a = getSampleAsset(z.assetId); if (a) ids.add(sampleId(a)); }
  return [...ids];
}

/** Build (or fetch from cache) every table a patch needs: [{id, table}]. Main thread only. */
export function hybridTables(v) {
  const out = [];
  for (const X of ['a', 'b']) if (v[X + '.mode'] === 'wavetable')
    out.push(v[X + '.table'] === 'custom' ? customTable(v[X + '.cycle']) : catalogueTable(v[X + '.table']));
  if (v['sub.level'] > 0 || v.routes.some(r => r.destination === 'sub.level')) out.push(catalogueTable('classic'));
  if (usesSamples(v)) for (const z of v['sample.zones']) {
    const a = getSampleAsset(z.assetId);
    if (a) out.push({id: sampleId(a), data: a.data, rate: a.manifest.sampleRate});
  }
  return [...new Map(out.map(t => [t.id, t])).values()];
}

function pairSpectra(a, b) {
  const A = a.partials, B = (b ?? a).partials, n = Math.max(A.length, B.length);
  const out = {n, ra: [], aa: [], pa: [], da: [], rb: [], ab: []};
  for (let i = 0; i < n; i++) {
    const x = A[i], y = B[i];
    // A partial missing on one side fades in or out at the other side's ratio.
    out.ra.push(x ? x.ratio : y.ratio); out.aa.push(x ? x.amplitude : 0); out.pa.push(x ? x.phase : y.phase); out.da.push(x ? x.decay : y.decay);
    out.rb.push(y ? y.ratio : x.ratio); out.ab.push(y ? y.amplitude : 0);
  }
  return out;
}

const compiled = new WeakMap();
/**
 * Compile resolved values into the kernel's static configuration (plain, structured-clonable).
 * The voice-specific fields (startFrame, startAge, gain, velocity, onsetHz, projectSeconds, clock,
 * seed) are added by the engine or the PCM harness.
 */
export function compileHybrid(v) {
  if (compiled.has(v)) return compiled.get(v);
  checkHybrid(v);
  const slots = ['a', 'b'].map(X => {
    const mode = MODES[v[X + '.mode']], s = {mode, level: v[X + '.level'], pan: v[X + '.pan'], ratio: v[X + '.ratio'], cents: v[X + '.cents'],
      phaseMode: PHASES[v[X + '.phase']]};
    if (mode === 1) s.wt = {tableId: v[X + '.table'] === 'custom' ? cycleKey(v[X + '.cycle']) : v[X + '.table'], position: v[X + '.position'],
      tilt: v[X + '.tilt'], oddEven: v[X + '.oddEven'], unison: Number(v[X + '.unison']), detune: v[X + '.unisonDetune'], width: v[X + '.unisonWidth']};
    if (mode === 2) s.add = {...pairSpectra(v[X + '.spectrum'], v[X + '.spectrumB']), morph: v[X + '.morph'], tilt: v[X + '.tilt']};
    if (mode === 3) {
      const alg = ALGORITHMS[v[X + '.pm.algorithm']], used = [...new Set([...alg.carriers, ...alg.edges.flat()])].sort((a, b) => a - b);
      const position = new Map(used.map((k, i) => [k, i]));
      const ops = used.map(k => {
        const o = X + '.pm.op' + (k + 1) + '.';
        return {ratio: v[o + 'ratio'], offsetHz: v[o + 'offsetHz'], level: v[o + 'level'], index: v[o + 'index'], feedback: v[o + 'feedback'],
          tau: v[o + 'expDecay'], carrier: alg.carriers.includes(k), env: [v[o + 'attack'], 0, v[o + 'decay'], 0.5, v[o + 'sustain'], v[o + 'release'], 0.5]};
      });
      const matrix = used.map(k => alg.edges.filter(([, t]) => t === k).map(([j]) => position.get(j)));
      // Modulators are evaluated before what they modulate: highest operator number first.
      const order = used.map((k, i) => [k, i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
      s.pm = {ops, matrix, order, oversample: Number(v[X + '.pm.oversample'])};
    }
    return s;
  });
  const sync = x => x === 'off' ? 0 : 1 / SYNC_BEATS[x];
  const routes = {src: [], dst: [], amount: [], pol: []};
  for (const r of v.routes) {
    routes.src.push(SRC_INDEX.get(r.source)); routes.dst.push(DEST_INDEX.get(r.destination));
    routes.amount.push(r.amount); routes.pol.push(POLARITIES.indexOf(r.polarity));
  }
  const stereo = slots.some((s, k) => s.mode !== 0 && (s.pan !== 0 || (s.mode === 1 && s.wt.unison > 1 && s.wt.width > 0))) ||
    v.routes.some(r => r.destination === 'a.pan' || r.destination === 'b.pan');
  const cfg = deepFreeze({
    slots, stereo,
    sub: {level: v['sub.level'], div: v['sub.octave'] === '-2' ? 4 : 2, frame: {sine: 0, triangle: 1, square: 3}[v['sub.wave']]},
    noise: {level: v['noise.level'], pink: v['noise.color'] === 'pink'},
    filter: {mode: {off: 0, lowpass: 1, bandpass: 2, highpass: 3, notch: 4}[v['filter.mode']], cutoff: v['filter.cutoff'], res: v['filter.resonance'],
      keyTrack: v['filter.keyTrack'], ref: v['filter.trackReference'], envAmount: v['filter.envAmount']},
    drive: {amount: v['drive.amount'], oversample: Number(v['drive.oversample'])},
    amp: envArray(v, 'amp'), fenv: envArray(v, 'fenv'), menv: envArray(v, 'menv'),
    lfos: [1, 2].map(n => ({shape: LFO_SHAPES.indexOf(v['lfo' + n + '.shape']), rate: v['lfo' + n + '.rate'], cpb: sync(v['lfo' + n + '.sync']),
      global: v['lfo' + n + '.mode'] === 'global', phase: v['lfo' + n + '.phase'], fade: v['lfo' + n + '.fadeIn']})),
    sh: {rate: v['sh.rate'], cpb: sync(v['sh.sync']), smooth: v['sh.smooth']},
    macros: [v.macro1, v.macro2, v.macro3, v.macro4],
    routes, taper: [v['nyquist.start'], v['nyquist.end']]
  });
  compiled.set(v, cfg);
  return cfg;
}

/** Velocity source: the event's dynamic (linear amplitude) relative to 0.28, clamped to [0, 1]. */
export const VELOCITY_REFERENCE = 0.28;
export const velocityOf = dynamic => Math.max(0, Math.min(1, dynamic / VELOCITY_REFERENCE));

/** 32-bit seed from the voice's string seed (FNV-1a). */
export function seedOf(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * The sample zone a voice plays (sources of type sample): chosen by the nominal Hz at the voice start
 * and the dynamic (definitions.mjs selectZone). Throws when no zone covers the request.
 */
export function voiceSample(v, hz, dynamic) {
  if (!usesSamples(v)) return null;
  const z = selectZone(v['sample.zones'], hz, dynamic);
  if (!z) throw new RangeError('No sample zone covers ' + hz.toFixed(3) + ' Hz at dynamic ' + dynamic.toFixed(3) + '.');
  const a = getSampleAsset(z.assetId);
  if (!a) throw new RangeError('Sample asset ' + z.assetId + ' is unavailable (not loaded, or it failed its content-hash check).');
  return {id: sampleId(a), referenceHz: z.referenceHz, gain: Math.pow(10, z.gainDb / 20), loop: z.loop ? [z.loop.start, z.loop.end] : null};
}

/** Full voice configuration for the kernel. */
export function voiceConfig(v, {startFrame = 0, startAge = 0, dynamic = 0.14, hz, projectSeconds = 0, clock = null, seed = 'voice'}) {
  return {...compileHybrid(v), startFrame, startAge, gain: dynamic * v['output.level'], velocity: velocityOf(dynamic), onsetHz: hz,
    projectSeconds, seed: seedOf(seed), clock: clock ?? {t: [], b: [], bpm: 120}, sample: voiceSample(v, hz, dynamic)};
}

// ---- Cost model (OVE; one basic oscillator voice = 1) --------------------------------------------------
// Constants are upper bounds of the kernel's measured cost relative to one basic oscillator voice
// (bench/hybrid-cost.mjs; docs/history/XENSOUND_STUDIO_ACCEPTANCE.md §Cost). Every term is charged
// whether or not a stage is audible at a given moment, so the preflight bounds the worst case of the
// patch: a stage that a route can open (sub.level, noise.level, drive, oddEven) is charged as open.
export const HYBRID_COST = freeze({base: 4, filter: 1, wavetableMember: 2.4, oddEvenMember: 1.5, additiveSlot: 2.4,
  additivePartial: 0.55, pmOperator: 2.4, sample: 3, sub: 3, noise: 3, drive: 3, driveOversampled: 11.5, route: 0.08, stereo: 1});

export function hybridCost(v) {
  checkHybrid(v);
  const C = HYBRID_COST, cfg = compileHybrid(v), routed = d => v.routes.some(r => r.destination === d);
  let cost = C.base;
  cfg.slots.forEach((s, i) => {
    const slot = i === 0 ? 'a.' : 'b.';
    if (s.mode === 1) cost += s.wt.unison * (C.wavetableMember + (s.wt.oddEven !== 0 || routed(slot + 'oddEven') ? C.oddEvenMember : 0));
    if (s.mode === 2) cost += C.additiveSlot + C.additivePartial * s.add.n;
    if (s.mode === 3) cost += C.pmOperator * s.pm.ops.length * (s.pm.oversample === 2 ? 2.5 : 1);
    if (s.mode === 4) cost += C.sample;
  });
  if (cfg.sub.level > 0 || routed('sub.level')) cost += C.sub;
  if (cfg.noise.level > 0 || routed('noise.level')) cost += C.noise;
  if (cfg.filter.mode !== 0) cost += C.filter;
  if (cfg.drive.amount > 0 || routed('drive')) cost += cfg.drive.oversample === 2 ? C.driveOversampled : C.drive;
  cost += C.route * cfg.routes.src.length;
  return cost + (cfg.stereo ? C.stereo : 0);
}

/** A short human rating for the browser and editor (bounded by the measured cost). */
export function costRating(ove) { return ove <= 8 ? 'light' : ove <= 16 ? 'moderate' : ove <= 28 ? 'heavy' : 'very heavy'; }

export {WAVETABLES, WAVETABLE_IDS};

// ---- Tail (seconds after the musical release until the instrument is silent) --------------------------
// Amp release plus the effect tails of the instance's rack: a delay decays by its feedback per repeat
// (time to −60 dB: n = ln 10⁻³ / ln fb repeats; synced delays use the 60 bpm bound of a beat), a
// reverb by its decay time plus pre-delay. Bounded by the shell's 30 s tail limit downstream.
export const TAIL_REFERENCE_BPM = 60;
export function hybridTail(v) {
  let fx = v['fx.chorus.mix'] > 0 ? 0.05 : 0;
  if (v['fx.delay.mix'] > 0) {
    const seconds = v['fx.delay.sync'] === 'off' ? v['fx.delay.time'] : DELAY_BEATS[v['fx.delay.sync']] * 60 / TAIL_REFERENCE_BPM;
    const fb = v['fx.delay.feedback'], repeats = fb > 0 ? Math.log(1e-3) / Math.log(fb) : 0;
    fx = Math.max(fx, seconds * (1 + repeats));
  }
  if (v['fx.reverb.mix'] > 0) fx = Math.max(fx, v['fx.reverb.size'] + v['fx.reverb.preDelay']);
  return Math.min(30, v['amp.release'] + fx);
}
