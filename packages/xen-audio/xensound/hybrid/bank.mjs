// XenSound Studio — factory bank for xs.hybrid@1: Init, 12 reference patches, 80 originals in eight
// families, and the 21 Classic and Spectral patches converted from the retired engines. Descriptions state design intentions, not listening results (listening acceptance is the
// owner's, docs/history/XENSOUND_STUDIO_ACCEPTANCE.md).
//
// Every entry carries a stable ID (never reused), name, family, description, tags, four named macros
// (routes in the patch itself), a register {lo, hi, root} in Hz, a preview phrase and chord (ratios to
// the root; xenharmonic entries use their own tuning, with exact interval provenance where the tuning
// is just), a cost rating and a calibrated level. Calibration (bank-calibration.mjs, measured in a real
// browser by tests/calibrate-hybrid.mjs): the single-note preview (root, 1.6 s, dynamic 0.14, effects
// included) has integrated loudness −23 LUFS (BS.1770-4) unless the chord or phrase preview (dynamic
// 0.14) would exceed −1 dBTP, in which case the level is lowered to meet that ceiling. The factor scales
// `output.level` (a linear stage) unless the patch uses the effect drive (nonlinear before trim), in
// which case it scales `fx.trim`.
import '../register.mjs';
import {validatePreset, resolveValues} from '../../sound/instrument.mjs';
import * as XM from '../../../xen-math/index.mjs';
import {harmonicSpectrum, selectedHarmonicSpectrum, mappedSpectrum, stretchedSpectrum, freeBarSpectrum, validateSpectrum} from '../spectra.mjs';
import {HYBRID, hybridCost, costRating} from './definition.mjs';
import {BANK_CALIBRATION} from './bank-calibration.mjs';
import {LEGACY_PRESETS} from '../legacy-presets.mjs';
import {convertValues} from '../convert.mjs';

const freeze = Object.freeze;
const HY = freeze({id: 'xs.hybrid', version: 1});

// ---- Spectra with exact provenance --------------------------------------------------------------------
function ratioKey(n, d) {
  return XM.intervalValueKey(XM.normalizeIntervalValue(XM.makeRationalExpr(XM.BigRational.from(BigInt(n), BigInt(d)))));
}
/** Just-intonation partials [[n, d, amplitude, decay?], …] with exact provenance. */
export function jiSpectrum(list, method = 'JI partials') {
  return validateSpectrum({method, partials: list.map(([n, d, amplitude, decay = 0]) => {
    const key = ratioKey(n, d);
    return {ratio: n / d, amplitude, decay, provenance: {kind: 'exact', key, text: n + '/' + d}};
  })});
}
const ed = (divisions, period) => ({kind: 'ed', divisions, period});

// ---- Value helpers ----------------------------------------------------------------------------------------
const pre = (p, o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [p + '.' + k, v]));
const amp = (attack, decay, sustain, release, curves = {}) => pre('amp', {attack, decay, sustain, release, ...curves});
const fenv = (attack, decay, sustain, release) => pre('fenv', {attack, decay, sustain, release});
const menv = (attack, decay, sustain, release) => pre('menv', {attack, decay, sustain, release});
const lp = (cutoff, resonance = 0.1, envAmount = 0, keyTrack = 0.5) => ({'filter.mode': 'lowpass', 'filter.cutoff': cutoff, 'filter.resonance': resonance, 'filter.envAmount': envAmount, 'filter.keyTrack': keyTrack});
const bp = (cutoff, resonance = 0.3, envAmount = 0, keyTrack = 0.5) => ({...lp(cutoff, resonance, envAmount, keyTrack), 'filter.mode': 'bandpass'});
const hp = (cutoff, resonance = 0.1, envAmount = 0, keyTrack = 0.5) => ({...lp(cutoff, resonance, envAmount, keyTrack), 'filter.mode': 'highpass'});
const wt = (X, table, position = 0, extra = {}) => ({[X + '.mode']: 'wavetable', [X + '.table']: table, [X + '.position']: position, ...pre(X, extra)});
const add = (X, spectrum, extra = {}) => ({[X + '.mode']: 'additive', [X + '.spectrum']: spectrum, ...pre(X, extra)});
/** PM source: ops {n: {ratio, level, index, feedback, attack, decay, sustain, release}}. */
const pm = (X, algorithm, ops, extra = {}) => {
  const out = {[X + '.mode']: 'pm', [X + '.pm.algorithm']: algorithm, ...pre(X, extra)};
  for (const [n, o] of Object.entries(ops)) Object.assign(out, pre(X + '.pm.op' + n, o));
  return out;
};
const lfo = (n, shape, rate, extra = {}) => pre('lfo' + n, {shape, rate, ...extra});
const r = (source, destination, amount, polarity = 'natural') => ({source, destination, amount, polarity});
const fx = o => pre('fx', o);
const delay = (mix, sync = '1/2', feedback = 0.35, extra = {}) => fx({'delay.mix': mix, 'delay.sync': sync, 'delay.feedback': feedback, ...pre('delay', extra)});
const reverb = (mix, size = 2, extra = {}) => fx({'reverb.mix': mix, 'reverb.size': size, ...pre('reverb', extra)});
const chorus = (mix, rate = 0.5, depth = 0.4) => fx({'chorus.mix': mix, 'chorus.rate': rate, 'chorus.depth': depth});

// ---- Preview material: [ratio, start s, duration s] -----------------------------------------------------
const PHRASE = {
  bass: [[1, 0, 0.35], [1, 0.45, 0.2], [4 / 3, 0.7, 0.35], [3 / 2, 1.1, 0.6]],
  keys: [[1, 0, 1.4], [5 / 4, 0.25, 1.15], [3 / 2, 0.5, 0.9], [2, 0.75, 0.9]],
  lead: [[1, 0, 0.3], [9 / 8, 0.3, 0.3], [5 / 4, 0.6, 0.3], [3 / 2, 0.9, 0.9]],
  pad: [[1, 0, 2.6], [5 / 4, 0.1, 2.5], [3 / 2, 0.2, 2.4]],
  pluck: [[1, 0, 0.25], [3 / 2, 0.2, 0.25], [2, 0.4, 0.25], [5 / 2, 0.6, 0.25], [3, 0.8, 0.6]],
  brass: [[1, 0, 1.6], [5 / 4, 0, 1.6], [3 / 2, 0, 1.6]],
  rhythm: [[1, 0, 0.12], [1, 0.25, 0.12], [3 / 2, 0.5, 0.12], [1, 0.75, 0.12], [2, 1, 0.3]],
  fx: [[1, 0, 1.6]]
};
const CHORD = {major: [1, 5 / 4, 3 / 2], open: [1, 3 / 2, 2], seventh: [4 / 4, 5 / 4, 6 / 4, 7 / 4], single: [1]};
const edo = (n, period = 2) => steps => steps.map(k => period ** (k / n));
const e22 = edo(22), t13 = edo(13, 3);
const seq = (ratios, step = 0.3, length = 0.28, last = 0.8) => ratios.map((x, i) => [x, i * step, i === ratios.length - 1 ? last : length]);

// ---- Families -----------------------------------------------------------------------------------------------
export const FAMILIES = freeze(['Reference', 'Bass', 'Keys and mallets', 'Leads', 'Pads and textures', 'Plucks and bells',
  'Brass, strings and reeds', 'Rhythm and effects', 'Xen reference', 'Classic', 'Spectral', 'Init']);
const FAMILY_DEFAULTS = {
  'Classic': {root: 220, register: [55, 1760], phrase: PHRASE.keys, chord: CHORD.major},
  'Spectral': {root: 220, register: [55, 1760], phrase: PHRASE.keys, chord: CHORD.major},
  'Reference': {root: 220, register: [55, 1760], phrase: PHRASE.keys, chord: CHORD.major},
  'Bass': {root: 55, register: [27.5, 330], phrase: PHRASE.bass, chord: CHORD.open},
  'Keys and mallets': {root: 220, register: [65, 2100], phrase: PHRASE.keys, chord: CHORD.major},
  'Leads': {root: 330, register: [110, 2600], phrase: PHRASE.lead, chord: CHORD.single},
  'Pads and textures': {root: 196, register: [55, 1500], phrase: PHRASE.pad, chord: CHORD.major},
  'Plucks and bells': {root: 330, register: [110, 3500], phrase: PHRASE.pluck, chord: CHORD.major},
  'Brass, strings and reeds': {root: 220, register: [65, 1400], phrase: PHRASE.brass, chord: CHORD.major},
  'Rhythm and effects': {root: 110, register: [30, 1200], phrase: PHRASE.rhythm, chord: CHORD.single},
  'Xen reference': {root: 220, register: [55, 1760], phrase: PHRASE.keys, chord: CHORD.major},
  'Init': {root: 220, register: [27.5, 4000], phrase: PHRASE.keys, chord: CHORD.major}
};

