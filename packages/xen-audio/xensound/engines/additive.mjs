// B.05.3 xs-additive engine. Two explicit runtimes (D-005, D-027):
//  native  — one phase-offset OscillatorNode + taper gain (+ optional decay gain) per partial. Exact
//            exponential frequency ramps, as the accepted oscillator voice.
//  worklet — one AudioWorkletNode sine bank per voice (xs-additive-bank): per-sample phase
//            accumulation, the taper evaluated per sample, constant main-thread cost per voice.
// Both follow the nominal trajectory × ratio, apply the smooth Nyquist taper (D-026) and the B.05.2
// amplitude envelope. Neither ever changes the nominal pitch (D-009).
import {checkNyquist} from '../definitions.mjs';
import {taperPlan, taperGain, scheduleTrajectory, applyPlan, lowestNominal, trajectoryEnd} from '../trajectory.mjs';
import {envelopeStage, discard, phaseWave, RETUNE_TIME_CONSTANT} from './common.mjs';
import {loadWorklets, requireWorklets, watchWorkletNode} from '../worklets.mjs';

/**
 * Cost model in OVE (one basic oscillator voice = 1), D-034: upper bounds of every measurement in
 * Chromium, Firefox and WebKit (bench/xensound-cost.mjs; CI JSON docs/history/b05-xensound-cost-ci-*.json).
 * - worklet: base + linear + quadratic term, because Firefox's cost grows faster than linearly
 *   (128 partials: 161.9 OVE measured, 165.6 modelled; Chromium 36.4, WebKit 34.7).
 * - native: up to NATIVE_FIREFOX_PARTIAL_LIMIT partials, 4 OVE per partial bounds Firefox (16 partials:
 *   64.0 measured); beyond that, only Chromium and WebKit allow native voices (1.35 per further partial
 *   bounds both). Firefox native cost is superlinear (32 partials: 318.5 OVE), so no linear model can
 *   bound it: native voices above the limit are refused in Firefox with an explicit message.
 * Every partial counts, including partials a voice skips because they lie above the taper.
 */
export const ADDITIVE_COST = Object.freeze({nativeBase: 0.6, nativePartial: 4, nativePartialBeyond: 1.35, nativeDecay: 0.5,
  workletBase: 1.5, workletPartial: 0.45, workletQuadratic: 0.0065});
export const NATIVE_FIREFOX_PARTIAL_LIMIT = 16;

/** Partial limit of the native runtime in the running browser (Infinity unless it is Firefox, D-034). */
export function nativePartialLimit(userAgent = globalThis.navigator?.userAgent ?? '') {
  return /\bFirefox\/\d/.test(userAgent) ? NATIVE_FIREFOX_PARTIAL_LIMIT : Infinity;
}

export function additiveCost(values, {userAgent} = {}) {
  checkNyquist(values);
  const partials = values.spectrum.partials, n = partials.length;
  if (values.runtime === 'worklet') return ADDITIVE_COST.workletBase + ADDITIVE_COST.workletPartial * n + ADDITIVE_COST.workletQuadratic * n * n;
  const limit = nativePartialLimit(userAgent);
  if (n > limit) throw new RangeError('Native additive voices are limited to ' + limit + ' partials in this browser (its cost grows faster than the budget can bound); use the worklet runtime. This spectrum has ' + n + '.');
  const decays = partials.filter(p => p.decay > 0).length, first = Math.min(n, NATIVE_FIREFOX_PARTIAL_LIMIT);
  return ADDITIVE_COST.nativeBase + ADDITIVE_COST.nativePartial * first + ADDITIVE_COST.nativePartialBeyond * (n - first) + ADDITIVE_COST.nativeDecay * decays;
}

