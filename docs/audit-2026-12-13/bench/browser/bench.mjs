// Browser-side benchmark functions (window.B). Loaded by bench.html; driven by run.mjs through Playwright.
// Everything imports XenStudio's staged copy of XenSound (pinned 38306bc, content-identical to XenSound main).
const XS = '/r/XenStudio/';
const {createXenAudioEngine} = await import(XS + 'packages/xen-audio/index.mjs');
const {offlineAdapter} = await import(XS + 'packages/xen-audio/offline.mjs');
const X = await import(XS + 'packages/xen-audio/synthesis.mjs');
const {instantiate, editInstance} = await import(XS + 'packages/xen-audio/instruments.mjs');
const {createHybridKernel} = await import(XS + 'packages/xen-audio/xensound/hybrid/kernel.mjs');
const D = await import(XS + 'packages/xen-audio/xensound/hybrid/definition.mjs');
const FX = await import(XS + 'packages/xen-audio/xensound/hybrid/fx.mjs');
const {createXenTransport} = await import(XS + 'packages/xen-transport/index.mjs');
const {soundPlayback} = await import(XS + 'apps/workstation/sound-playback.mjs');
const {renderSong} = await import(XS + 'apps/workstation/audio-export.mjs');
const {toAudioEvents} = await import(XS + 'packages/xen-music/index.mjs');
const {buildTidalPrism} = await import('/docs/audit-2026-12-13/bench/fixtures/tidal-prism.mjs');
await X.registerReferenceTone('xs.reference-tone');

const SR = 48000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const preset = id => X.HYBRID_PRESETS.find(p => p.presetId === id) ?? (() => { throw new Error('no preset ' + id); })();
const NOFX = {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.delay.mix': 0, 'fx.reverb.mix': 0};
const inst = (id, {fx = true, iid = 'p'} = {}) => { const i = instantiate(preset(id), {instanceId: iid}); return fx ? i : editInstance(i, NOFX); };
const hzOf = k => 220 * 2 ** ((k % 24) / 17);

async function timed(ctx) { const t = performance.now(); const buf = await ctx.startRendering(); return {ms: performance.now() - t, buf}; }
function offlineEngine(seconds, opts = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const audio = createXenAudioEngine({createContext: () => offlineAdapter(ctx), maxVoices: 4096, budget: 1e6, outputLimiter: false, ...opts});
  return {ctx, audio};
}

// 1 OVE reference: N basic oscillator voices (OscillatorNode -> gain -> gate) as the shell builds them.
export async function refOsc(N = 64, seconds = 10) {
  const run = async n => {
    const ctx = new OfflineAudioContext(2, seconds * SR, SR);
    for (let k = 0; k < n; k++) {
      const o = ctx.createOscillator(), g = ctx.createGain(), gate = ctx.createGain();
      o.frequency.value = hzOf(k); g.gain.value = 0.01; o.connect(g); g.connect(gate); gate.connect(ctx.destination); o.start();
    }
    return (await timed(ctx)).ms;
  };
  await run(8);
  const empty = await run(0), full = await run(N);
  return {N, seconds, emptyMs: empty, ms: full, usPerVoiceSecond: (full - empty) * 1000 / (N * seconds)};
}

// Fixed cost of an AudioWorkletNode that does nothing (plus the engine's ConstantSource lifetime input).
let trivialLoaded = new WeakSet();
async function loadTrivial(ctx) {
  const src = `registerProcessor('noop', class extends AudioWorkletProcessor { process() { return true; } });`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([src], {type: 'text/javascript'})));
}
export async function workletOverhead(N = 256, seconds = 5) {
  const run = async n => {
    const ctx = new OfflineAudioContext(2, seconds * SR, SR); await loadTrivial(ctx);
    for (let k = 0; k < n; k++) {
      const node = new AudioWorkletNode(ctx, 'noop', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]});
      const life = ctx.createConstantSource(); life.offset.value = 0; life.connect(node); node.connect(ctx.destination); life.start();
    }
    return (await timed(ctx)).ms;
  };
  await run(8);
  const empty = await run(0), full = await run(N);
  return {N, seconds, ms: full, emptyMs: empty, usPerNodeSecond: (full - empty) * 1000 / (N * seconds)};
}