/**
 * Macro routes appended to a patch that names no macros of its own:
 * 1 Tone (cutoff, or tilt without a filter) · 2 Motion (LFO 1 rate when LFO 1 is routed, else unison
 * detune, else air) · 3 Character (table position / spectrum morph or tilt / PM index of source A) · 4 Blend
 * (source B level), Body (sub level), Bite (resonance) or Punch (+4 dB amplitude), in that order.
 */
function autoMacros(v) {
  const routes = [], names = [];
  const filter = v['filter.mode'] && v['filter.mode'] !== 'off';
  names.push('Tone'); routes.push(filter ? r('macro1', 'filter.cutoff', 2400) : r('macro1', 'a.tilt', 0.8));
  const lfoUsed = (v.routes ?? []).some(x => x.source === 'lfo1');
  if (lfoUsed) { names.push('Motion'); routes.push(r('macro2', 'lfo1.rate', 2)); }
  else if (v['a.unison'] && v['a.unison'] !== '1') { names.push('Detune'); routes.push(r('macro2', 'a.unisonDetune', 30)); }
  else { names.push('Air'); routes.push(r('macro2', 'noise.level', 0.12)); }
  const mode = v['a.mode'] ?? 'wavetable';
  names.push('Character');
  routes.push(mode === 'pm' ? r('macro3', 'a.index', 3) : mode === 'additive' ? (v['a.spectrumB'] ? r('macro3', 'a.morph', 0.6) : r('macro3', 'a.tilt', 0.5))
    : mode === 'off' ? r('macro3', 'filter.resonance', 0.3) : r('macro3', 'a.position', 0.4));
  if (v['b.mode'] && v['b.mode'] !== 'off') { names.push('Blend'); routes.push(r('macro4', 'b.level', 0.5)); }
  else if (v['sub.level'] > 0) { names.push('Body'); routes.push(r('macro4', 'sub.level', 0.4)); }
  else if (filter) { names.push('Bite'); routes.push(r('macro4', 'filter.resonance', 0.35)); }
  else { names.push('Punch'); routes.push(r('macro4', 'amp', 4)); }
  return {macros: names, routes};
}

const RAW = [];
function patch(presetId, name, family, description, tags, values, meta = {}) {
  RAW.push({presetId, name, family, description, tags, values, meta});
}

// ---- Init ----------------------------------------------------------------------------------------------------
patch('xss.init', 'Init', 'Init', 'Starting point: one wavetable source (classic sine), no filter, no effects, macros unassigned.', ['init'],
  {macros: ['Macro 1', 'Macro 2', 'Macro 3', 'Macro 4'], routes: []});

// ---- Reference patches (12) ------------------------------------------------------------------------------------
patch('xss.pure-interval', 'Pure Interval', 'Reference', 'A pure sine for judging intervals and beats; Tone adds exact harmonics 2 and 3.',
  ['reference', 'sine', 'interval', 'tuning check'],
  {...add('a', jiSpectrum([[1, 1, 1]])), ...add('b', jiSpectrum([[2, 1, 0.5], [3, 1, 0.33]]), {level: 0}), ...amp(0.02, 0.2, 1, 0.3),
    macros: ['Harmonics', 'Beat', 'Sub', 'Air'], routes: [r('macro1', 'b.level', 0.7), r('macro2', 'b.pitch', 3),
      r('macro3', 'sub.level', 0.3), r('macro4', 'noise.level', 0.05)]},
  {phrase: [[1, 0, 1.2], [3 / 2, 1.3, 1.2], [1, 2.6, 2], [3 / 2, 2.6, 2]], chord: [1, 3 / 2]});
patch('xss.satin-sub', 'Satin Sub', 'Reference', 'Round sine-to-triangle bass with an octave sub and a soft low-pass; stays clean at low pitch.',
  ['reference', 'bass', 'sub', 'clean'],
  {...wt('a', 'bass', 0.25), 'sub.level': 0.45, ...lp(900, 0.15, 1200, 0.4), ...fenv(0.002, 0.25, 0.2, 0.2), ...amp(0.004, 0.4, 0.9, 0.12)},
  {root: 55, register: [27.5, 330], phrase: PHRASE.bass, chord: CHORD.open});
patch('xss.copper-pluck', 'Copper Pluck', 'Reference', 'Sawtooth pluck with a fast filter envelope; Tone opens the filter, Character moves toward square.',
  ['reference', 'pluck', 'subtractive'],
  {...wt('a', 'classic', 2 / 3), ...lp(500, 0.3, 4200, 0.6), ...fenv(0.001, 0.18, 0, 0.15), ...amp(0.001, 0.7, 0, 0.25, {decayCurve: 0.7})},
  {root: 330, register: [110, 2000], phrase: PHRASE.pluck});
patch('xss.paper-tines', 'Paper Tines', 'Reference', 'Electric-piano style tines: two PM pairs, a body pair and a bright 14:1 tine pair with a fast index decay.',
  ['reference', 'keys', 'pm', 'electric piano'],
  {...pm('a', '2>1,4>3', {1: {level: 1}, 2: {ratio: 1, index: 1.3, decay: 1.4, sustain: 0.25}, 3: {ratio: 1, level: 0.35},
    4: {ratio: 14, index: 2.2, decay: 0.08, sustain: 0}}, {'pm.oversample': '1'}), ...amp(0.002, 2.2, 0.2, 0.35, {decayCurve: 0.7}), 'a.level': 0.8},
  {root: 220, register: [65, 1760]});
patch('xss.chorus-reed', 'Chorus Reed', 'Reference', 'Two detuned reed cycles through a gentle low-pass and chorus; Character adds even harmonics.',
  ['reference', 'reed', 'chorus'],
  {...wt('a', 'reed', 0.2, {unison: '2', unisonDetune: 6, unisonWidth: 0.7}), ...lp(2600, 0.15, 900, 0.6), ...fenv(0.04, 0.4, 0.5, 0.3),
    ...amp(0.03, 0.3, 0.85, 0.2), ...chorus(0.35, 0.4, 0.5)},
  {root: 220, register: [110, 1200], phrase: PHRASE.lead, chord: CHORD.major});
patch('xss.vowel-glass', 'Vowel Glass', 'Reference', 'Sung vowels drifting slowly (LFO 2 on position) with a thin glass layer an octave up.',
  ['reference', 'vocal', 'formant', 'evolving'],
  {...wt('a', 'vowels', 0.2), ...wt('b', 'glass', 0.3, {ratio: 2, level: 0.25}), ...lfo(2, 'triangle', 0.15), ...amp(0.08, 0.5, 0.9, 0.6),
    routes: [r('lfo2', 'a.position', 0.25)], ...reverb(0.18, 1.8)},
  {root: 196, register: [98, 880], phrase: PHRASE.pad});
patch('xss.velvet-choir', 'Velvet Choir', 'Reference', 'Three-voice unison choir table, slow attack, wide stereo and a medium room.',
  ['reference', 'choir', 'pad', 'unison'],
  {...wt('a', 'choir', 0.35, {unison: '3', unisonDetune: 9, unisonWidth: 0.8}), ...lp(3200, 0.05, 0, 0.5), ...amp(0.45, 1, 0.9, 1.1),
    ...lfo(1, 'sine', 4.6, {fadeIn: 0.8}), routes: [r('lfo1', 'pitch', 6)], ...reverb(0.3, 2.6)},
  {root: 196, register: [98, 880], phrase: PHRASE.pad});
patch('xss.chrome-bell', 'Chrome Bell', 'Reference', 'Bell from a 3.5 : 1 PM pair with feedback shimmer; long inharmonic decay.',
  ['reference', 'bell', 'pm', 'inharmonic'],
  {...pm('a', '2>1', {1: {level: 1, decay: 4, sustain: 0}, 2: {ratio: 3.5, index: 3.2, decay: 2.2, sustain: 0, feedback: 0.15}}),
    ...amp(0.001, 4.5, 0, 1.2, {decayCurve: 0.8}), ...reverb(0.2, 2.4)},
  {root: 440, register: [110, 2600], phrase: PHRASE.pluck});
