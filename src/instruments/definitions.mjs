// B.05.2 built-in instrument definitions. Pure data; engines implement them.
import {defineParameter as p} from './params.mjs';
import {findRegisteredDefinition} from './registry.mjs';

const freeze = Object.freeze;
const WAVES = ['sine', 'triangle', 'sawtooth', 'square', 'pulse', 'custom'];

function oscillator(n, level) {
  const o = 'osc' + n;
  return [
    p({path: o + '.wave', label: 'Oscillator ' + n + ' waveform', unit: 'enum', enumValues: WAVES, default: n === 1 ? 'sawtooth' : 'sine'}),
    p({path: o + '.pulseWidth', label: 'Oscillator ' + n + ' pulse width', unit: 'normalized', range: [0.01, 0.99], default: 0.5}),
    p({path: o + '.harmonics', label: 'Oscillator ' + n + ' custom harmonics', unit: 'harmonics', default: [1]}),
    p({path: o + '.level', label: 'Oscillator ' + n + ' level', unit: 'gain', range: [0, 1], default: level}),
    p({path: o + '.ratio', label: 'Oscillator ' + n + ' frequency ratio', unit: 'ratio', range: [1 / 64, 64], scale: 'log', default: 1}),
    p({path: o + '.detune', label: 'Oscillator ' + n + ' detune', unit: 'cents', range: [-1200, 1200], default: 0})
  ];
}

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

/** Build a frozen definition (also used by the xensound layer for registered definitions). */
export function definition(d) {
  const byPath = new Map(d.parameters.map(s => [s.path, s]));
  if (byPath.size !== d.parameters.length) throw new Error('Duplicate parameter in ' + d.definitionId);
  return freeze({...d, parameters: freeze(d.parameters), byPath});
}

/**
 * basic-oscillator@1: the accepted XenCore voice. One built-in oscillator, 4 ms linear attack
 * to `dynamic x output.level`, flat sustain, 60 ms raised-cosine release on the shared gate.
 * Played through the original code path, so it is sample-identical to scheduleFrequencyVoices.
 */
export const BASIC_OSCILLATOR = definition({
  definitionId: 'xs.basic-oscillator', version: 1, engine: 'basic-oscillator', engineVersion: 1,
  name: 'Basic oscillator',
  description: 'The original XenCore oscillator voice, kept as the regression and tuning reference.',
  parameters: [
    p({path: 'osc.wave', label: 'Waveform', unit: 'enum', enumValues: ['sine', 'triangle', 'sawtooth', 'square'], default: 'sine'}),
    p({path: 'output.level', label: 'Output level', unit: 'gain', range: [0, 1], default: 1})
  ]
});

/**
 * subtractive@1: up to three oscillators (ratio and detune relative to the nominal pitch) and
 * seeded white noise, a key-tracked biquad filter with envelope, and an amplitude envelope.
 * Voice gain = dynamic x output.level x E(t).
 */
export const SUBTRACTIVE = definition({
  definitionId: 'xs.subtractive', version: 1, engine: 'subtractive', engineVersion: 1,
  name: 'Subtractive',
  description: 'Oscillators and noise through a resonant filter, with amplitude and filter envelopes.',
  parameters: [
    ...oscillator(1, 1), ...oscillator(2, 0), ...oscillator(3, 0),
    p({path: 'noise.level', label: 'Noise level', unit: 'gain', range: [0, 1], default: 0}),
    ...envelope('amp', 'Amplitude', {attack: 0.004, decay: 0.1, sustain: 1, release: 0.06}),
    p({path: 'filter.type', label: 'Filter type', unit: 'enum', enumValues: ['off', 'lowpass', 'highpass', 'bandpass', 'notch'], default: 'off'}),
    p({path: 'filter.cutoff', label: 'Filter cutoff at the tracking reference', unit: 'hz', range: [10, 20000], scale: 'log', default: 2000}),
    p({path: 'filter.keyTrack', label: 'Filter key tracking (0 fixed, 1 follows pitch)', unit: 'normalized', range: [0, 1], default: 0}),
    p({path: 'filter.trackReference', label: 'Key-tracking reference frequency', unit: 'hz', range: [15, 16000], scale: 'log', default: 220}),
    p({path: 'filter.resonance', label: 'Filter resonance (Q)', unit: 'q', range: [0.0001, 30], scale: 'log', default: Math.SQRT1_2}),
    p({path: 'filter.envAmount', label: 'Filter envelope amount', unit: 'cents', range: [-9600, 9600], default: 0}),
    ...envelope('fenv', 'Filter envelope', {attack: 0.004, decay: 0.2, sustain: 0, release: 0.1}),
    p({path: 'output.level', label: 'Output level (loudness normalisation)', unit: 'gain', range: [0, 8], default: 1})
  ]
});

export const BUILTIN_DEFINITIONS = freeze([BASIC_OSCILLATOR, SUBTRACTIVE]);

export function getDefinition(id, version) {
  const found = BUILTIN_DEFINITIONS.find(d => d.definitionId === id && d.version === version) ??
    findRegisteredDefinition(id, version);
  if (!found) throw new RangeError('Unknown instrument definition ' + id + '@' + version + '.');
  return found;
}