// Measured cost of one preset through the real engine (held notes, offline).
export async function presetCost(id, {voices = 16, seconds = 3, fx = true, trials = 3} = {}) {
  const once = async n => {
    const {ctx, audio} = offlineEngine(seconds);
    await audio.prepare();
    const i = inst(id, {fx});
    await audio.prepareInstruments([i]);
    if (n) audio.scheduleInstrumentVoices(Array.from({length: n}, (_, k) => ({voiceId: 'v' + k, onsetAudioSeconds: 0, releaseAudioSeconds: seconds - 0.25,
      frequencyHz: hzOf(k), instrument: i, dynamic: 0.05})), {groupId: 'b'});
    const r = await timed(ctx); await audio.dispose(); return r.ms;
  };
  await once(2);
  const empty = [], full = [];
  for (let t = 0; t < trials; t++) { empty.push(await once(0)); full.push(await once(voices)); }
  const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
  return {id, voices, seconds, fx, ms: med(full), emptyMs: med(empty), usPerVoiceSecond: (med(full) - med(empty)) * 1000 / (voices * seconds),
    modelOVE: D.hybridCost(preset(id).values), modelFxOVE: FX.fxCost(preset(id).values)};
}

// Centralised polyphony prototype: K kernel voices inside ONE AudioWorkletNode vs K nodes (engine path).
export async function centralized(id, K = 64, seconds = 4) {
  const values = editInstance(instantiate(preset(id), {instanceId: 'c'}), NOFX).values;
  const tables = D.hybridTables(values);
  const cfgs = Array.from({length: K}, (_, k) => D.voiceConfig(values, {startFrame: 0, hz: hzOf(k), seed: 'v' + k, dynamic: 0.05}));
  const src = `const HK = (${createHybridKernel.toString()})();
registerProcessor('xs-poly', class extends AudioWorkletProcessor {
  constructor(o) { super(); const {cfgs, tables} = o.processorOptions; const map = new Map(tables.map(t => [t.id, t]));
    this.v = cfgs.map(c => new HK.Voice(c, map, sampleRate)); this.st = cfgs.map(c => c.stereo);
    this.L = new Float32Array(128); this.R = new Float32Array(128);
    this.P = cfgs.map(c => ({freq: new Float32Array([c.onsetHz]), detune: new Float32Array([0]), cutoff: new Float32Array([0]), index: new Float32Array([1]), gate: new Float32Array([1])})); }
  process(i, o) { const L = o[0][0], R = o[0][1], n = L.length;
    for (let k = 0; k < this.v.length; k++) { const q = this.L, r = this.R; this.v[k].process(q, r, n, currentFrame, this.P[k]);
      if (this.st[k]) for (let j = 0; j < n; j++) { L[j] += q[j]; R[j] += r[j]; } else for (let j = 0; j < n; j++) { L[j] += q[j]; R[j] += q[j]; } }
    return true; } });`;
  const runPoly = async () => {
    const ctx = new OfflineAudioContext(2, seconds * SR, SR);
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([src], {type: 'text/javascript'})));
    const node = new AudioWorkletNode(ctx, 'xs-poly', {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {cfgs, tables}});
    const g = ctx.createGain(); g.gain.value = 0.25; node.connect(g); g.connect(ctx.destination);
    return (await timed(ctx)).ms;
  };
  await runPoly();
  const poly = [await runPoly(), await runPoly(), await runPoly()].sort((a, b) => a - b)[1];
  const nodes = await presetCost(id, {voices: K, seconds, fx: false, trials: 3});
  return {id, K, seconds, polyMs: poly, nodesMs: nodes.ms, emptyMs: nodes.emptyMs,
    polyUsPerVoiceSecond: (poly - nodes.emptyMs) * 1000 / (K * seconds), nodesUsPerVoiceSecond: nodes.usPerVoiceSecond};
}