patch('xss.pulse-ribbon', 'Pulse Ribbon', 'Reference', 'Pulse-width lead: LFO 1 sweeps the duty cycle, delayed vibrato, tempo-synced echo.',
  ['reference', 'lead', 'pwm'],
  {...wt('a', 'pulse', 0.3), ...lp(3800, 0.2, 1200, 0.7), ...fenv(0.01, 0.3, 0.6, 0.3), ...amp(0.01, 0.2, 0.9, 0.2),
    ...lfo(1, 'triangle', 0.7), ...lfo(2, 'sine', 5.2, {fadeIn: 0.6}), routes: [r('lfo1', 'a.position', 0.35), r('lfo2', 'pitch', 10)],
    ...delay(0.18, '3/8', 0.3)},
  {root: 330, register: [130, 2000], phrase: PHRASE.lead, chord: CHORD.single});
patch('xss.22edo-lantern', '22edo Lantern', 'Reference', 'Mallet-like additive tone whose partials are harmonics 1–9 moved to the nearest 22-EDO pitches (frozen derivation), so its spectrum agrees with 22edo intervals.',
  ['reference', 'xen', '22edo', 'additive', 'mapped spectrum'],
  {...add('a', mappedSpectrum(ed(22, '2/1'), 9, {amplitudes: [1, 0.6, 0.45, 0.35, 0.28, 0.2, 0.16, 0.12, 0.1]})), ...amp(0.002, 2.4, 0, 0.8, {decayCurve: 0.75}),
    ...reverb(0.15, 1.8)},
  {root: 220, register: [110, 1760], phrase: seq(e22([0, 4, 7, 9, 13, 18, 22])), chord: e22([0, 7, 13])});
patch('xss.ratio-loom', 'Ratio Loom', 'Reference', 'Just partials 1, 3/2·2, 5/4·2, 7/4·2, 11/8·4, 13/8·4 morphing (Character) toward a harmonic 1–8 series; exact provenance for every partial.',
  ['reference', 'xen', 'JI', 'additive', 'morph'],
  {...add('a', jiSpectrum([[1, 1, 1], [3, 1, 0.5], [5, 2, 0.4], [7, 2, 0.35], [11, 2, 0.25], [13, 2, 0.2]]), {spectrumB: harmonicSpectrum(8)}),
    ...amp(0.05, 0.6, 0.8, 0.6), ...lfo(1, 'sine', 0.2), macros: ['Morph', 'Motion', 'Tilt', 'Air'],
    routes: [r('lfo1', 'a.morph', 0.2, 'unipolar'), r('macro1', 'a.morph', 0.8), r('macro2', 'lfo1.rate', 2), r('macro3', 'a.tilt', 0.6),
      r('macro4', 'noise.level', 0.06)], ...reverb(0.15, 2)},
  {root: 220, register: [65, 1320], phrase: seq([1, 9 / 8, 5 / 4, 11 / 8, 3 / 2, 7 / 4, 2]), chord: [1, 5 / 4, 3 / 2, 7 / 4]});
patch('xss.tritave-glass', 'Tritave Glass', 'Reference', 'Odd-harmonic glass tone (1, 3, 5, 7, 9) for tritave tunings such as Bohlen–Pierce: the 3:1 period is a consonance of the spectrum itself.',
  ['reference', 'xen', '13edt', 'Bohlen–Pierce', 'odd harmonics'],
  {...add('a', selectedHarmonicSpectrum({select: 'odd', count: 5}, {amplitudes: [1, 0.55, 0.35, 0.25, 0.18]})), ...amp(0.003, 1.8, 0.15, 0.9), ...reverb(0.2, 2.2)},
  {root: 220, register: [110, 1760], phrase: seq(t13([0, 3, 6, 9, 10, 13])), chord: t13([0, 6, 10])});

// ---- Bass (10) -------------------------------------------------------------------------------------------------
patch('xss.bass-rubber', 'Rubber Bass', 'Bass', 'Round bass with a short filter blip; plays tight lines.', ['bass', 'round'],
  {...wt('a', 'bass', 0.45), ...lp(400, 0.25, 2600, 0.5), ...fenv(0.001, 0.12, 0, 0.1), ...amp(0.002, 0.5, 0.7, 0.08), 'sub.level': 0.3});
patch('xss.bass-square-sub', 'Hollow Sub', 'Bass', 'Soft square with a sine sub two octaves down; hollow and deep.', ['bass', 'square', 'sub'],
  {...wt('a', 'softsquare', 0.4), 'sub.level': 0.5, 'sub.octave': '-2', ...lp(700, 0.1, 600, 0.4), ...fenv(0.003, 0.3, 0.3, 0.2), ...amp(0.003, 0.4, 0.85, 0.1)});
patch('xss.bass-growl', 'Growl', 'Bass', 'Saw through a resonant low-pass with voice drive; mod envelope closes the drive.', ['bass', 'drive', 'aggressive'],
  {...wt('a', 'classic', 2 / 3), ...lp(600, 0.55, 2400, 0.4), ...fenv(0.002, 0.25, 0.25, 0.15), 'drive.amount': 0.45, ...amp(0.002, 0.3, 0.85, 0.08),
    ...menv(0.001, 0.4, 0.3, 0.2), routes: [r('modEnv', 'drive', 0.3)]});
patch('xss.bass-fm-thump', 'FM Thump', 'Bass', 'Two-operator PM bass, ratio 1 : 1 with a fast index decay for the attack.', ['bass', 'pm'],
  {...pm('a', '2>1', {1: {level: 1}, 2: {ratio: 1, index: 2.6, decay: 0.12, sustain: 0.15}}), ...amp(0.001, 0.6, 0.6, 0.08), 'sub.level': 0.25});
patch('xss.bass-sync', 'Sync Bite', 'Bass', 'Hard-sync table swept by the filter envelope (routed to position).', ['bass', 'sync'],
  {...wt('a', 'sync', 0.15), ...lp(1400, 0.2, 1500, 0.5), ...fenv(0.001, 0.2, 0.1, 0.1), ...amp(0.002, 0.35, 0.8, 0.08),
    routes: [r('filterEnv', 'a.position', 0.5)]});
patch('xss.bass-wood', 'Wood Bass', 'Bass', 'Plucked upright-style bass: additive partials with per-partial decay, soft low-pass.', ['bass', 'acoustic', 'additive'],
  {...add('a', harmonicSpectrum(10, {amplitudes: [1, 0.5, 0.3, 0.22, 0.14, 0.1, 0.07, 0.05, 0.03, 0.02]})), ...lp(1600, 0.05, 0, 0.6),
    ...amp(0.003, 1.4, 0, 0.12, {decayCurve: 0.6})});
patch('xss.bass-reese', 'Wide Reese', 'Bass', 'Two detuned saw voices with slow beating; low-pass keeps it dark.', ['bass', 'unison', 'detuned'],
  {...wt('a', 'classic', 2 / 3, {unison: '2', unisonDetune: 14, unisonWidth: 0.3}), ...lp(800, 0.15, 300, 0.4), ...amp(0.005, 0.5, 0.9, 0.12), 'sub.level': 0.3});
patch('xss.bass-acid', 'Acid Line', 'Bass', 'Resonant low-pass with high envelope amount; accent via velocity to cutoff.', ['bass', 'acid', 'resonant'],
  {...wt('a', 'classic', 2 / 3), ...lp(350, 0.75, 3600, 0.3), ...fenv(0.001, 0.22, 0.05, 0.12), ...amp(0.002, 0.3, 0.75, 0.06),
    routes: [r('velocity', 'filter.cutoff', 1200)]});
patch('xss.bass-pulse-sub', 'Pulse Sub', 'Bass', 'Narrow pulse over a strong square sub; punchy in the low register.', ['bass', 'pulse'],
  {...wt('a', 'pulse', 0.55), 'sub.level': 0.45, 'sub.wave': 'square', ...lp(1100, 0.2, 900, 0.5), ...fenv(0.002, 0.18, 0.3, 0.1), ...amp(0.002, 0.3, 0.85, 0.08)});
patch('xss.bass-fold', 'Fold Bass', 'Bass', 'Wavefolded sine whose fold depth follows the mod envelope; animated mid bass.', ['bass', 'fold', 'evolving'],
  {...wt('a', 'fold', 0.1), ...menv(0.002, 0.5, 0.2, 0.2), ...amp(0.002, 0.4, 0.8, 0.1), ...lp(2200, 0.1, 0, 0.5),
    routes: [r('modEnv', 'a.position', 0.6)]});

