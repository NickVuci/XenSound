// TEST FIXTURE, not part of XenSound. The retired native-node subtractive engine (XenSound 0.2.0),
// registered under its old engine id so the voice-shell tests can exercise the instrument path
// (budget, atomic batches, cancellation, held voices) against a real multi-node graph on a recording
// fake context. Instruments of xs.subtractive reach it only where synthesis.mjs (which converts them
// to the hybrid engine, D-049) is not imported, as in these tests.
// B.05.2 subtractive@1 engine: builds one voice's source subgraph from native Web Audio nodes.
// The shared voice shell (src/engine.mjs) owns the gate, groups, revisions, capacity and cancellation.
//
//   osc_n -> mix_n ┐
//   noise -> mixN ─┼-> [biquad] -> amp (dynamic x level x ADS) -> rel (R) -> shell gate
//
// Pitch: every oscillator follows the nominal log-frequency trajectory times ratio * 2^(detune/1200),
// using the same exponential ramps as the basic oscillator voice. Filter frequency follows
// cutoff * (f0 / reference)^keyTrack (also exponential between pitch knots, hence exact); the filter
// envelope is applied in cents on the biquad's detune parameter.
import {envelopeFrom, planEnvelope, planRelease, envelopeValue} from '../../src/instruments/envelope.mjs';
import {waveTable} from '../../src/instruments/waves.mjs';
import {registerEngine} from '../../src/instruments/registry.mjs';

const activeOscillators = values => [1, 2, 3].filter(n => values['osc' + n + '.level'] > 0);

export const NYQUIST_FRACTION = 0.45;   // static per-oscillator exclusion limit (decision D-017)
export const STOP_MARGIN = 0.01;
const RETUNE_TIME_CONSTANT = 0.008;

function applyPlan(param, points, base, fromIndex = 0) {
  param.setValueAtTime(points[fromIndex].v, base + points[fromIndex].t);
  for (let i = fromIndex + 1; i < points.length; i++) param.linearRampToValueAtTime(points[i].v, base + points[i].t);
}

function scheduleFrequency(param, hz, points, at, map) {
  param.value = map(hz);
  param.setValueAtTime(map(hz), at);
  for (const p of points ?? []) param.exponentialRampToValueAtTime(map(p.hz), at + p.offsetSeconds);
}

export const qForNode = (type, q) => type === 'lowpass' || type === 'highpass' ? 20 * Math.log10(q) : q;

export function seedHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Deterministic white noise (xorshift32) for the per-context shared noise buffer. */
export function noiseSamples(length, seed = 0x9e3779b9) {
  const out = new Float32Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    out[i] = (x / 0x100000000) * 2 - 1;
  }
  return out;
}

/** Frequencies the oscillator reaches over the event, used for the static Nyquist exclusion. */
function peakHz(hz, points) {
  return Math.max(hz, ...(points ?? []).map(p => p.hz));
}

/**
 * @param {{context:BaseAudioContext, destination:AudioNode, values:object, at:number,
 *   release:number|null, hz:number, points:{offsetSeconds:number,hz:number}[]|null, gainScale:number,
 *   seed:string, resources:{periodicWave(table):PeriodicWave, noiseBuffer():AudioBuffer}}} v
 * `release` is the audio-clock musical release (null for a held voice).
 */