// Effects stages through XenSound's own rack builder, fed with a continuous signal (or silence).
export async function fxStage(stage, {param = 2.5, seconds = 10, input = 'tone', racks = 1} = {}) {
  const base = {...preset('xss.init').values, ...NOFX, 'fx.trim': 1};
  const v = {...base};
  if (stage === 'reverb') Object.assign(v, {'fx.reverb.mix': 0.3, 'fx.reverb.size': param, 'fx.reverb.preDelay': 0.02});
  if (stage === 'delay') Object.assign(v, {'fx.delay.mix': 0.3, 'fx.delay.sync': 'off', 'fx.delay.time': 0.4, 'fx.delay.feedback': 0.5});
  if (stage === 'chorus') Object.assign(v, {'fx.chorus.mix': 0.4});
  if (stage === 'drive') Object.assign(v, {'fx.drive': 0.5});
  const run = async withRack => {
    const ctx = new OfflineAudioContext(2, seconds * SR, SR);
    for (let k = 0; k < racks; k++) {
      const o = ctx.createOscillator(); o.frequency.value = hzOf(k); const g = ctx.createGain(); g.gain.value = input === 'silent' ? 0 : 0.05;
      o.connect(g); o.start();
      if (withRack) { const r = FX.buildRack(ctx, v, ctx.destination, {bpm: 120}); g.connect(r.input); } else g.connect(ctx.destination);
    }
    return (await timed(ctx)).ms;
  };
  await run(true);
  const a = [], b = [];
  for (let t = 0; t < 3; t++) { a.push(await run(false)); b.push(await run(true)); }
  const med = x => [...x].sort((p, q) => p - q)[1];
  return {stage, param, input, racks, seconds, ms: med(b), baseMs: med(a), usPerRackSecond: (med(b) - med(a)) * 1000 / (racks * seconds), modelOVE: FX.fxCost(v)};
}

// Export scaling: N short notes spread over time, all scheduled before rendering (as renderSong does)
// vs scheduled in 1-second windows from OfflineAudioContext.suspend() (same graph, same voices).
export async function exportScaling(N = 1000, {mode = 'upfront', id = 'xss.lead-saw', concurrency = 8, noteSeconds = 0.4, compare = false} = {}) {
  const spacing = noteSeconds / concurrency, seconds = N * spacing + noteSeconds + 0.5;
  const {ctx, audio} = offlineEngine(seconds);
  await audio.prepare();
  const i = inst(id, {fx: false});
  await audio.prepareInstruments([i]);
  const events = Array.from({length: N}, (_, k) => ({voiceId: 'v' + k, onsetAudioSeconds: 0.05 + k * spacing, releaseAudioSeconds: 0.05 + k * spacing + noteSeconds,
    frequencyHz: hzOf(k), instrument: i, dynamic: 0.05}));
  if (mode === 'upfront') audio.scheduleInstrumentVoices(events, {groupId: 'x'});
  else {
    const W = 1, lead = 0.25;
    let next = 0;
    const window = t => { const batch = []; while (next < N && events[next].onsetAudioSeconds < t + W + lead) batch.push(events[next++]);
      if (batch.length) audio.scheduleInstrumentVoices(batch, {groupId: 'x'}); };
    window(0);
    for (let t = W; t < seconds; t += W) { const at = t; ctx.suspend(at).then(() => { window(at); trace.push([at, audio.getStatus().activeVoices]); ctx.resume(); }); }
  }
  const trace = [];
  const r = await timed(ctx);
  const out = {N, mode, id, seconds: +seconds.toFixed(2), ms: r.ms, realtimeFactor: seconds * 1000 / r.ms, peak: 0,
    activeVoicesTrace: trace.filter((_, k) => k % Math.max(1, Math.floor(trace.length / 12)) === 0)};
  const L = r.buf.getChannelData(0); let p = 0; for (let k = 0; k < L.length; k++) p = Math.max(p, Math.abs(L[k])); out.peak = p;
  if (compare) out.samples = Array.from(L.subarray(0, Math.min(L.length, SR * 20)));
  await audio.dispose();
  return out;
}
export async function exportEquivalence(N = 400, opts = {}) {
  const a = await exportScaling(N, {...opts, mode: 'upfront', compare: true}), b = await exportScaling(N, {...opts, mode: 'chunked', compare: true});
  let d = 0; for (let k = 0; k < a.samples.length; k++) d = Math.max(d, Math.abs(a.samples[k] - b.samples[k]));
  return {N, upfrontMs: a.ms, chunkedMs: b.ms, maxAbsDiff: d, peak: a.peak};
}