// ---- Keys and mallets (10) ---------------------------------------------------------------------------------------
patch('xss.keys-tine', 'Bright Tine', 'Keys and mallets', 'Tine piano with a stronger bell pair and stereo chorus.', ['keys', 'pm', 'electric piano'],
  {...pm('a', '2>1,4>3', {1: {level: 1}, 2: {ratio: 1, index: 1.1, decay: 1, sustain: 0.3}, 3: {ratio: 1, level: 0.45}, 4: {ratio: 7, index: 2.6, decay: 0.12, sustain: 0}}, {'pm.oversample': '1'}),
    ...amp(0.002, 2.5, 0.15, 0.4, {decayCurve: 0.7}), ...chorus(0.3, 0.6, 0.4)});
patch('xss.keys-organ', 'Drawbar Organ', 'Keys and mallets', 'Registration table with organ envelope and slow chorus (rotary hint).', ['keys', 'organ'],
  {...wt('a', 'organ', 0.6), ...amp(0.006, 0.1, 1, 0.06), ...chorus(0.4, 0.8, 0.6)}, {phrase: PHRASE.brass});
patch('xss.keys-marimba', 'Marimba', 'Keys and mallets', 'Free-bar mode spectrum (1 : 2.756 : 5.404 …) with faster upper-mode decays.', ['mallet', 'modal', 'additive'],
  {...add('a', freeBarSpectrum(5, {amplitudes: [1, 0.35, 0.15, 0.08, 0.05], decay: n => 1.2 / (n * n)})), ...amp(0.001, 1.6, 0, 0.5, {decayCurve: 0.8})},
  {phrase: PHRASE.pluck});
patch('xss.keys-vibes', 'Soft Vibes', 'Keys and mallets', 'Sine-heavy bar tone with tremolo from LFO 1 on amplitude.', ['mallet', 'vibraphone', 'tremolo'],
  {...add('a', jiSpectrum([[1, 1, 1], [4, 1, 0.2, 0.6], [10, 1, 0.05, 0.2]])), ...amp(0.002, 3, 0, 1, {decayCurve: 0.7}), ...lfo(1, 'sine', 5.5),
    routes: [r('lfo1', 'amp', 2)], ...reverb(0.18, 2)});
patch('xss.keys-clav', 'Pluck Clav', 'Keys and mallets', 'Bright pulse with a band-pass bite; short and percussive.', ['keys', 'clav'],
  {...wt('a', 'pulse', 0.7), ...bp(1800, 0.35, 1800, 0.7), ...fenv(0.001, 0.15, 0.2, 0.1), ...amp(0.001, 0.5, 0.3, 0.08)});
patch('xss.keys-felt', 'Felt Keys', 'Keys and mallets', 'Muted triangle keys with a slow filter close; intimate.', ['keys', 'soft'],
  {...wt('a', 'classic', 0.33), ...lp(1500, 0.05, 900, 0.7), ...fenv(0.002, 0.6, 0.2, 0.3), ...amp(0.004, 1.6, 0.25, 0.4)});
patch('xss.keys-glass-ep', 'Glass Piano', 'Keys and mallets', 'PM piano with a 3 : 1 bright partial and a glass layer.', ['keys', 'pm', 'glass'],
  {...pm('a', '2>1', {1: {level: 1}, 2: {ratio: 3, index: 1, decay: 0.8, sustain: 0.1}}), ...wt('b', 'glass', 0.5, {ratio: 2, level: 0.15}),
    ...amp(0.002, 2.2, 0.1, 0.5)});
patch('xss.keys-kalimba', 'Kalimba', 'Keys and mallets', 'Thumb-piano partials 1 : 5.4 : 13.3 with fast decay.', ['mallet', 'kalimba', 'inharmonic'],
  {...add('a', validateSpectrum({partials: [{ratio: 1, amplitude: 1, decay: 0.8}, {ratio: 5.4, amplitude: 0.3, decay: 0.15}, {ratio: 13.3, amplitude: 0.1, decay: 0.05}]})),
    ...amp(0.001, 1.2, 0, 0.3)}, {phrase: PHRASE.pluck});
patch('xss.keys-wurl', 'Barking Keys', 'Keys and mallets', 'Reedy electric piano with a velocity-driven drive bark.', ['keys', 'drive'],
  {...wt('a', 'reed', 0.4), ...lp(2500, 0.15, 1200, 0.5), ...fenv(0.002, 0.4, 0.3, 0.3), ...amp(0.002, 1.8, 0.3, 0.3), 'drive.amount': 0.1,
    routes: [r('velocity', 'drive', 0.4)]});
patch('xss.keys-celesta', 'Celesta', 'Keys and mallets', 'Bright additive bell-keys: harmonics 1, 2, 4, 8 with fast upper decay.', ['mallet', 'celesta'],
  {...add('a', jiSpectrum([[1, 1, 1, 1.5], [2, 1, 0.4, 0.8], [4, 1, 0.2, 0.3], [8, 1, 0.08, 0.1]])), ...amp(0.001, 2, 0, 0.6), ...reverb(0.2, 1.6)},
  {root: 523, register: [220, 3500], phrase: PHRASE.pluck});

// ---- Leads (10) -------------------------------------------------------------------------------------------------------
patch('xss.lead-saw', 'Classic Saw Lead', 'Leads', 'Saw lead with delayed vibrato and a dotted-eighth echo.', ['lead', 'saw'],
  {...wt('a', 'classic', 2 / 3), ...lp(3000, 0.2, 1500, 0.6), ...fenv(0.01, 0.3, 0.5, 0.2), ...amp(0.005, 0.2, 0.9, 0.15),
    ...lfo(1, 'sine', 5.5, {fadeIn: 0.5}), routes: [r('lfo1', 'pitch', 12)], ...delay(0.15, '3/8', 0.3)});
patch('xss.lead-square', 'Hollow Square', 'Leads', 'Square lead with a gentle low-pass; clarinet-like in the middle register.', ['lead', 'square'],
  {...wt('a', 'classic', 1), ...lp(2200, 0.1, 800, 0.7), ...amp(0.02, 0.3, 0.9, 0.15), ...lfo(1, 'sine', 5, {fadeIn: 0.6}), routes: [r('lfo1', 'pitch', 8)]});
patch('xss.lead-sync', 'Sync Scream', 'Leads', 'Sync sweep driven by the mod envelope and LFO; bright solo voice.', ['lead', 'sync'],
  {...wt('a', 'sync', 0.3), ...menv(0.002, 0.8, 0.3, 0.3), ...lfo(1, 'triangle', 0.4), ...amp(0.005, 0.2, 0.9, 0.2), ...lp(5000, 0.15, 0, 0.6),
    routes: [r('modEnv', 'a.position', 0.4), r('lfo1', 'a.position', 0.15)], ...delay(0.12, '1/4', 0.25)});
patch('xss.lead-whistle', 'Whistle', 'Leads', 'Near-sine lead with breath noise and natural vibrato.', ['lead', 'sine', 'breath'],
  {...wt('a', 'classic', 0.05), 'noise.level': 0.04, ...amp(0.05, 0.2, 0.95, 0.15), ...lfo(1, 'sine', 5.8, {fadeIn: 0.4}), routes: [r('lfo1', 'pitch', 15)], ...reverb(0.15, 1.6)},
  {root: 660, register: [330, 2600]});
patch('xss.lead-fm', 'Bell Lead', 'Leads', 'PM lead: 2 : 1 modulator with feedback for a reedy edge.', ['lead', 'pm'],
  {...pm('a', '2>1', {1: {level: 1}, 2: {ratio: 2, index: 1.5, decay: 0.6, sustain: 0.5, feedback: 0.25}}), ...amp(0.005, 0.3, 0.9, 0.2),
    ...lfo(1, 'sine', 5.2, {fadeIn: 0.5}), routes: [r('lfo1', 'pitch', 10)]});
patch('xss.lead-vocal', 'Vowel Lead', 'Leads', 'Vowel table steered by velocity (a → i) with a little drive.', ['lead', 'vocal', 'formant'],
  {...wt('a', 'vowels', 0), 'drive.amount': 0.15, ...amp(0.02, 0.3, 0.9, 0.2), ...lfo(1, 'sine', 5, {fadeIn: 0.5}),
    routes: [r('velocity', 'a.position', 0.5), r('lfo1', 'pitch', 9)]});
