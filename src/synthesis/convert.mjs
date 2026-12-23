// XenSound — conversion of the retired instrument definitions to xs.hybrid@1 (decision D-049).
//
// One synthesis engine plays everything: xs.subtractive, xs.additive, xs.fm, xs.pm and xs.sample
// instruments (saved projects, presets, library patches) are converted to equivalent hybrid patches.
// The definitions stay registered as data so old instruments still validate; the shell converts them
// on the way to the engine (registry instance adapter), and apps can convert explicitly with
// toHybrid() to save the result. xs.basic-oscillator is not converted: it is the plain tone path.
//
// What maps exactly: additive spectra (amplitudes, ratios, phases, decays), PM/FM operator graphs
// (algorithm, ratios, fixed offsets, indices, feedback, exponential decays; an FM index I equals a PM
// index of I radians for the same spectrum), envelopes (same law, D-017), the biquad filter types (the
// SVF has the same analogue prototype), key tracking and the filter envelope, sample zones and loops.
// What is approximated, and reported in `losses`: a third subtractive oscillator that is neither a
// sub-octave nor a detuned copy (unison), filter Q outside 0.5–16.7, FM operator bias, FM fixed-Hz
// index tracking during glides, oscillator ratios outside 1/16–16.
import {resolveValues, instantiate} from '../instruments/instrument.mjs';
import {getDefinition} from '../instruments/definitions.mjs';
import {pulseCoefficients, harmonicCoefficients} from '../instruments/waves.mjs';
import {HYBRID} from './hybrid/definition.mjs';
import {CYCLE_FORMAT, validateCycle} from './hybrid/tables.mjs';

export const LEGACY_DEFINITIONS = Object.freeze(['xs.subtractive', 'xs.additive', 'xs.fm', 'xs.pm', 'xs.sample']);
export const isLegacyDefinition = id => LEGACY_DEFINITIONS.includes(id);

const SINE_RMS = Math.SQRT1_2;              // hybrid table frames are normalised to a unit sine's RMS
const CLASSIC = {sine: 0, triangle: 1 / 3, sawtooth: 2 / 3, square: 1};
const ENV = ['attack', 'attackCurve', 'decay', 'decayCurve', 'sustain', 'release', 'releaseCurve'];
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;

function envelope(values, from, to = from) {
  const out = {};
  for (const k of ENV) {
    const spec = HYBRID.byPath.get(to + '.' + k), [lo, hi] = spec.range;
    out[to + '.' + k] = clamp(values[from + '.' + k], lo, hi);
  }
  return out;
}

// One cycle (4096 points) of a Web Audio PeriodicWave with default normalisation (peak 1).
function periodicCycle({real, imag}, n = 4096) {
  const x = new Float64Array(n);
  for (let k = 1; k < real.length; k++) {
    if (real[k] === 0 && imag[k] === 0) continue;
    for (let i = 0; i < n; i++) { const a = 2 * Math.PI * k * i / n; x[i] += real[k] * Math.cos(a) + imag[k] * Math.sin(a); }
  }
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) for (let i = 0; i < n; i++) x[i] /= peak;
  return x;
}
const rmsOf = x => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

// Web Audio's built-in sawtooth and square are their Fourier series normalised to peak 1; the series
// overshoots by the Gibbs factor (1.17898 at full bandwidth), so they are that much quieter than the
// ideal waves. The triangle series has no overshoot.
const GIBBS = 1.178979744;

/** RMS of the oscillator waveform the subtractive engine played (OscillatorNode or normalised PeriodicWave). */
export function nativeWaveRms(wave, {pulseWidth = 0.5, harmonics = [1]} = {}) {
  if (wave === 'sine') return SINE_RMS;
  if (wave === 'triangle') return 1 / Math.sqrt(3);
  if (wave === 'sawtooth') return 1 / Math.sqrt(3) / GIBBS;
  if (wave === 'square') return 1 / GIBBS;
  if (wave === 'pulse') return rmsOf(periodicCycle(pulseCoefficients(pulseWidth)));
  if (wave === 'custom') return rmsOf(periodicCycle(harmonicCoefficients(harmonics)));
  throw new RangeError('Unknown oscillator waveform ' + wave + '.');
}

// A custom hybrid cycle (2048 samples) holding a pulse or custom-harmonic waveform.
function cycleFor(osc) {
  const coefficients = osc.wave === 'pulse' ? pulseCoefficients(osc.pulseWidth, 512) : harmonicCoefficients(osc.harmonics);
  const x = periodicCycle(coefficients, 2048);
  return validateCycle({format: CYCLE_FORMAT, name: osc.wave === 'pulse' ? 'Pulse ' + Math.round(osc.pulseWidth * 100) + ' %' : 'Custom harmonics',
    frames: [Array.from(x, v => Math.round(v * 1e6) / 1e6)]});
}