function buildNative(v) {
  const {context, values, at, release, hz, points, resources} = v;
  const sr = context.sampleRate, start = values['nyquist.start'], stop = values['nyquist.end'];
  const stage = envelopeStage(v), nodes = [...stage.nodes], sources = [], partials = [];
  try {
    const end = release === null ? trajectoryEnd(points) : Math.max(trajectoryEnd(points), release - at);
    for (const p of values.spectrum.partials) {
      if (p.amplitude === 0) continue;
      // A scheduled voice never instantiates a partial that stays above the taper end for its whole
      // trajectory (it would be multiplied by zero throughout). Held voices keep every partial for retuning.
      if (release !== null && lowestNominal(hz, points) * p.ratio >= stop * sr) continue;
      const osc = context.createOscillator(), gain = context.createGain();
      nodes.push(osc, gain);
      osc.setPeriodicWave(phaseWave(context, resources, p.phase));
      scheduleTrajectory(osc.frequency, hz, points, at, p.ratio);
      gain.gain.value = 0;
      applyPlan(gain.gain, taperPlan({ratio: p.ratio, hz, points, end, sampleRate: sr, start, stop, scale: p.amplitude}), at);
      osc.connect(gain);
      if (p.decay > 0) {
        const decay = context.createGain();
        nodes.push(decay);
        decay.gain.value = 1;
        decay.gain.setValueAtTime(1, at);
        decay.gain.setTargetAtTime(0, at, p.decay);   // exact e^(−t/τ) (modal synthesis, S7)
        gain.connect(decay);
        decay.connect(stage.input);
      } else gain.connect(stage.input);
      sources.push(osc);
      partials.push({osc, gain, ratio: p.ratio, amplitude: p.amplitude});
    }
    for (const s of sources) s.start(at);
    if (stage.stopAt !== null) for (const s of sources) s.stop(stage.stopAt);
    return {
      sources, nodes, stopAt: stage.stopAt,
      targets: {'pitch.offset': {unit: 'cents', params: partials.map(p => p.osc.detune)}},
      release(t) { const stopAt = stage.releaseAt(t); for (const s of sources) s.stop(stopAt); return stopAt; },
      retune(next, now) {
        for (const p of partials) {
          p.osc.frequency.setTargetAtTime(next * p.ratio, now, RETUNE_TIME_CONSTANT);
          p.gain.gain.setTargetAtTime(p.amplitude * taperGain(next * p.ratio, sr, start, stop), now, RETUNE_TIME_CONSTANT);
        }
      }
    };
  } catch (error) { discard(sources, nodes); throw error; }
}

function buildWorklet(v) {
  const {context, values, at, release, hz, points, resources} = v;
  const sr = context.sampleRate;
  const stage = envelopeStage(v), nodes = [...stage.nodes], sources = [];
  try {
    const list = values.spectrum.partials.filter(p => p.amplitude > 0);
    const node = new AudioWorkletNode(resources.raw, 'xs-additive-bank', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: {ratios: list.map(p => p.ratio), amps: list.map(p => p.amplitude), phases: list.map(p => p.phase),
        decays: list.map(p => p.decay), startFrame: Math.round(at * sr), taperStart: values['nyquist.start'], taperEnd: values['nyquist.end']}});
    watchWorkletNode(node, resources, 'additive voice');
    nodes.push(node);
    const frequency = node.parameters.get('frequency');
    scheduleTrajectory(frequency, hz, points, at, 1);
    const life = context.createConstantSource();
    life.offset.value = 0;
    nodes.push(life);
    life.connect(node);
    node.connect(stage.input);
    sources.push(life);
    life.start(at);
    if (stage.stopAt !== null) life.stop(stage.stopAt);
    return {
      sources, nodes, stopAt: stage.stopAt,
      targets: {'pitch.offset': {unit: 'cents', params: [node.parameters.get('detune')]}},
      release(t) { const stopAt = stage.releaseAt(t); life.stop(stopAt); return stopAt; },
      retune(next, now) { frequency.setTargetAtTime(next, now, RETUNE_TIME_CONSTANT); }
    };
  } catch (error) { discard(sources, nodes); throw error; }
}

export const ADDITIVE_ENGINE = Object.freeze({
  engineId: 'xs-additive', engineVersion: 1,
  costPerVoice: additiveCost,
  tailSeconds: values => values['amp.release'],
  async prepare({resources, values}) { if (values.runtime === 'worklet') await loadWorklets(resources); },
  build: v => {
    if (v.values.runtime === 'worklet') { requireWorklets(v.resources); return buildWorklet(v); }
    return buildNative(v);
  }
});