patch('xss.lead-unison', 'Supersaw Lead', 'Leads', 'Four-voice unison saw, wide; trance-style lead.', ['lead', 'unison', 'saw'],
  {...wt('a', 'classic', 2 / 3, {unison: '4', unisonDetune: 18, unisonWidth: 0.9}), ...lp(5000, 0.1, 600, 0.6), ...amp(0.005, 0.3, 0.85, 0.25), ...reverb(0.15, 1.8)});
patch('xss.lead-glide', 'Glide Lead', 'Leads', 'Sine-triangle lead built for long glides: no vibrato, smooth filter tracking at 1.', ['lead', 'glide', 'portamento'],
  {...wt('a', 'classic', 0.25), ...lp(1800, 0.2, 0, 1), ...amp(0.01, 0.2, 0.95, 0.2), ...delay(0.12, '1/4', 0.25)},
  {phrase: [[1, 0, 0.6], [3 / 2, 0.6, 0.6], [4 / 3, 1.2, 0.9]]});
patch('xss.lead-fold', 'Fold Lead', 'Leads', 'Wavefolder lead with velocity to fold depth.', ['lead', 'fold'],
  {...wt('a', 'fold', 0.2), ...amp(0.005, 0.3, 0.85, 0.2), ...lp(4200, 0.15, 0, 0.6), routes: [r('velocity', 'a.position', 0.5)]});
patch('xss.lead-chip', 'Chip Lead', 'Leads', 'Stepped digital wave with a synced trill: a unipolar square LFO alternates the note and 300 cents above on eighth notes.', ['lead', 'digital', 'chip'],
  {...wt('a', 'digital', 0.6), ...amp(0.002, 0.1, 0.9, 0.08), ...lfo(1, 'square', 12, {sync: '1/2'}), routes: [r('lfo1', 'pitch', 300, 'unipolar')]},
  {phrase: PHRASE.lead});

// ---- Pads and textures (12) ------------------------------------------------------------------------------------------
patch('xss.pad-warm', 'Warm Pad', 'Pads and textures', 'Two-voice detuned saw pad, slow attack and a lazy filter LFO.', ['pad', 'warm'],
  {...wt('a', 'classic', 2 / 3, {unison: '2', unisonDetune: 10, unisonWidth: 0.8}), ...lp(1400, 0.1, 600, 0.5), ...fenv(1, 1.5, 0.6, 1),
    ...amp(0.8, 1.5, 0.9, 1.4), ...lfo(1, 'sine', 0.12), routes: [r('lfo1', 'filter.cutoff', 500)], ...reverb(0.25, 3)});
patch('xss.pad-glass', 'Glass Field', 'Pads and textures', 'Glass table drifting up its cluster with a slow global LFO; shimmering.', ['pad', 'glass', 'evolving'],
  {...wt('a', 'glass', 0.2), ...wt('b', 'classic', 0, {level: 0.4}), ...amp(1.2, 2, 0.9, 2), ...lfo(1, 'triangle', 0.07, {mode: 'global'}),
    routes: [r('lfo1', 'a.position', 0.35)], ...reverb(0.35, 4)});
patch('xss.pad-choir', 'Air Choir', 'Pads and textures', 'Choir table with breath noise, wide unison and long reverb.', ['pad', 'choir'],
  {...wt('a', 'choir', 0.6, {unison: '3', unisonDetune: 8, unisonWidth: 1}), 'noise.level': 0.03, 'noise.color': 'pink', ...lp(3800, 0.05, 0, 0.5),
    ...amp(0.9, 1.5, 0.9, 1.8), ...reverb(0.35, 3.5)});
patch('xss.pad-evolve', 'Slow Bloom', 'Pads and textures', 'Evolve table opening from dark to bright over the mod envelope (6 s).', ['pad', 'evolving'],
  {...wt('a', 'evolve', 0), ...menv(6, 4, 1, 2), ...amp(1.5, 2, 0.9, 2), ...lp(5000, 0.1, 0, 0.5), routes: [r('modEnv', 'a.position', 0.9)], ...reverb(0.3, 3)});
patch('xss.pad-strings', 'String Pad', 'Pads and textures', 'Bowed table with ensemble chorus and soft attack.', ['pad', 'strings', 'ensemble'],
  {...wt('a', 'strings', 0.4, {unison: '3', unisonDetune: 7, unisonWidth: 0.9}), ...lp(3000, 0.05, 500, 0.6), ...fenv(0.6, 1, 0.7, 1),
    ...amp(0.6, 1, 0.9, 1.2), ...chorus(0.3, 0.3, 0.5), ...reverb(0.25, 2.5)});
patch('xss.pad-drone', 'Ratio Drone', 'Pads and textures', 'Just-tuned drone: partials 1, 2, 3, 4, 5, 6, 7 with a slow additive morph to odd partials.', ['pad', 'drone', 'JI', 'additive'],
  {...add('a', harmonicSpectrum(7, {rolloff: 0.8}), {spectrumB: selectedHarmonicSpectrum({select: 'odd', count: 4})}), ...amp(2, 2, 1, 2.5),
    ...lfo(1, 'sine', 0.05, {mode: 'global'}), routes: [r('lfo1', 'a.morph', 0.8, 'unipolar')], ...reverb(0.3, 4)},
  {chord: [1, 3 / 2]});
patch('xss.pad-noise', 'Wind Texture', 'Pads and textures', 'Filtered pink noise with sample-and-hold steps on the band-pass centre.', ['texture', 'noise', 'wind'],
  {'a.mode': 'off', 'noise.level': 0.6, 'noise.color': 'pink', ...bp(900, 0.5, 0, 0.8), ...amp(1, 1, 1, 1.5), 'sh.rate': 1.2, 'sh.smooth': 0.8,
    routes: [r('sampleHold', 'filter.cutoff', 1600)], ...reverb(0.3, 3)}, {chord: CHORD.single});
patch('xss.pad-walk', 'Harmonic Walk', 'Pads and textures', 'A band of harmonics walking up the series, tempo-synced to 4 beats.', ['texture', 'harmonics', 'tempo-synced'],
  {...wt('a', 'walk', 0), ...amp(0.4, 1, 0.9, 1.5), ...lfo(1, 'triangle', 0.2, {sync: '4', mode: 'global'}), routes: [r('lfo1', 'a.position', 1, 'unipolar')], ...reverb(0.3, 3)});
patch('xss.pad-ring', 'Ring Cloud', 'Pads and textures', 'Ring table sum/difference partials, slow drift and ping-pong echo.', ['texture', 'ring', 'metallic'],
  {...wt('a', 'ring', 0.3), ...amp(0.6, 1.5, 0.8, 1.5), ...lfo(1, 'sine', 0.09), routes: [r('lfo1', 'a.position', 0.25)], ...delay(0.25, '3/4', 0.45, {pingPong: 0.9}), ...reverb(0.25, 3)});
patch('xss.pad-organ', 'Cathedral Organ', 'Pads and textures', 'Full registration with sub and a big room.', ['pad', 'organ'],
  {...wt('a', 'organ', 0.9), 'sub.level': 0.2, ...amp(0.08, 0.5, 1, 1.2), ...reverb(0.35, 4.5)});
patch('xss.pad-pm', 'PM Haze', 'Pads and textures', 'Slow PM pad: index rises with the mod envelope, LFO 2 on index for movement.', ['pad', 'pm'],
  {...pm('a', '2>1', {1: {level: 1, attack: 1}, 2: {ratio: 2, index: 0.4, attack: 2, decay: 2, sustain: 0.8}}), ...menv(3, 2, 0.7, 2), ...lfo(2, 'sine', 0.3),
    ...amp(1.2, 1.5, 0.9, 1.8), routes: [r('modEnv', 'a.index', 1.5), r('lfo2', 'a.index', 0.4)], ...chorus(0.3), ...reverb(0.3, 3)});
patch('xss.pad-vowel', 'Vowel Morph Pad', 'Pads and textures', 'Vowels a-e-i-o-u cycled by a synced LFO across two bars.', ['pad', 'vocal', 'tempo-synced'],
  {...wt('a', 'vowels', 0, {unison: '2', unisonDetune: 6, unisonWidth: 0.7}), ...amp(0.5, 1, 0.9, 1.4), ...lfo(1, 'triangle', 0.2, {sync: '8', mode: 'global'}),
    routes: [r('lfo1', 'a.position', 1, 'unipolar')], ...reverb(0.3, 3)});