const waveKey = o => o.wave === 'pulse' ? 'pulse:' + o.pulseWidth : o.wave === 'custom' ? 'custom:' + o.harmonics.join(',') : o.wave;

function fromSubtractive(v, losses) {
  const oscs = [1, 2, 3].map(n => ({n, wave: v['osc' + n + '.wave'], pulseWidth: v['osc' + n + '.pulseWidth'], harmonics: v['osc' + n + '.harmonics'],
    level: v['osc' + n + '.level'], ratio: v['osc' + n + '.ratio'], detune: v['osc' + n + '.detune']})).filter(o => o.level > 0);
  for (const o of oscs) o.amp = o.level * nativeWaveRms(o.wave, o) / SINE_RMS;
  const out = {'a.mode': 'off', 'b.mode': 'off', 'a.level': 0, 'b.level': 0, 'sub.level': 0};
  // A sub-octave sine, triangle or square becomes the sub oscillator.
  let sub = null;
  const subIndex = oscs.findIndex(o => (o.ratio === 0.5 || o.ratio === 0.25) && o.detune === 0 && ['sine', 'triangle', 'square'].includes(o.wave));
  if (subIndex >= 0 && oscs.length > 1) sub = oscs.splice(subIndex, 1)[0];
  // Detuned copies of one waveform at one ratio become a unison source (incoherent: powers add).
  const groups = [];
  for (const o of oscs) {
    const g = groups.find(x => x.key === waveKey(o) && x.ratio === o.ratio);
    if (g) g.members.push(o); else groups.push({key: waveKey(o), ratio: o.ratio, members: [o], first: o});
  }
  for (const g of groups) {
    const d = g.members.map(o => o.detune), lo = Math.min(...d), hi = Math.max(...d);
    const coherent = g.members.length > 1 && hi === lo;
    g.cents = (lo + hi) / 2;
    g.unison = coherent ? 1 : Math.min(4, g.members.length);
    g.spread = (hi - lo) / 2;
    g.amp = coherent ? g.members.reduce((s, o) => s + o.amp, 0) : Math.sqrt(g.members.reduce((s, o) => s + o.amp * o.amp, 0));
    if (g.spread > 100) {   // wider than the unison range: keep the loudest member alone
      const loudest = g.members.reduce((a, b) => b.amp > a.amp ? b : a);
      losses.push('Oscillators ' + g.members.map(o => o.n).join(', ') + ' are detuned by more than ±100 cents; only oscillator ' + loudest.n + ' is kept.');
      Object.assign(g, {members: [loudest], cents: loudest.detune, unison: 1, spread: 0, amp: loudest.amp});
    }
  }
  groups.sort((a, b) => a.first.n - b.first.n);
  if (groups.length > 2) {
    const keep = [...groups].sort((a, b) => b.amp - a.amp).slice(0, 2);
    for (const g of groups) if (!keep.includes(g)) losses.push('Oscillator ' + g.members.map(o => o.n).join('+') + ' (' + g.key + ') does not fit the two hybrid sources and is left out.');
    groups.splice(0, groups.length, ...groups.filter(g => keep.includes(g)));
  }
  // Levels: hybrid source levels are at most 1, so the largest amplitude moves into output.level.
  const noiseAmp = v['noise.level'] * 2;        // subtractive noise RMS 0.577 × level; hybrid noise RMS 0.289 × level
  const scale = Math.max(1, ...groups.map(g => g.amp), sub ? sub.amp : 0, noiseAmp);
  groups.forEach((g, i) => {
    const X = 'ab'[i], o = g.first;
    if (o.ratio < 1 / 16 || o.ratio > 16) losses.push('Oscillator ' + o.n + ' ratio ' + o.ratio + ' is outside the hybrid range 1/16–16 and is clamped.');
    Object.assign(out, {[X + '.mode']: 'wavetable', [X + '.level']: g.amp / scale, [X + '.ratio']: clamp(o.ratio, 1 / 16, 16),
      [X + '.cents']: clamp(g.cents, -1200, 1200), [X + '.unison']: String(g.unison), [X + '.unisonDetune']: clamp(g.spread, 0, 100),
      [X + '.unisonWidth']: 0, [X + '.phase']: 'reset'});
    if (o.wave in CLASSIC) Object.assign(out, {[X + '.table']: 'classic', [X + '.position']: CLASSIC[o.wave]});
    else Object.assign(out, {[X + '.table']: 'custom', [X + '.cycle']: cycleFor(o)});
  });
  if (sub) Object.assign(out, {'sub.level': sub.amp / scale, 'sub.octave': sub.ratio === 0.25 ? '-2' : '-1', 'sub.wave': sub.wave});
  if (!groups.length && !sub) out['a.mode'] = 'off';
  out['noise.level'] = clamp(noiseAmp / scale, 0, 1);
  out['noise.color'] = 'white';
  const type = v['filter.type'];
  out['filter.mode'] = type;
  if (type !== 'off') {
    const q = v['filter.resonance'], res = (1 - 1 / (2 * q)) / 0.97;
    if (res < 0 || res > 1) losses.push('Filter Q ' + q.toFixed(3) + ' is outside the hybrid range 0.5–16.7 and is clamped.');
    Object.assign(out, {'filter.cutoff': clamp(v['filter.cutoff'], 20, 20000), 'filter.resonance': clamp(res, 0, 1),
      'filter.keyTrack': v['filter.keyTrack'], 'filter.trackReference': v['filter.trackReference'], 'filter.envAmount': v['filter.envAmount'],
      ...envelope(v, 'fenv')});
  }
  out['output.level'] = clamp(v['output.level'] * scale, 0, 8);
  if (v['output.level'] * scale > 8) losses.push('Output level above the hybrid maximum is clamped.');
  return out;
}