// Real-time ceiling: held voices on a running AudioContext until the audio clock falls behind wall time.
export async function realtimeCeiling(id, {steps = [8, 16, 32, 64, 96, 128, 192, 256, 384, 512, 768, 1024], fx = false, settleMs = 1200, measureMs = 3000} = {}) {
  const ctx = new AudioContext({latencyHint: 'interactive', sampleRate: SR});
  const audio = createXenAudioEngine({createContext: () => ctx, maxVoices: 4096, budget: 1e6});
  await audio.prepare();
  const i = inst(id, {fx});
  await audio.prepareInstruments([i]);
  const stats = () => { const s = ctx.playbackStats; return s ? {underrunEvents: s.underrunEvents, underrunDuration: s.underrunDuration, fallbackFrames: s.fallbackFramesEvents ?? s.fallbackFrames} : null; };
  const rows = [], held = [];
  for (const n of steps) {
    while (held.length < n) held.push(audio.startInstrumentVoice(hzOf(held.length), i, {dynamic: 0.01, groupId: 'rt', seed: 'v' + held.length}));
    await sleep(settleMs);
    const s0 = stats(), w0 = performance.now(), a0 = ctx.currentTime;
    await sleep(measureMs);
    const w1 = performance.now(), a1 = ctx.currentTime, s1 = stats();
    const ratio = (a1 - a0) / ((w1 - w0) / 1000);
    rows.push({voices: n, budgetUsedOVE: audio.getStatus().budgetUsed, clockRatio: +ratio.toFixed(4), playbackStats: s1,
      underrunsInWindow: s0 && s1 ? s1.underrunEvents - s0.underrunEvents : null});
    if (ratio < 0.97 || (rows.at(-1).underrunsInWindow ?? 0) > 2) break;
  }
  const env = {baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency, hasPlaybackStats: !!ctx.playbackStats, hasRenderCapacity: !!ctx.renderCapacity};
  audio.stopAll(); await sleep(200); await audio.dispose();
  return {id, fx, env, rows};
}

// Real-time ceiling for effect racks alone (no voices): N racks fed by oscillators on a live context.
export async function realtimeFx(stage = 'reverb', param = 4.5, {steps = [4, 8, 16, 32, 64, 96, 128, 192, 256], settleMs = 1500, measureMs = 3000} = {}) {
  const ctx = new AudioContext({latencyHint: 'interactive', sampleRate: SR});
  await ctx.resume();
  const v = {...preset('xss.init').values, ...NOFX, 'fx.trim': 1};
  if (stage === 'reverb') Object.assign(v, {'fx.reverb.mix': 0.3, 'fx.reverb.size': param, 'fx.reverb.preDelay': 0.02});
  if (stage === 'drive') Object.assign(v, {'fx.drive': 0.5});
  const out = ctx.createGain(); out.gain.value = 0.001; out.connect(ctx.destination);
  const rows = []; let n = 0;
  for (const target of steps) {
    while (n < target) { const o = ctx.createOscillator(); o.frequency.value = hzOf(n); const r = FX.buildRack(ctx, v, out, {bpm: 120}); o.connect(r.input); o.start(); n++; }
    await sleep(settleMs);
    const w0 = performance.now(), a0 = ctx.currentTime; await sleep(measureMs);
    const ratio = (ctx.currentTime - a0) / ((performance.now() - w0) / 1000);
    rows.push({racks: n, modelOVE: n * FX.fxCost(v), clockRatio: +ratio.toFixed(4)});
    if (ratio < 0.97) break;
  }
  await ctx.close();
  return {stage, param, rows};
}