// ---- Plucks and bells (10) ---------------------------------------------------------------------------------------------
patch('xss.pluck-harp', 'Harp', 'Plucks and bells', 'Triangle-ish pluck with key-tracked filter and natural decay.', ['pluck', 'harp'],
  {...wt('a', 'classic', 0.45), ...lp(2400, 0.05, 1800, 0.9), ...fenv(0.001, 0.6, 0, 0.4), ...amp(0.001, 1.8, 0, 0.6, {decayCurve: 0.7}), ...reverb(0.18, 2)});
patch('xss.pluck-nylon', 'Nylon', 'Plucks and bells', 'Additive string with stiffness and decaying upper partials.', ['pluck', 'guitar', 'additive'],
  {...add('a', stretchedSpectrum(12, {pseudoOctave: 2.004}, {rolloff: 1.2})), ...lp(3000, 0.05, 1500, 0.6), ...fenv(0.001, 0.4, 0, 0.3),
    ...amp(0.001, 1.5, 0, 0.4, {decayCurve: 0.7})});
patch('xss.pluck-tubular', 'Tubular Bell', 'Plucks and bells', 'Additive tubular bell: partials 1 : 2.76 : 5.40 : 8.93 with a long ring.', ['bell', 'tubular', 'modal'],
  {...add('a', freeBarSpectrum(4, {amplitudes: [1, 0.6, 0.4, 0.2], decay: n => 5 / n})), ...amp(0.001, 6, 0, 2), ...reverb(0.2, 3)},
  {root: 440, register: [220, 1760]});
patch('xss.pluck-dx-bell', 'Crystal Bell', 'Plucks and bells', 'PM bell 1 : 1.4 with a second bright pair; glassy.', ['bell', 'pm'],
  {...pm('a', '2>1,4>3', {1: {level: 1, decay: 3, sustain: 0}, 2: {ratio: 1.4, index: 2, decay: 2, sustain: 0}, 3: {ratio: 3, level: 0.3, decay: 1, sustain: 0}, 4: {ratio: 7.1, index: 1.5, decay: 0.5, sustain: 0}}, {'pm.oversample': '1'}),
    ...amp(0.001, 3.5, 0, 1.2), ...reverb(0.25, 2.5)});
patch('xss.pluck-short', 'Short Pluck', 'Plucks and bells', 'Very short saw blip with echo; for arpeggios.', ['pluck', 'arp', 'short'],
  {...wt('a', 'classic', 2 / 3), ...lp(700, 0.3, 3600, 0.6), ...fenv(0.001, 0.09, 0, 0.08), ...amp(0.001, 0.25, 0, 0.1), ...delay(0.25, '1/4', 0.4)});
patch('xss.pluck-koto', 'Koto', 'Plucks and bells', 'Bright pluck with a slight pitch bend down at the attack (mod envelope on pitch).', ['pluck', 'koto'],
  {...wt('a', 'strings', 0.8), ...lp(3500, 0.1, 1200, 0.8), ...fenv(0.001, 0.4, 0, 0.3), ...menv(0.001, 0.08, 0, 0.1), ...amp(0.001, 1.4, 0, 0.4),
    routes: [r('modEnv', 'pitch', 30)]});
patch('xss.pluck-gamelan', 'Gamelan', 'Plucks and bells', 'Metal table bell with beating from a two-voice unison (2.5 cents).', ['bell', 'gamelan', 'metallic'],
  {...wt('a', 'metal', 0.4, {unison: '2', unisonDetune: 2.5, unisonWidth: 0.5}), ...amp(0.001, 3, 0, 1.2), ...reverb(0.2, 2.5)});
patch('xss.pluck-music-box', 'Music Box', 'Plucks and bells', 'Sine-pure comb tines with a faint inharmonic overtone.', ['bell', 'music box'],
  {...add('a', validateSpectrum({partials: [{ratio: 1, amplitude: 1, decay: 1.5}, {ratio: 4.03, amplitude: 0.2, decay: 0.4}]})), ...amp(0.001, 2, 0, 0.6), ...reverb(0.2, 1.8)},
  {root: 880, register: [440, 3500]});
patch('xss.pluck-steel', 'Steel Drum', 'Plucks and bells', 'Pan tone: fundamental, octave and a sharpened twelfth (3.03).', ['bell', 'steel pan'],
  {...add('a', validateSpectrum({partials: [{ratio: 1, amplitude: 1, decay: 0.9}, {ratio: 2, amplitude: 0.6, decay: 0.7}, {ratio: 3.03, amplitude: 0.3, decay: 0.4}]})),
    ...amp(0.002, 1.3, 0, 0.4)});
patch('xss.pluck-pizz', 'Pizzicato', 'Plucks and bells', 'Short bowed-table pluck with body resonance and room.', ['pluck', 'pizzicato', 'strings'],
  {...wt('a', 'strings', 0.3), ...lp(2400, 0.1, 1000, 0.7), ...fenv(0.001, 0.12, 0, 0.1), ...amp(0.001, 0.45, 0, 0.2), ...reverb(0.2, 1.6)});

// ---- Brass, strings and reeds (8) -------------------------------------------------------------------------------------------
patch('xss.brass-section', 'Brass Section', 'Brass, strings and reeds', 'Brass table brightening with the filter envelope and velocity; three-voice unison.', ['brass', 'section'],
  {...wt('a', 'brass', 0.3, {unison: '3', unisonDetune: 6, unisonWidth: 0.6}), ...lp(1200, 0.1, 2400, 0.7), ...fenv(0.06, 0.4, 0.6, 0.3),
    ...amp(0.05, 0.3, 0.9, 0.25), routes: [r('velocity', 'a.position', 0.4)], ...reverb(0.15, 2)});
patch('xss.brass-horn', 'Soft Horn', 'Brass, strings and reeds', 'Mellow horn: dark brass frames, slow attack.', ['brass', 'horn'],
  {...wt('a', 'brass', 0.05), ...lp(1500, 0.05, 600, 0.6), ...fenv(0.12, 0.6, 0.6, 0.4), ...amp(0.1, 0.4, 0.95, 0.35), ...reverb(0.2, 2.2)});
patch('xss.brass-trumpet', 'Bright Trumpet', 'Brass, strings and reeds', 'Bright brass lead with lip vibrato and a growl of drive.', ['brass', 'trumpet', 'lead'],
  {...wt('a', 'brass', 0.75), 'drive.amount': 0.12, ...amp(0.04, 0.2, 0.95, 0.15), ...lfo(1, 'sine', 5.6, {fadeIn: 0.5}), routes: [r('lfo1', 'pitch', 9)]},
  {phrase: PHRASE.lead, chord: CHORD.single});
patch('xss.strings-cello', 'Bowed Cello', 'Brass, strings and reeds', 'Bowed table with bow noise and slow vibrato onset.', ['strings', 'cello', 'bowed'],
  {...wt('a', 'strings', 0.6), 'noise.level': 0.02, ...lp(2600, 0.05, 0, 0.6), ...amp(0.15, 0.4, 0.95, 0.4), ...lfo(1, 'sine', 5.2, {fadeIn: 0.8}),
    routes: [r('lfo1', 'pitch', 11)], ...reverb(0.2, 2.2)}, {root: 131, register: [65, 700]});
patch('xss.strings-ensemble', 'String Ensemble', 'Brass, strings and reeds', 'Four-voice bowed ensemble with chorus.', ['strings', 'ensemble'],
  {...wt('a', 'strings', 0.45, {unison: '4', unisonDetune: 9, unisonWidth: 1}), ...lp(3500, 0.05, 0, 0.6), ...amp(0.3, 0.5, 0.95, 0.6), ...chorus(0.35, 0.4, 0.5), ...reverb(0.25, 2.5)});
patch('xss.reed-clarinet', 'Clarinet', 'Brass, strings and reeds', 'Odd-harmonic reed, frame 0, with breath noise.', ['reed', 'clarinet'],
  {...wt('a', 'reed', 0), 'noise.level': 0.025, ...lp(2800, 0.05, 0, 0.6), ...amp(0.04, 0.2, 0.95, 0.12), ...lfo(1, 'sine', 4.8, {fadeIn: 0.7}), routes: [r('lfo1', 'pitch', 5)]},
  {phrase: PHRASE.lead, chord: CHORD.single});
