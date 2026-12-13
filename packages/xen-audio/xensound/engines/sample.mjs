// B.05.5 xs-sample engine. A zone is chosen by the nominal Hz at the voice start and the dynamic
// (definitions.mjs selectZone); playback rate = f0(t) / referenceHz follows the nominal trajectory.
//  native  — AudioBufferSourceNode. Its playbackRate is k-rate (research §1.2): a continuous glide
//            becomes a staircase of 128-frame steps. Measured in B05_5 record.
//  worklet — xs-sampler: per-sample rate and cubic Hermite interpolation, continuous glides.
// Assets must be registered and hash-verified first (assets.mjs); a missing asset rejects the batch.
import {selectZone} from '../definitions.mjs';
import {getSampleAsset} from '../assets.mjs';
import {scheduleTrajectory} from '../trajectory.mjs';
import {envelopeStage, discard, RETUNE_TIME_CONSTANT} from './common.mjs';
import {loadWorklets, requireWorklets, storeBuffer, watchWorkletNode} from '../worklets.mjs';

// Upper bounds of the B.05.5 Chromium measurements (bench/xensound-cost.mjs): native 0.72, worklet 3.95 OVE.
// Upper bounds of every measurement in Chromium, Firefox and WebKit (D-034): native ≤ 3.87, worklet ≤ 7.17 OVE.
export const SAMPLE_COST = Object.freeze({native: 4, worklet: 7.5});

function requireAssets(values) {
  for (const z of values.zones) if (!getSampleAsset(z.assetId))
    throw new RangeError('Sample asset ' + z.assetId + ' is unavailable (not loaded, or it failed its content-hash check).');
}

export function sampleCost(values) {
  requireAssets(values);
  return values.runtime === 'worklet' ? SAMPLE_COST.worklet : SAMPLE_COST.native;
}

function audioBuffer(context, resources, asset) {
  return resources.cache('xs-audiobuffer:' + asset.manifest.assetId + ':' + asset.manifest.sha256, () => {
    const b = context.createBuffer(1, asset.data.length, asset.manifest.sampleRate);
    b.getChannelData(0).set(asset.data);
    return b;
  });
}

function build(v) {
  const {context, values, at, release, hz, points, gainScale, resources} = v;
  requireAssets(values);
  const level = values['output.level'];
  const dynamic = level > 0 ? gainScale / level : 0;
  const zone = selectZone(values.zones, hz, dynamic);
  if (!zone) throw new RangeError('No sample zone covers ' + hz.toFixed(3) + ' Hz at dynamic ' + dynamic.toFixed(3) + '.');
  const asset = getSampleAsset(zone.assetId);
  const stage = envelopeStage({...v, gainScale: gainScale * 10 ** (zone.gainDb / 20)});
  const nodes = [...stage.nodes], sources = [];
  try {
    const worklet = values.runtime === 'worklet';
    if (worklet) {
      requireWorklets(resources);
      const node = new AudioWorkletNode(resources.raw, 'xs-sampler', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: {bufferId: asset.manifest.assetId + ':' + asset.manifest.sha256, referenceHz: zone.referenceHz,
          bufferRate: asset.manifest.sampleRate, loop: !!zone.loop, loopStart: zone.loop?.start ?? 0, loopEnd: zone.loop?.end ?? 0,
          offsetFrames: 0, startFrame: Math.round(at * context.sampleRate)}});
      watchWorkletNode(node, resources, 'sample voice');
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
      return {sources, nodes, stopAt: stage.stopAt, zone,
        targets: {'pitch.offset': {unit: 'cents', params: [node.parameters.get('detune')]}},
        release(t) { const s = stage.releaseAt(t); life.stop(s); return s; },
        retune(next, now) { frequency.setTargetAtTime(next, now, RETUNE_TIME_CONSTANT); }};
    }
    const src = context.createBufferSource();
    nodes.push(src);
    src.buffer = audioBuffer(context, resources, asset);
    if (zone.loop) { src.loop = true; src.loopStart = zone.loop.start / asset.manifest.sampleRate; src.loopEnd = zone.loop.end / asset.manifest.sampleRate; }
    scheduleTrajectory(src.playbackRate, hz, points, at, 1 / zone.referenceHz);
    src.connect(stage.input);
    sources.push(src);
    src.start(at);
    if (stage.stopAt !== null) src.stop(stage.stopAt);
    return {sources, nodes, stopAt: stage.stopAt, zone,
      targets: {'pitch.offset': {unit: 'cents', params: [src.detune]}},
      release(t) { const s = stage.releaseAt(t); src.stop(s); return s; },
      retune(next, now) { src.playbackRate.setTargetAtTime(next / zone.referenceHz, now, RETUNE_TIME_CONSTANT); }};
  } catch (error) { discard(sources, nodes); throw error; }
}

export const SAMPLE_ENGINE = Object.freeze({engineId: 'xs-sample', engineVersion: 1, costPerVoice: sampleCost,
  tailSeconds: values => values['amp.release'],
  async prepare({resources, values}) {
    requireAssets(values);
    if (values.runtime !== 'worklet') return;
    await loadWorklets(resources);
    for (const z of values.zones) {
      const a = getSampleAsset(z.assetId);
      await storeBuffer(resources, a.manifest.assetId + ':' + a.manifest.sha256, a.data);
    }
  },
  build});
