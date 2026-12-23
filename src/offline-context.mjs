// OfflineAudioContext wrapped so createXenAudioEngine's readiness checks pass while every node and
// the clock stay real. Used by the PCM tests, the benchmarks and the XenSound lab's measurements.
// `raw` exposes the real context for constructors such as AudioWorkletNode (B.05.3+).
const FACTORIES = ['createGain', 'createOscillator', 'createWaveShaper', 'createBiquadFilter', 'createBufferSource',
  'createBuffer', 'createPeriodicWave', 'createConstantSource', 'createStereoPanner', 'createDelay', 'createConvolver',
  'createDynamicsCompressor', 'createChannelMerger', 'createChannelSplitter', 'createIIRFilter'];

//
// `finished` turns true when the render completes; `whenFinished(fn)` runs fn then (or now, if it
// already has). Engines use it for audio-clock timers: once an offline render is complete no source
// will ever end again, and some browsers (Firefox) dispatch "ended" events only after completion.
export function offlineAdapter(ctx) {
  const pending = new Set();
  const adapter = {state: 'running', get currentTime() { return ctx.currentTime; }, sampleRate: ctx.sampleRate, destination: ctx.destination,
    raw: ctx, audioWorklet: ctx.audioWorklet, addEventListener() {}, removeEventListener() {},
    finished: false,
    whenFinished(fn) {
      if (adapter.finished) { fn(); return () => {}; }
      pending.add(fn);
      return () => pending.delete(fn);
    }};
  ctx.addEventListener?.('complete', () => {
    adapter.finished = true;
    for (const fn of [...pending]) { pending.delete(fn); try { fn(); } catch {} }
  });
  for (const name of FACTORIES) if (typeof ctx[name] === 'function') adapter[name] = ctx[name].bind(ctx);
  return adapter;
}