// Real-time controls: native oscillator voices (the OVE unit), no-op worklet nodes, and K kernel voices
// in ONE worklet node (centralised prototype). Same stability criterion as realtimeCeiling.
export async function realtimeControl(kind, {id = 'xss.lead-saw', steps = [32, 64, 128, 256, 512, 1024, 2048], settleMs = 1500, measureMs = 3000} = {}) {
  const ctx = new AudioContext({latencyHint: 'interactive', sampleRate: SR});
  await ctx.resume();
  const out = ctx.createGain(); out.gain.value = 0.0005; out.connect(ctx.destination);
  if (kind === 'noop') await loadTrivial(ctx);
  let polySrc = null, values = null, tables = null;
  if (kind === 'poly') {
    values = editInstance(instantiate(preset(id), {instanceId: 'c'}), NOFX).values; tables = D.hybridTables(values);
    polySrc = `const HK = (${createHybridKernel.toString()})();
registerProcessor('xs-poly', class extends AudioWorkletProcessor {
  constructor(o) { super(); const {cfgs, tables} = o.processorOptions; const map = new Map(tables.map(t => [t.id, t]));
    this.v = cfgs.map(c => new HK.Voice(c, map, sampleRate)); this.st = cfgs.map(c => c.stereo); this.L = new Float32Array(128); this.R = new Float32Array(128);
    this.P = cfgs.map(c => ({freq: new Float32Array([c.onsetHz]), detune: new Float32Array([0]), cutoff: new Float32Array([0]), index: new Float32Array([1]), gate: new Float32Array([1])})); }
  process(i, o) { const L = o[0][0], R = o[0][1], n = L.length;
    for (let k = 0; k < this.v.length; k++) { const q = this.L, r = this.R; this.v[k].process(q, r, n, currentFrame, this.P[k]);
      if (this.st[k]) for (let j = 0; j < n; j++) { L[j] += q[j]; R[j] += r[j]; } else for (let j = 0; j < n; j++) { L[j] += q[j]; R[j] += q[j]; } }
    return true; } });`;
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([polySrc], {type: 'text/javascript'})));
  }
  const rows = []; let n = 0, polyNodes = [];
  const stats = () => ctx.playbackStats?.underrunEvents ?? null;
  for (const target of steps) {
    if (kind === 'poly') {
      // Add voices in chunks of up to 64 per node so construction stays bounded; nodes = ceil(K/64).
      while (n < target) { const k = Math.min(64, target - n);
        const cfgs = Array.from({length: k}, (_, j) => D.voiceConfig(values, {startFrame: 0, hz: hzOf(n + j), seed: 'v' + (n + j), dynamic: 0.05}));
        const node = new AudioWorkletNode(ctx, 'xs-poly', {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: {cfgs, tables}});
        node.connect(out); polyNodes.push(node); n += k; }
    } else while (n < target) {
      if (kind === 'osc') { const o = ctx.createOscillator(), g = ctx.createGain(), gate = ctx.createGain(); o.frequency.value = hzOf(n); o.connect(g); g.connect(gate); gate.connect(out); o.start(); }
      else { const node = new AudioWorkletNode(ctx, 'noop', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]}); const life = ctx.createConstantSource(); life.offset.value = 0; life.connect(node); node.connect(out); life.start(); }
      n++;
    }
    await sleep(settleMs);
    const u0 = stats(), w0 = performance.now(), a0 = ctx.currentTime; await sleep(measureMs);
    const ratio = (ctx.currentTime - a0) / ((performance.now() - w0) / 1000), u1 = stats();
    rows.push({units: n, clockRatio: +ratio.toFixed(4), underrunsInWindow: u0 === null ? null : u1 - u0});
    if (ratio < 0.97 || (rows.at(-1).underrunsInWindow ?? 0) > 2) break;
  }
  await ctx.close();
  return {kind, id: kind === 'poly' ? id : null, rows};
}

// Tidal Prism equivalent through XenStudio's soundPlayback + XenCore's transport on a live context.
export async function tidalPlayback(opts = {}, {budget = 512, maxVoices = 512, maxSeconds = 90} = {}) {
  const {doc, project, stats} = await buildTidalPrism(XS, opts);
  const ctx = new AudioContext({latencyHint: 'interactive', sampleRate: SR});
  const errors = [];
  const audio = createXenAudioEngine({createContext: () => ctx, budget, maxVoices, onError: e => errors.push(String(e?.message ?? e))});
  let last = null, peakOVE = 0, peakVoices = 0, peakAt = 0, longest = 0;
  const transport = createXenTransport({audio, prepareRun: soundPlayback(audio, () => doc, () => {}), groupId: 'transport', onChange: s => { last = s; }});
  const w0 = performance.now(); let a0 = null;
  const playing = transport.play(project);
  const iv = setInterval(() => { const st = audio.getStatus(); if (st.budgetUsed > peakOVE) { peakOVE = st.budgetUsed; peakAt = transport.currentPosition(); } peakVoices = Math.max(peakVoices, st.activeVoices); }, 20);
  // Main-thread responsiveness: longest gap between 10 ms timers.
  let tick = performance.now(); const lt = setInterval(() => { const t = performance.now(); longest = Math.max(longest, t - tick); tick = t; }, 10);
  const firstStart = performance.now(); await playing; const prepMs = performance.now() - firstStart;
  a0 = ctx.currentTime; const w1 = performance.now();
  while (performance.now() - w0 < maxSeconds * 1000 && last && ['playing', 'starting'].includes(last.state)) await sleep(100);
  const ratio = (ctx.currentTime - a0) / ((performance.now() - w1) / 1000);
  clearInterval(iv); clearInterval(lt);
  const result = {stats, budget, state: last?.state, reason: last?.reason, error: last?.error ? String(last.error.message ?? last.error) : null,
    position: +(last?.position ?? 0).toFixed(2), duration: +(last?.duration ?? 0).toFixed(2), statistics: last?.statistics,
    peakBudgetUsedOVE: +peakOVE.toFixed(2), peakAtSeconds: +peakAt.toFixed(2), peakActiveVoices: peakVoices, prepareMs: Math.round(prepMs),
    clockRatio: +ratio.toFixed(4), longestMainThreadGapMs: Math.round(longest), engineErrors: errors.slice(0, 3), playbackStats: ctx.playbackStats ?? null};
  transport.dispose(); await sleep(300); await audio.dispose();
  return result;
}