function fromAdditive(v) {
  return {'a.mode': 'additive', 'a.level': 1, 'a.tilt': 0, 'a.spectrum': v.spectrum, 'a.spectrumB': null, 'a.morph': 0,
    'nyquist.start': v['nyquist.start'], 'nyquist.end': v['nyquist.end'], 'output.level': v['output.level']};
}

function fromOperators(v, kind, losses) {
  const out = {'a.mode': 'pm', 'a.level': 1, 'a.pm.algorithm': v.algorithm, 'a.pm.oversample': '2',
    'nyquist.start': v['nyquist.start'], 'nyquist.end': v['nyquist.end'], 'output.level': v['output.level']};
  for (let n = 1; n <= 4; n++) {
    const o = 'op' + n + '.', h = 'a.pm.op' + n + '.';
    Object.assign(out, {[h + 'ratio']: v[o + 'ratio'], [h + 'offsetHz']: v[o + 'offsetHz'], [h + 'level']: v[o + 'level'],
      [h + 'index']: v[o + 'index'], [h + 'expDecay']: v[o + 'decay'], [h + 'feedback']: kind === 'pm' ? v[o + 'feedback'] : 0,
      // The retired engines had no per-operator envelope: hold each operator until the voice has ended.
      [h + 'attack']: 0.001, [h + 'decay']: 0.001, [h + 'sustain']: 1, [h + 'release']: 30});
    if (v[o + 'bias'] !== 0) losses.push('Operator ' + n + ' bias (' + v[o + 'bias'] + ') has no hybrid equivalent and is left out.');
  }
  if (kind === 'fm' && v['index.tracking'] === 'fixed-hz')
    losses.push('FM fixed-Hz modulation depth becomes a constant index: the timbre no longer changes during glides.');
  return out;
}

function fromSample(v) {
  return {'a.mode': 'sample', 'a.level': 1, 'sample.zones': v.zones, 'output.level': v['output.level']};
}

/**
 * Hybrid values for a legacy instrument's resolved values: {values, losses}. `values` is complete
 * (every hybrid parameter resolved); `losses` lists what could not be carried over exactly.
 */
export function convertValues(definitionId, values) {
  const losses = [];
  let over;
  if (definitionId === 'xs.subtractive') over = fromSubtractive(values, losses);
  else if (definitionId === 'xs.additive') over = fromAdditive(values);
  else if (definitionId === 'xs.fm') over = fromOperators(values, 'fm', losses);
  else if (definitionId === 'xs.pm') over = fromOperators(values, 'pm', losses);
  else if (definitionId === 'xs.sample') over = fromSample(values);
  else throw new RangeError(definitionId + ' is not a legacy definition.');
  // Every legacy definition has an amplitude envelope with the same law.
  return {values: resolveValues(HYBRID, {...over, ...envelope(values, 'amp')}), losses: Object.freeze(losses)};
}

const converted = new WeakMap();
/**
 * A hybrid instance equivalent to `instance` (same instanceId and name), or the instance itself when
 * it is not legacy. Returns {instance, losses, converted}.
 */
export function toHybrid(instance) {
  const id = instance?.definition?.id;
  if (!isLegacyDefinition(id)) return {instance, losses: Object.freeze([]), converted: false};
  if (Object.isFrozen(instance) && converted.has(instance)) return converted.get(instance);
  const values = resolveValues(getDefinition(id, instance.definition.version), instance.values);
  const r = convertValues(id, values);
  const result = Object.freeze({instance: instantiate({definition: {id: 'xs.hybrid', version: 1}, values: r.values},
    {instanceId: instance.instanceId, name: instance.name}), losses: r.losses, converted: true});
  if (Object.isFrozen(instance)) converted.set(instance, result);
  return result;
}
