// B.05.4 operator engines.
//
// xs-fm (native). Operator k is a sine OscillatorNode at f_k(t) = r_k·f0(t) + offset_k. A modulator j
// feeding k contributes Δf_j(t)·(y_j + bias_j) Hz to k's frequency, through a depth GainNode whose
// gain is Δf_j(t) = I_j·(r_j·f0(t) + offset_j) ("tracked", constant index along glides: the r_j·f0
// part is scheduled with the same exponential ramps as the pitch, the offset part is a constant added
// to the gain parameter) or Δf_j = I_j·f_j(onset) ("fixed-hz", the index drifts with the pitch).
// Carriers are summed with their levels and their own Nyquist taper (evaluated on r_k·f0).
// Native nodes cannot express feedback or phase modulation (research §2.5); those are xs-pm.
//
// xs-pm (AudioWorklet xs-pm-operators). Phase modulation with the same algorithms, index in
// radians, constant along any glide by construction, operator feedback.
import {ALGORITHMS, operatorTable, checkNyquist} from '../definitions.mjs';
import {taperPlan, scheduleTrajectory, applyPlan, trajectoryEnd, taperGain, nominalAt} from '../trajectory.mjs';
import {envelopeStage, discard, RETUNE_TIME_CONSTANT} from './common.mjs';
import {loadWorklets, requireWorklets, watchWorkletNode} from '../worklets.mjs';

// Upper bounds of every measurement in Chromium, Firefox and WebKit (D-034; bench/xensound-cost.mjs):
// FM 2.4–4.9 OVE for 2–4 operators (native nodes); PM up to 7.8 / 10.5 / 13.3 OVE for 2 / 3 / 4
// operators (Firefox; one AudioWorklet node per voice).
export const OPERATOR_COST = Object.freeze({fmBase: 1, fmOperator: 1.6, pmBase: 2.4, pmOperator: 2.75});

const usedOps = values => operatorTable(values).ops.filter(o => o.used);

export function fmCost(values) {
  checkNyquist(values);
  return OPERATOR_COST.fmBase + OPERATOR_COST.fmOperator * usedOps(values).length;
}
export function pmCost(values) {
  checkNyquist(values);
  return OPERATOR_COST.pmBase + OPERATOR_COST.pmOperator * usedOps(values).length;
}

function buildFm(v) {
  const {context, values, at, release, hz, points} = v;
  const sr = context.sampleRate, start = values['nyquist.start'], stop = values['nyquist.end'];
  const {alg, ops} = operatorTable(values);
  const stage = envelopeStage(v), nodes = [...stage.nodes], sources = [];
  const make = node => { nodes.push(node); return node; };
  try {
    const end = release === null ? trajectoryEnd(points) : Math.max(trajectoryEnd(points), release - at);
    const tracked = values['index.tracking'] === 'tracked';
    const unit = make(context.createConstantSource());   // constant 1 for fixed offsets and biases
    unit.offset.value = 1;
    sources.push(unit);
    const built = new Map(), carriers = [], depths = [];
    for (const op of ops.filter(o => o.used)) {
      const osc = make(context.createOscillator());
      osc.type = 'sine';
      scheduleTrajectory(osc.frequency, hz, points, at, op.ratio);
      if (op.offsetHz !== 0) { const off = make(context.createGain()); off.gain.value = op.offsetHz; unit.connect(off); off.connect(osc.frequency); }
      let out = osc;
      if (op.decay > 0) {
        const d = make(context.createGain());
        d.gain.value = 1; d.gain.setValueAtTime(1, at); d.gain.setTargetAtTime(0, at, op.decay);
        osc.connect(d); out = d;
      }
      sources.push(osc);
      built.set(op.k, {op, osc, out});
    }
    for (const [j, k] of alg.edges) {
      const m = built.get(j), c = built.get(k);
      if (m.op.index === 0) continue;
      const depth = make(context.createGain()), scaled = make(context.createGain());
      if (tracked) {
        scheduleTrajectory(depth.gain, hz, points, at, m.op.index * m.op.ratio);
        if (m.op.offsetHz !== 0) { const o = make(context.createGain()); o.gain.value = m.op.index * m.op.offsetHz; unit.connect(o); o.connect(depth.gain); }
      } else {
        const onsetHz = m.op.index * (m.op.ratio * hz + m.op.offsetHz);
        depth.gain.value = onsetHz; depth.gain.setValueAtTime(onsetHz, at);
      }
      m.out.connect(depth);
      if (m.op.bias !== 0) { const b = make(context.createGain()); b.gain.value = m.op.bias; unit.connect(b); b.connect(depth); }
      // depth -> scaled (gain 1; modulation target 'fm.index' adds m, giving index I·(1 + m)) -> carrier frequency.
      scaled.gain.value = 1;
      depth.connect(scaled);
      scaled.connect(c.osc.frequency);
      depths.push({depth, m, scaled});
    }
    const mix = make(context.createGain());
    mix.gain.value = 1;
    mix.connect(stage.input);
    for (const k of alg.carriers) {
      const c = built.get(k);
      const level = make(context.createGain());
      level.gain.value = 0;
      applyPlan(level.gain, taperPlan({ratio: c.op.ratio, hz, points, end, sampleRate: sr, start, stop, scale: c.op.level}), at);
      c.out.connect(level);
      level.connect(mix);
      carriers.push({c, level});
    }
    for (const s of sources) s.start(at);
    if (stage.stopAt !== null) for (const s of sources) s.stop(stage.stopAt);
    return {
      sources, nodes, stopAt: stage.stopAt,
      targets: {'pitch.offset': {unit: 'cents', params: [...built.values()].map(b => b.osc.detune)},
        'fm.index': {unit: 'factor', params: depths.map(d => d.scaled.gain)}},
      release(t) { const s = stage.releaseAt(t); for (const x of sources) x.stop(s); return s; },
      retune(next, now) {
        for (const b of built.values()) b.osc.frequency.setTargetAtTime(next * b.op.ratio, now, RETUNE_TIME_CONSTANT);
        if (tracked) for (const {depth, m} of depths) depth.gain.setTargetAtTime(m.op.index * m.op.ratio * next, now, RETUNE_TIME_CONSTANT);
        for (const {c, level} of carriers) level.gain.setTargetAtTime(c.op.level * taperGain(next * c.op.ratio, sr, start, stop), now, RETUNE_TIME_CONSTANT);
      }
    };
  } catch (error) { discard(sources, nodes); throw error; }
}