// WAV export through XenStudio's real renderSong (upfront scheduling of every event).
export async function tidalExport(opts = {}) {
  const {doc, project, stats} = await buildTidalPrism(XS, opts);
  const t = performance.now();
  const wav = await renderSong(project, doc, 1);
  const ms = performance.now() - t;
  return {stats, ms, realtimeFactor: stats.seconds * 1000 / ms, bytes: wav.length};
}

// Same export with windowed scheduling from OfflineAudioContext.suspend() (prototype, bench-only).
export async function tidalExportChunked(opts = {}) {
  const {doc, project, stats} = await buildTidalPrism(XS, opts);
  const end = stats.seconds, rate = SR;
  const ctx = new OfflineAudioContext(2, Math.ceil((end + 32) * rate), rate);
  const audio = createXenAudioEngine({createContext: () => offlineAdapter(ctx), maxVoices: 4096, budget: 1e6});
  const t = performance.now();
  await audio.prepare();
  const events = toAudioEvents(project);
  const run = await soundPlayback(audio, () => doc, undefined)(events, {project, fromSeconds: 0, musicalEnd: end, isCurrent: () => true});
  const all = run.events, options = {groupId: 'export', revision: audio.groupRevision('export')};
  let next = 0; const W = 1, lead = 0.25;
  const window = at => { const b = []; while (next < all.length && all[next].onsetAudioSeconds < at + W + lead) b.push(all[next++]); if (b.length) run.schedule(b, options); };
  window(0);
  for (let s = W; s < end + 1; s += W) { const at = s; ctx.suspend(at).then(() => { window(at); ctx.resume(); }); }
  await ctx.startRendering();
  const ms = performance.now() - t;
  run.dispose({fade: false}); await audio.dispose();
  return {stats, ms, realtimeFactor: end * 1000 / ms};
}

// Where the main thread spends time when N voices are scheduled (offline and live contexts).
export async function schedulingCost(id = 'xss.pad-warm', N = 64, {live = false, timing = false} = {}) {
  const ctx = live ? new AudioContext({sampleRate: SR}) : new OfflineAudioContext(2, 4 * SR, SR);
  const audio = createXenAudioEngine({createContext: () => live ? ctx : offlineAdapter(ctx), maxVoices: 4096, budget: 1e6, outputLimiter: false});
  const t0 = performance.now(); await audio.prepare();
  const i = inst(id, {fx: true}); await audio.prepareInstruments([i]);
  const t1 = performance.now();
  const beats = {t: Array.from({length: 321}, (_, k) => k * 0.1), b: Array.from({length: 321}, (_, k) => k * 0.2)};
  const base = live ? ctx.currentTime + 0.3 : 0;
  const evs = Array.from({length: N}, (_, k) => ({voiceId: 'v' + k, onsetAudioSeconds: base, releaseAudioSeconds: base + 2, frequencyHz: hzOf(k), instrument: i, dynamic: 0.02,
    ...(timing ? {timing: {age: 0, projectSeconds: 0, beats}} : {})}));
  audio.scheduleInstrumentVoices(evs, {groupId: 's'});
  const t2 = performance.now();
  let renderMs = null;
  if (!live) { const r = await timed(ctx); renderMs = r.ms; }
  const t3 = performance.now();
  audio.stopAll(); await audio.dispose();
  return {id, N, live, timing, prepareMs: t1 - t0, scheduleMs: t2 - t1, scheduleMsPerVoice: (t2 - t1) / N, renderMs, disposeMs: performance.now() - t3};
}

window.B = {realtimeControl, realtimeFx, schedulingCost, refOsc, workletOverhead, presetCost, centralized, fxStage, exportScaling, exportEquivalence, realtimeCeiling, tidalPlayback, tidalExport, tidalExportChunked,
  presets: () => X.HYBRID_PRESETS.map(p => p.presetId), ua: () => navigator.userAgent, cores: () => navigator.hardwareConcurrency};
window.READY = true;
