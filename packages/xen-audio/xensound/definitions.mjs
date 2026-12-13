// B.05.3–B.05.5 instrument definitions of the xensound layer (registered by xensound/index.mjs).
// Pure data and validators; engines implement them in xensound/engines/*.
import {defineParameter as p} from '../sound/params.mjs';
import {definition} from '../sound/definitions.mjs';
import {harmonicSpectrum, validateSpectrum} from './spectra.mjs';

const freeze = Object.freeze;

function envelope(prefix, label, d) {
  return [
    p({path: prefix + '.attack', label: label + ' attack', unit: 'seconds', range: [0.001, 20], scale: 'log', default: d.attack}),
    p({path: prefix + '.attackCurve', label: label + ' attack curve', unit: 'shape', range: [-1, 1], default: 0}),
    p({path: prefix + '.decay', label: label + ' decay', unit: 'seconds', range: [0.001, 30], scale: 'log', default: d.decay}),
    p({path: prefix + '.decayCurve', label: label + ' decay curve', unit: 'shape', range: [-1, 1], default: 0.5}),
    p({path: prefix + '.sustain', label: label + ' sustain', unit: 'normalized', range: [0, 1], default: d.sustain}),
    p({path: prefix + '.release', label: label + ' release', unit: 'seconds', range: [0.005, 30], scale: 'log', default: d.release}),
    p({path: prefix + '.releaseCurve', label: label + ' release curve', unit: 'shape', range: [-1, 1], default: 0})
  ];
}

const nyquist = () => [
  p({path: 'nyquist.start', label: 'Nyquist taper start (fraction of sample rate)', unit: 'normalized', range: [0.3, 0.49], default: 0.40}),
  p({path: 'nyquist.end', label: 'Nyquist taper end (fraction of sample rate)', unit: 'normalized', range: [0.31, 0.5], default: 0.45})
];
const output = () => p({path: 'output.level', label: 'Output level (loudness normalisation)', unit: 'gain', range: [0, 8], default: 1});
const runtime = (label = 'Runtime', fallback = 'native') => p({path: 'runtime', label, unit: 'enum', enumValues: ['native', 'worklet'], default: fallback});

/** Cross-parameter checks shared by engines; called from the engines' cost functions (atomic preflight). */
export function checkNyquist(values) {
  if (!(values['nyquist.end'] > values['nyquist.start'])) throw new RangeError('nyquist.end must be above nyquist.start.');
}

/**
 * xs.additive@1 — additive synthesis of an arbitrary spectrum (B.05.3). Every partial follows the
 * nominal trajectory times its ratio, with its own amplitude, phase and optional exponential decay,
 * a smooth Nyquist taper, and the voice amplitude envelope. `runtime` chooses native oscillators or
 * the AudioWorklet sine bank explicitly; an unavailable runtime is an error, never a substitution.
 */
export const ADDITIVE = definition({
  definitionId: 'xs.additive', version: 1, engine: 'xs-additive', engineVersion: 1,
  name: 'Additive',
  description: 'Sum of partials at arbitrary ratios to the nominal pitch: harmonic, tuning-derived, inharmonic or measured spectra.',
  parameters: [
    p({path: 'spectrum', label: 'Spectrum (partials)', unit: 'data', validate: validateSpectrum, default: harmonicSpectrum(8)}),
    // Default worklet (D-027, D-034): cheaper than native above one partial in every measured engine.
    runtime('Runtime (native oscillators or worklet sine bank)', 'worklet'),
    ...envelope('amp', 'Amplitude', {attack: 0.01, decay: 0.2, sustain: 1, release: 0.15}),
    ...nyquist(), output()
  ]
});

// ---- Operator synthesis (B.05.4) ------------------------------------------------------------
/** Operator routings: edges [modulator, target]; operator indices are 0-based (operator 1 = 0). */
export const ALGORITHMS = freeze({
  '2>1': freeze({carriers: [0], edges: [[1, 0]]}),
  '3>2>1': freeze({carriers: [0], edges: [[1, 0], [2, 1]]}),
  '4>3>2>1': freeze({carriers: [0], edges: [[1, 0], [2, 1], [3, 2]]}),
  '2+3>1': freeze({carriers: [0], edges: [[1, 0], [2, 0]]}),
  '2+3+4>1': freeze({carriers: [0], edges: [[1, 0], [2, 0], [3, 0]]}),
  '2>1,4>3': freeze({carriers: [0, 2], edges: [[1, 0], [3, 2]]}),
  '1+2+3+4': freeze({carriers: [0, 1, 2, 3], edges: []})
});