patch('xss.reed-oboe', 'Double Reed', 'Brass, strings and reeds', 'Nasal band-pass reed with even harmonics.', ['reed', 'oboe'],
  {...wt('a', 'reed', 0.9), ...bp(1400, 0.2, 0, 0.8), 'b.mode': 'off', ...amp(0.03, 0.2, 0.95, 0.12), ...lfo(1, 'sine', 5.4, {fadeIn: 0.6}), routes: [r('lfo1', 'pitch', 7)]},
  {root: 440, register: [220, 1400], phrase: PHRASE.lead, chord: CHORD.single});
patch('xss.reed-accordion', 'Accordion', 'Brass, strings and reeds', 'Two reeds tuned 4 cents apart (musette beating).', ['reed', 'accordion'],
  {...wt('a', 'reed', 0.5), ...wt('b', 'reed', 0.5, {cents: 4, level: 0.8}), ...lp(3200, 0.05, 0, 0.6), ...amp(0.03, 0.2, 1, 0.12)});

// ---- Rhythm and effects (8) ------------------------------------------------------------------------------------------------------
patch('xss.fx-kick', 'Tuned Kick', 'Rhythm and effects', 'Sine kick: pitch envelope from +2 octaves, short decay; the pitch lands on the note.', ['drum', 'kick', 'tuned'],
  {...wt('a', 'classic', 0), ...menv(0.001, 0.05, 0, 0.05), ...amp(0.001, 0.35, 0, 0.08), 'sub.level': 0.3, routes: [r('modEnv', 'pitch', 2400)]},
  {root: 55, register: [30, 160]});
patch('xss.fx-snare', 'Noise Snare', 'Rhythm and effects', 'Noise burst through a band-pass with a tuned body tone.', ['drum', 'snare'],
  {...wt('a', 'classic', 0.33, {level: 0.6}), 'noise.level': 1, ...hp(600, 0.1, 0, 0.3), ...amp(0.001, 0.18, 0, 0.08), 'output.level': 3}, {root: 196});
patch('xss.fx-hat', 'Metal Hat', 'Rhythm and effects', 'High-passed metal table with noise; very short.', ['drum', 'hat', 'metallic'],
  {...wt('a', 'metal', 0.8, {ratio: 4, level: 1}), 'noise.level': 1, ...hp(4500, 0.2, 0, 0.2), ...amp(0.001, 0.08, 0, 0.05), 'output.level': 4}, {root: 440});
patch('xss.fx-tom', 'Pitched Tom', 'Rhythm and effects', 'Tom: PM body with a short downward pitch sweep.', ['drum', 'tom'],
  {...pm('a', '2>1', {1: {level: 1}, 2: {ratio: 1.6, index: 1.4, decay: 0.1, sustain: 0}}), ...menv(0.001, 0.12, 0, 0.1), ...amp(0.001, 0.5, 0, 0.12),
    routes: [r('modEnv', 'pitch', 500)]}, {root: 110});
patch('xss.fx-riser', 'Riser', 'Rhythm and effects', 'Noise and sync table rising over four beats (synced ramp LFO on cutoff and position).', ['fx', 'riser', 'tempo-synced'],
  {...wt('a', 'sync', 0), 'noise.level': 0.3, ...lp(400, 0.4, 0, 0.3), ...amp(0.5, 1, 1, 0.5), ...lfo(1, 'saw', 0.25, {sync: '4', phase: 0.5}),
    routes: [r('lfo1', 'filter.cutoff', 4800, 'unipolar'), r('lfo1', 'a.position', 1, 'unipolar')], ...reverb(0.25, 2.5)}, {phrase: [[1, 0, 2.4]]});
patch('xss.fx-sh-blips', 'Random Blips', 'Rhythm and effects', 'Sample-and-hold pitch steps synced to sixteenths around the note (±300 cents).', ['fx', 'random', 'sample and hold'],
  {...wt('a', 'digital', 0.4), ...amp(0.005, 0.2, 0.9, 0.1), 'sh.sync': '1/4', routes: [r('sampleHold', 'pitch', 300)], ...delay(0.2, '3/8', 0.35)},
  {phrase: [[1, 0, 2]]});
patch('xss.fx-gate', 'Gated Chord', 'Rhythm and effects', 'Square-LFO amplitude gate on eighth notes (synced); trance gate.', ['fx', 'gate', 'tempo-synced'],
  {...wt('a', 'classic', 2 / 3, {unison: '2', unisonDetune: 8}), ...lp(2400, 0.1, 0, 0.6), ...amp(0.01, 0.2, 1, 0.1), ...lfo(1, 'square', 4, {sync: '1/2', mode: 'global'}),
    routes: [r('lfo1', 'amp', -30, 'unipolar')]}, {phrase: PHRASE.brass});
patch('xss.fx-zap', 'Laser Zap', 'Rhythm and effects', 'PM zap: index and pitch fall fast from high.', ['fx', 'zap', 'pm'],
  {...pm('a', '2>1', {1: {level: 1}, 2: {ratio: 1.5, index: 5, decay: 0.15, sustain: 0}}), ...menv(0.001, 0.2, 0, 0.1), ...amp(0.001, 0.4, 0, 0.1),
    routes: [r('modEnv', 'pitch', 1800)]}, {root: 330});

// ---- Xen reference (12): 22edo MOS, just intonation, 13edt ---------------------------------------------------------------------
const PORCUPINE = e22([0, 3, 6, 9, 12, 15, 18, 22]), ORWELL = e22([0, 2, 5, 7, 10, 12, 15, 17, 20, 22]), SUPERPYTH = e22([0, 4, 8, 9, 13, 17, 21, 22]), PAJARA = e22([0, 2, 4, 7, 9, 11, 13, 15, 18, 20, 22]);
patch('xss.xen-22-porcupine', 'Porcupine Keys', 'Xen reference', '22edo porcupine[7] keys: additive partials mapped to 22edo so its 3-step neutral seconds blend.',
  ['xen', '22edo', 'MOS', 'porcupine'],
  {...add('a', mappedSpectrum(ed(22, '2/1'), 8, {rolloff: 1.1})), ...amp(0.003, 1.6, 0.2, 0.5), ...reverb(0.15, 1.8)},
  {phrase: seq(PORCUPINE), chord: e22([0, 6, 12])});
patch('xss.xen-22-orwell', 'Orwell Pad', 'Xen reference', '22edo orwell[9] pad: warm saw pad, chord of 0-7-13 steps (≈ 5:4·6:5 shape).', ['xen', '22edo', 'MOS', 'orwell', 'pad'],
  {...wt('a', 'classic', 2 / 3, {unison: '2', unisonDetune: 6, unisonWidth: 0.8}), ...lp(1600, 0.1, 400, 0.5), ...amp(0.6, 1, 0.9, 1.4), ...reverb(0.3, 3)},
  {phrase: [[1, 0, 2.6], [e22([7])[0], 0, 2.6], [e22([13])[0], 0, 2.6]], chord: e22([0, 7, 13])});
patch('xss.xen-22-superpyth', 'Superpyth Lead', 'Xen reference', '22edo superpyth[7] lead: bright, its 4-step major second and 8-step major third are wide by design.', ['xen', '22edo', 'MOS', 'superpyth', 'lead'],
  {...wt('a', 'brass', 0.6), ...lp(3500, 0.15, 800, 0.7), ...amp(0.02, 0.2, 0.9, 0.2), ...lfo(1, 'sine', 5.4, {fadeIn: 0.5}), routes: [r('lfo1', 'pitch', 8)]},
  {phrase: seq(SUPERPYTH, 0.25, 0.24), chord: [1]});
patch('xss.xen-22-pajara', 'Pajara Bells', 'Xen reference', '22edo pajara[10] bells (period 1/2 octave): the half-octave period is audible in the 11-step tritone-free chord.', ['xen', '22edo', 'MOS', 'pajara', 'bell'],
  {...pm('a', '2>1', {1: {level: 1, decay: 3, sustain: 0}, 2: {ratio: 2, index: 1.6, decay: 1.2, sustain: 0}}), ...amp(0.001, 3, 0, 1), ...reverb(0.2, 2.4)},
  {phrase: seq(PAJARA, 0.22, 0.2), chord: e22([0, 7, 11, 18])});
patch('xss.xen-ji-otonal', 'Otonal Organ', 'Xen reference', '4:5:6:7 otonal organ: harmonics 1–8 (exact), chord 4:5:6:7.', ['xen', 'JI', 'otonal', 'organ'],
  {...add('a', harmonicSpectrum(8, {amplitudes: [1, 0.7, 0.5, 0.4, 0.3, 0.25, 0.2, 0.15]})), ...amp(0.02, 0.2, 1, 0.3), ...chorus(0.2, 0.7, 0.3)},
  {phrase: [[1, 0, 2.4], [5 / 4, 0.4, 2], [3 / 2, 0.8, 1.6], [7 / 4, 1.2, 1.2]], chord: [1, 5 / 4, 3 / 2, 7 / 4]});
