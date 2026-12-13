// OfflineAudioContext wrapped so createXenAudioEngine's readiness checks pass while every node and
// the clock stay real. Used by the PCM tests, the benchmarks and the XenSound lab's measurements.
// `raw` exposes the real context for constructors such as AudioWorkletNode (B.05.3+).
const FACTORIES = ['createGain', 'createOscillator', 'createWaveShaper', 'createBiquadFilter', 'createBufferSource',
  'createBuffer', 'createPeriodicWave', 'createConstantSource', 'createStereoPanner', 'createDelay', 'createConvolver',
  'createDynamicsCompressor', 'createChannelMerger', 'createChannelSplitter', 'createIIRFilter'];

export function offlineAdapter(ctx) {
  const adapter = {state: 'running', get currentTime() { return ctx.currentTime; }, sampleRate: ctx.sampleRate, destination: ctx.destination,
    raw: ctx, audioWorklet: ctx.audioWorklet, addEventListener() {}, removeEventListener() {}};
  for (const name of FACTORIES) if (typeof ctx[name] === 'function') adapter[name] = ctx[name].bind(ctx);
  return adapter;
}