function buildPm(v) {
  const {context, values, at, hz, points, resources} = v;
  const sr = context.sampleRate;
  const {alg, ops} = operatorTable(values, true);
  const stage = envelopeStage(v), nodes = [...stage.nodes], sources = [];
  try {
    const used = ops.filter(o => o.used);
    const position = new Map(used.map((o, i) => [o.k, i]));
    const matrix = used.map(o => alg.edges.filter(([, k]) => k === o.k).map(([j]) => position.get(j)));
    // Modulators are evaluated before what they modulate: highest operator number first.
    const order = used.map((o, i) => [o.k, i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
    const node = new AudioWorkletNode(resources.raw, 'xs-pm-operators', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: {operators: used.map(o => ({ratio: o.ratio, offsetHz: o.offsetHz, index: o.index, level: o.level, bias: o.bias,
        feedback: o.feedback, carrier: o.carrier, decay: o.decay})), matrix, order, startFrame: Math.round(at * sr),
      taperStart: values['nyquist.start'], taperEnd: values['nyquist.end']}});
    watchWorkletNode(node, resources, 'PM voice');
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
      targets: {'pitch.offset': {unit: 'cents', params: [node.parameters.get('detune')]},
        'fm.index': {unit: 'factor', params: [node.parameters.get('index')]}},
      release(t) { const s = stage.releaseAt(t); life.stop(s); return s; },
      retune(next, now) { frequency.setTargetAtTime(next, now, RETUNE_TIME_CONSTANT); }
    };
  } catch (error) { discard(sources, nodes); throw error; }
}

export const FM_ENGINE = Object.freeze({engineId: 'xs-fm', engineVersion: 1, costPerVoice: fmCost,
  tailSeconds: values => values['amp.release'], build: buildFm});

export const PM_ENGINE = Object.freeze({engineId: 'xs-pm', engineVersion: 1, costPerVoice: pmCost,
  tailSeconds: values => values['amp.release'],
  async prepare({resources}) { await loadWorklets(resources); },
  build: v => { requireWorklets(v.resources); return buildPm(v); }});

/** Carson's rule bandwidth estimate (Hz) of a two-operator FM/PM pair: 2·(I·fm + fm). */
export const carsonBandwidth = (index, modulatorHz) => 2 * (index * modulatorHz + modulatorHz);

/**
 * Largest nominal frequency at which a 2-operator pair's Carson bandwidth stays below the taper end:
 * fc + (I + 1)·fm <= end·fs, with fc = rc·f0, fm = rm·f0.
 */
export const aliasFreeLimitHz = (index, carrierRatio, modulatorRatio, sampleRate, end = 0.45) =>
  end * sampleRate / (carrierRatio + (index + 1) * modulatorRatio);

export {ALGORITHMS, nominalAt};