function operator(n, {ratio = 1, level = 0, index = 0} = {}) {
  const o = 'op' + n + '.';
  return [
    p({path: o + 'ratio', label: 'Operator ' + n + ' frequency ratio', unit: 'ratio', range: [1 / 64, 64], scale: 'log', default: ratio}),
    p({path: o + 'offsetHz', label: 'Operator ' + n + ' fixed frequency offset', unit: 'hz', range: [-2000, 2000], default: 0}),
    p({path: o + 'level', label: 'Operator ' + n + ' output level (carriers)', unit: 'gain', range: [0, 1], default: level}),
    p({path: o + 'index', label: 'Operator ' + n + ' modulation index (as a modulator)', unit: 'normalized', range: [0, 32], default: index}),
    p({path: o + 'bias', label: 'Operator ' + n + ' DC bias added to its modulating output', unit: 'normalized', range: [-1, 1], default: 0}),
    p({path: o + 'decay', label: 'Operator ' + n + ' exponential decay time constant (0 = none)', unit: 'seconds', range: [0, 60], default: 0})
  ];
}

const operators = () => [...operator(1, {level: 1}), ...operator(2, {index: 1}), ...operator(3), ...operator(4)];
const algorithm = () => p({path: 'algorithm', label: 'Operator algorithm', unit: 'enum', enumValues: Object.keys(ALGORITHMS), default: '2>1'});

/**
 * xs.fm@1 — native frequency modulation: modulator output × depth (Hz) drives the carrier's
 * frequency. With `index.tracking` = 'tracked' the depth follows the modulator frequency along the
 * nominal trajectory, so the index I = Δf/fm stays constant during glides; 'fixed-hz' keeps the
 * onset depth in Hz, so the index changes as the pitch moves (classic FM behaviour, for comparison).
 */
export const FM = definition({
  definitionId: 'xs.fm', version: 1, engine: 'xs-fm', engineVersion: 1,
  name: 'FM (frequency modulation)',
  description: 'Native frequency modulation with up to four operators; the nominal pitch sets the carrier.',
  parameters: [algorithm(), ...operators(),
    p({path: 'index.tracking', label: 'Modulation depth follows the pitch (constant index)', unit: 'enum', enumValues: ['tracked', 'fixed-hz'], default: 'tracked'}),
    ...envelope('amp', 'Amplitude', {attack: 0.005, decay: 0.3, sustain: 0.8, release: 0.12}), ...nyquist(), output()]
});

/**
 * xs.pm@1 — phase modulation (DX-style "FM") in the AudioWorklet runtime: modulator outputs add to
 * the carrier's phase, the index is in radians and stays constant along any glide. Operator 2..4
 * feedback is available here (native nodes cannot express it).
 */
export const PM = definition({
  definitionId: 'xs.pm', version: 1, engine: 'xs-pm', engineVersion: 1,
  name: 'PM (phase modulation)',
  description: 'Phase modulation with up to four operators and operator feedback (AudioWorklet runtime).',
  parameters: [algorithm(), ...operators(),
    ...[1, 2, 3, 4].map(n => p({path: 'op' + n + '.feedback', label: 'Operator ' + n + ' self-feedback (radians)', unit: 'normalized', range: [0, 1.5], default: 0})),
    ...envelope('amp', 'Amplitude', {attack: 0.005, decay: 0.3, sustain: 0.8, release: 0.12}), ...nyquist(), output()]
});

export function operatorTable(values, withFeedback = false) {
  const alg = ALGORITHMS[values.algorithm];
  const used = new Set([...alg.carriers, ...alg.edges.flat()]);
  return {alg, used, ops: [0, 1, 2, 3].map(k => {
    const o = 'op' + (k + 1) + '.';
    return {k, ratio: values[o + 'ratio'], offsetHz: values[o + 'offsetHz'], level: values[o + 'level'], index: values[o + 'index'],
      bias: values[o + 'bias'], decay: values[o + 'decay'], feedback: withFeedback ? values[o + 'feedback'] : 0,
      carrier: alg.carriers.includes(k), used: used.has(k)};
  })};
}