export function buildSubtractiveVoice(v) {
  const {context, destination, values, at, release, hz, points, gainScale, seed, resources} = v;
  const nodes = [], sources = [], oscillators = [];
  const limit = NYQUIST_FRACTION * context.sampleRate;
  const ampEnv = envelopeFrom(values, 'amp'), filterEnv = envelopeFrom(values, 'fenv');
  const make = node => { nodes.push(node); return node; };
  try {
    const amp = make(context.createGain()), rel = make(context.createGain());
    amp.gain.value = 0;
    rel.gain.value = 1;
    let input = amp, filter = null;
    if (values['filter.type'] !== 'off') {
      filter = make(context.createBiquadFilter());
      filter.type = values['filter.type'];
      // `filter.resonance` is always a linear Q. Web Audio reads Q in dB for lowpass/highpass
      // (alpha = sin(w0) / (2 * 10^(Q/20))) and linearly for bandpass/notch, so convert.
      filter.Q.value = qForNode(values['filter.type'], values['filter.resonance']);
      input = filter;
      filter.connect(amp);
    }
    amp.connect(rel);
    rel.connect(destination);

    for (const n of activeOscillators(values)) {
      const o = 'osc' + n + '.', factor = values[o + 'ratio'] * 2 ** (values[o + 'detune'] / 1200);
      if (peakHz(hz, points) * factor >= limit) continue;   // excluded for this voice (documented)
      const osc = make(context.createOscillator()), mix = make(context.createGain());
      const table = waveTable(values[o + 'wave'], {pulseWidth: values[o + 'pulseWidth'], harmonics: values[o + 'harmonics']});
      if (table) osc.setPeriodicWave(resources.cache('wave:' + table.key, () => { const {real, imag} = table.make(); return context.createPeriodicWave(real, imag); }));
      else osc.type = values[o + 'wave'];
      // Ratio scales the trajectory; detune uses the oscillator's own cents parameter.
      scheduleFrequency(osc.frequency, hz, points, at, f => f * values[o + 'ratio']);
      osc.detune.value = values[o + 'detune'];
      mix.gain.value = values[o + 'level'];
      osc.connect(mix);
      mix.connect(input);
      sources.push(osc);
      oscillators.push({osc, mix, factor, ratio: values[o + 'ratio'], level: values[o + 'level']});
    }
    if (values['noise.level'] > 0) {
      const src = make(context.createBufferSource()), mix = make(context.createGain());
      src.buffer = resources.cache('noise', () => { const b = context.createBuffer(1, 1 << 17, context.sampleRate); b.getChannelData(0).set(noiseSamples(1 << 17)); return b; });
      src.loop = true;
      mix.gain.value = values['noise.level'];
      src.connect(mix);
      mix.connect(input);
      sources.push(src);
      src.xenOffset = (seedHash(seed) % src.buffer.length) / src.buffer.sampleRate;
    }

    const cutoffFor = f => values['filter.cutoff'] * (f / values['filter.trackReference']) ** values['filter.keyTrack'];
    if (filter) scheduleFrequency(filter.frequency, hz, points, at, cutoffFor);

    const releaseAt = release === null ? null : release - at;
    const ampEnd = Math.max(ampEnv.attack + ampEnv.decay, releaseAt ?? 0) + (releaseAt === null ? 0 : ampEnv.release);
    applyPlan(amp.gain, planEnvelope(ampEnv, {end: ampEnd, scale: gainScale}), at);
    if (releaseAt !== null) applyPlan(rel.gain, planRelease(ampEnv, releaseAt), at);

    const envAmount = values['filter.envAmount'];
    const filterPlan = relAt => planEnvelope(filterEnv, {
      end: relAt === null ? filterEnv.attack + filterEnv.decay : Math.max(relAt, filterEnv.attack + filterEnv.decay) + filterEnv.release,
      releaseAt: relAt, scale: envAmount});
    if (filter && envAmount !== 0) applyPlan(filter.detune, filterPlan(releaseAt), at);

    for (const s of sources) s.start(at, s.xenOffset ?? 0);
    const stopAt = release === null ? null : release + ampEnv.release + STOP_MARGIN;
    if (stopAt !== null) for (const s of sources) s.stop(stopAt);

    // Modulation targets (B.05.6): modulators add signals to these parameters in their natural domain.
    const targets = {'pitch.offset': {unit: 'cents', params: oscillators.map(o => o.osc.detune)}};
    if (filter) targets['filter.cutoff'] = {unit: 'cents', params: [filter.detune]};
    return {
      sources, nodes, stopAt, targets,
      /** Musical release of a held voice at audio time t (instrument release tail). */
      release(t) {
        const r = Math.max(t, at) - at;
        rel.gain.cancelScheduledValues(at + r);
        applyPlan(rel.gain, planRelease(ampEnv, r), at);
        if (filter && envAmount !== 0) {
          const plan = filterPlan(r);
          filter.detune.cancelScheduledValues(at + r);
          filter.detune.setValueAtTime(envAmount * envelopeValue(filterEnv, r, r), at + r);
          const from = plan.findIndex(p => p.t > r);
          if (from > 0) for (let i = from; i < plan.length; i++) filter.detune.linearRampToValueAtTime(plan[i].v, at + plan[i].t);
        }
        const stop = at + r + ampEnv.release + STOP_MARGIN;
        for (const s of sources) s.stop(stop);
        return stop;
      },
      /** Glide a held voice (8 ms time constant, as the basic held voice). */
      retune(next, now) {
        for (const o of oscillators) {
          o.osc.frequency.setTargetAtTime(next * o.ratio, now, RETUNE_TIME_CONSTANT);
          o.mix.gain.setTargetAtTime(next * o.factor >= limit ? 0 : o.level, now, RETUNE_TIME_CONSTANT);
        }
        if (filter) filter.frequency.setTargetAtTime(cutoffFor(next), now, RETUNE_TIME_CONSTANT);
      }
    };
  } catch (error) {
    for (const s of sources) { try { s.stop(); } catch {} }
    for (const n of nodes) { try { n.disconnect(); } catch {} }
    throw error;
  }
}

const COST = {base: 0.5, oscillator: 1.2, noise: 0.5, filter: 2.5};
export const SUBTRACTIVE_TEST_ENGINE = registerEngine(Object.freeze({engineId: 'subtractive', engineVersion: 1,
  costPerVoice: values => COST.base + COST.oscillator * activeOscillators(values).length +
    (values['noise.level'] > 0 ? COST.noise : 0) + (values['filter.type'] !== 'off' ? COST.filter : 0),
  tailSeconds: values => values['amp.release'],
  targets: Object.freeze(['pitch.offset', 'filter.cutoff']),
  build: buildSubtractiveVoice}));