patch('xss.xen-ji-utonal', 'Utonal Glass', 'Xen reference', 'Utonal chord 1/7 : 1/6 : 1/5 : 1/4 on a glass tone with odd partials (exact provenance).', ['xen', 'JI', 'utonal'],
  {...add('a', jiSpectrum([[1, 1, 1, 2], [3, 1, 0.4, 1.2], [5, 1, 0.2, 0.8], [7, 1, 0.12, 0.5]])), ...amp(0.003, 2.5, 0.1, 1), ...reverb(0.25, 2.6)},
  {phrase: [[1, 0, 2.4], [7 / 6, 0.3, 2], [7 / 5, 0.6, 1.7], [7 / 4, 0.9, 1.4]], chord: [1, 7 / 6, 7 / 5, 7 / 4]});
patch('xss.xen-ji-septimal', 'Septimal Reed', 'Xen reference', 'Reed for 7-limit JI: 7/4, 7/6 and 7/5 intervals; even harmonics low so septimal intervals stand out.', ['xen', 'JI', 'septimal', 'reed'],
  {...wt('a', 'reed', 0.15), ...lp(2400, 0.1, 600, 0.6), ...amp(0.04, 0.2, 0.95, 0.2)},
  {phrase: seq([1, 8 / 7, 7 / 6, 4 / 3, 3 / 2, 7 / 4, 2]), chord: [1, 7 / 6, 3 / 2, 7 / 4]});
patch('xss.xen-ji-overtone', 'Overtone Choir', 'Xen reference', 'Overtone-singing style: a fixed formant (band-pass) selects harmonics 8–12 as the macro Tone sweeps.', ['xen', 'JI', 'overtone', 'formant'],
  {...wt('a', 'classic', 2 / 3), ...bp(1500, 0.85, 0, 0), ...amp(0.2, 0.5, 1, 0.6), ...lfo(1, 'sine', 0.15), routes: [r('lfo1', 'filter.cutoff', 600)], ...reverb(0.25, 2.5)},
  {root: 147, register: [98, 330], phrase: [[1, 0, 3]], chord: [1]});
patch('xss.xen-13edt-bp', 'Bohlen–Pierce Clarinet', 'Xen reference', '13edt clarinet: odd harmonics only, so the tritave (3:1) and BP intervals (9:7, 7:5, 5:3) sound consonant.', ['xen', '13edt', 'Bohlen–Pierce', 'clarinet'],
  {...add('a', selectedHarmonicSpectrum({select: 'odd', count: 7}, {rolloff: 1.1})), ...lp(3000, 0.05, 0, 0.6), ...amp(0.04, 0.2, 0.95, 0.15)},
  {phrase: seq(t13([0, 2, 3, 4, 6, 7, 9, 10, 12, 13]), 0.22, 0.2), chord: t13([0, 6, 10])});
patch('xss.xen-13edt-mapped', '13edt Mapped Bell', 'Xen reference', 'Bell whose partials are odd harmonics mapped to 13edt pitches (frozen derivation).', ['xen', '13edt', 'mapped spectrum', 'bell'],
  {...add('a', mappedSpectrum(ed(13, '3/1'), 9, {harmonics: [1, 3, 5, 7, 9, 11, 13, 15, 17], rolloff: 0.9})), ...amp(0.001, 3, 0, 1.2, {decayCurve: 0.8}), ...reverb(0.2, 2.4)},
  {phrase: seq(t13([0, 3, 6, 10, 13])), chord: t13([0, 6, 10])});
patch('xss.xen-13edt-pad', 'Tritave Pad', 'Xen reference', '13edt pad on a reed table with odd emphasis; slow chorus.', ['xen', '13edt', 'pad'],
  {...wt('a', 'reed', 0, {unison: '2', unisonDetune: 5, unisonWidth: 0.8}), 'a.oddEven': 0.6, ...lp(2200, 0.05, 300, 0.5), ...amp(0.7, 1, 0.9, 1.5), ...reverb(0.3, 3)},
  {phrase: [[1, 0, 2.6], [t13([6])[0], 0.1, 2.5], [t13([10])[0], 0.2, 2.4]], chord: t13([0, 6, 10])});
patch('xss.xen-13edt-pluck', 'Tritave Pluck', 'Xen reference', '13edt pluck: odd-only wavetable balance (odd/even +1) with a short filter envelope.', ['xen', '13edt', 'pluck'],
  {...wt('a', 'classic', 2 / 3), 'a.oddEven': 1, ...lp(600, 0.25, 3600, 0.6), ...fenv(0.001, 0.2, 0, 0.15), ...amp(0.001, 0.8, 0, 0.3), ...delay(0.15, '1/3', 0.3)},
  {phrase: seq(t13([0, 3, 4, 6, 7, 10, 13]), 0.18, 0.16), chord: t13([0, 6, 10])});

// ---- Classic and Spectral (21): the retired engines' presets as hybrid patches, same IDs (D-049) ---------------
// Converted by convert.mjs (levels and spectra matched to the retired engines' renders), then
// calibrated like every other entry. Only values that differ from the hybrid defaults are kept.
{
  const defaults = resolveValues(HYBRID, {});
  const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const ENGINE = {'xs.subtractive': 'subtractive', 'xs.additive': 'additive', 'xs.fm': 'FM', 'xs.pm': 'PM', 'xs.sample': 'sample'};
  for (const p of LEGACY_PRESETS) {
    const {values} = convertValues(p.definition.id, p.values);
    const over = Object.fromEntries(Object.entries(values).filter(([k, v]) => !same(v, defaults[k])));
    delete over.macros; delete over.routes;
    patch(p.presetId, p.name, p.definition.id === 'xs.additive' ? 'Spectral' : 'Classic',
      (p.description ? p.description + ' ' : '') + 'Classic XenSound ' + ENGINE[p.definition.id] + ' preset, now a hybrid patch.',
      [...p.tags, 'classic'], over);
  }
}

// ---- Build ----------------------------------------------------------------------------------------------------------------------------
function finish({presetId, name, family, description, tags, values, meta}) {
  let v = {...values};
  if (!v.macros) Object.assign(v, (() => { const m = autoMacros(v); return {macros: m.macros, routes: [...(v.routes ?? []), ...m.routes]}; })());
  const cal = BANK_CALIBRATION[presetId];
  if (cal) {
    const field = (v['fx.drive'] ?? 0) > 0 ? 'fx.trim' : 'output.level';
    v[field] = Number(((v[field] ?? 1) * cal.factor).toFixed(4));
  }
  const preset = validatePreset({presetId, name, category: family, tags: ['hybrid', ...tags], description, definition: HY, values: v});
  const d = FAMILY_DEFAULTS[family];
  const root = meta.root ?? d.root;
  const cost = hybridCost(preset.values);
  return freeze({preset, family, reference: family === 'Reference' || family === 'Init',
    register: freeze({lo: meta.register?.[0] ?? d.register[0], hi: meta.register?.[1] ?? d.register[1], root}),
    phrase: freeze((meta.phrase ?? d.phrase).map(([ratio, start, duration]) => freeze({ratio, start, duration}))),
    chord: freeze([...(meta.chord ?? d.chord)]),
    costOVE: Number(cost.toFixed(2)), costRating: costRating(cost), calibration: cal ?? null});
}

export const HYBRID_BANK = freeze(RAW.map(finish));
export const HYBRID_PRESETS = freeze(HYBRID_BANK.map(e => e.preset));
export const HYBRID_INIT_ID = 'xss.init';
const byId = new Map(HYBRID_BANK.map(e => [e.preset.presetId, e]));
export const bankEntry = presetId => byId.get(presetId) ?? null;
/** Raw (uncalibrated) values of an entry, for the calibration script. */
export function uncalibratedValues(presetId) {
  const raw = RAW.find(x => x.presetId === presetId);
  if (!raw) throw new RangeError('Unknown bank entry ' + presetId + '.');
  const v = {...raw.values};
  if (!v.macros) { const m = autoMacros(v); v.macros = m.macros; v.routes = [...(v.routes ?? []), ...m.routes]; }
  return resolveValues(HYBRID, v);
}