// ---- Sample-based instruments (B.05.5) --------------------------------------------------------
const ASSET_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;

/**
 * Zones select a sample by the nominal frequency in Hz at the voice start and by dynamic; no key
 * numbers or 12-EDO assumptions. referenceHz is the frequency the recording sounds at playback rate 1.
 */
export function validateZones(list, path = 'zones') {
  if (!Array.isArray(list) || list.length < 1 || list.length > 128) throw new RangeError(path + ': 1–128 zones required.');
  const zones = list.map((z, i) => {
    const where = path + '[' + i + ']: ';
    if (!z || typeof z !== 'object') throw new RangeError(where + 'zone must be an object.');
    const {assetId, referenceHz, loHz, hiHz} = z, loDynamic = z.loDynamic ?? 0, hiDynamic = z.hiDynamic ?? 1, gainDb = z.gainDb ?? 0;
    if (typeof assetId !== 'string' || !ASSET_ID.test(assetId)) throw new RangeError(where + 'invalid assetId.');
    for (const [name, v, lo, hi] of [['referenceHz', referenceHz, 1, 24000], ['loHz', loHz, 1, 24000], ['hiHz', hiHz, 1, 24000],
      ['loDynamic', loDynamic, 0, 1], ['hiDynamic', hiDynamic, 0, 1], ['gainDb', gainDb, -60, 24]])
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new RangeError(where + name + ' must lie in [' + lo + ', ' + hi + '].');
    if (!(hiHz > loHz)) throw new RangeError(where + 'hiHz must exceed loHz.');
    if (!(hiDynamic >= loDynamic)) throw new RangeError(where + 'hiDynamic must not be below loDynamic.');
    let loop = null;
    if (z.loop) {
      const {start, end} = z.loop;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start + 16)
        throw new RangeError(where + 'loop needs integer frames with end > start + 16.');
      loop = {start, end};
    }
    return {assetId, referenceHz, loHz, hiHz, loDynamic, hiDynamic, gainDb, loop};
  });
  return deepFreeze(zones);
}

function deepFreeze(v) {
  if (v && typeof v === 'object') { for (const x of Object.values(v)) deepFreeze(x); Object.freeze(v); }
  return v;
}

/**
 * Deterministic zone selection: zones containing (hz, dynamic) with loHz <= hz < hiHz and
 * loDynamic <= dynamic <= hiDynamic; ties go to the narrowest Hz range, then the lowest loHz,
 * then the assetId. Returns null when no zone covers the request (the voice is rejected).
 */
export function selectZone(zones, hz, dynamic) {
  const candidates = zones.filter(z => hz >= z.loHz && hz < z.hiHz && dynamic >= z.loDynamic && dynamic <= z.hiDynamic);
  candidates.sort((a, b) => (a.hiHz / a.loHz) - (b.hiHz / b.loHz) || a.loHz - b.loHz || (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
  return candidates[0] ?? null;
}

export const SAMPLE = definition({
  definitionId: 'xs.sample', version: 1, engine: 'xs-sample', engineVersion: 1,
  name: 'Sample player',
  description: 'Recorded or generated samples chosen by frequency zones in Hz and transposed along the nominal trajectory.',
  parameters: [
    p({path: 'zones', label: 'Sample zones (Hz and dynamic ranges)', unit: 'data', validate: validateZones,
      // The generated reference tone's seamless loop (assets.mjs generateReferenceTone: 10 × 2400 frames).
      default: validateZones([{assetId: 'xs.reference-tone', referenceHz: 220, loHz: 15, hiHz: 16001, loop: {start: 4800, end: 28800}}])}),
    runtime('Runtime (native buffer source, k-rate pitch; or worklet, per-sample pitch)'),
    ...envelope('amp', 'Amplitude', {attack: 0.003, decay: 0.2, sustain: 1, release: 0.15}), output()
  ]
});

export const XENSOUND_DEFINITIONS = freeze([ADDITIVE, FM, PM, SAMPLE]);
