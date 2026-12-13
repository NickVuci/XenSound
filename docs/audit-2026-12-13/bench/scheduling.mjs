// Main-thread cost of XenCore + XenStudio playback preparation and transport pumping, isolated from
// Web Audio with a mock engine. Measures project realization, toAudioEvents, resolveSound (beat clocks,
// expression) and the transport's pump loop, for 100 … 100 000 events and the xen-variable controls.
// Usage: XEN_REPOS=... node docs/audit-2026-12-13/bench/scheduling.mjs   ->  docs/audit-2026-12-13/results/scheduling.json
import {writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import os from 'node:os';
import {buildTidalPrism} from './fixtures/tidal-prism.mjs';

const REPOS = process.env.XEN_REPOS;
const base = pathToFileURL(join(REPOS, 'XenStudio') + '/').href;
const music = await import(base + 'packages/xen-music/index.mjs');
const {resolveSound, beatClock} = await import(base + 'apps/workstation/sound-playback.mjs');
const {createXenTransport} = await import(base + 'packages/xen-transport/index.mjs');
const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const time = (fn, n = 3) => { const r = []; let v; for (let i = 0; i < n; i++) { const t = performance.now(); v = fn(); r.push(performance.now() - t); } return {ms: med(r), v}; };

// Mock engine: advances an audio clock by hand; schedule() just counts.
function mockAudio() {
  let now = 0, scheduled = 0, calls = 0, maxBatch = 0, pumpMs = [];
  const audio = {
    prepare: async () => {}, getStatus: () => ({state: 'running', clockRevision: 1}), groupRevision: () => 0,
    currentTime: () => now, audibleTime: () => now, cancelGroup() {}, scheduleFrequencyVoices: b => b.map(() => ({})),
  };
  return {audio, advance: dt => { now += dt; }, stats: () => ({scheduled, calls, maxBatch}),
    run: {schedule(batch) { calls++; scheduled += batch.length; maxBatch = Math.max(maxBatch, batch.length); return batch.map(() => ({})); }}};
}

async function transportCost(project, events) {
  const m = mockAudio();
  let pending = null, pumps = 0, pumpTotal = 0, pumpMax = 0;
  const transport = createXenTransport({audio: m.audio, groupId: 't', setTimer: fn => { pending = fn; return 1; }, clearTimer: () => { pending = null; },
    prepareRun: async evs => ({events: evs, tailSeconds: 0, latencySeconds: 0, schedule: m.run.schedule, dispose() {}})});
  await transport.play(project);
  while (pending) {
    const fn = pending; pending = null; m.advance(0.025);
    const t = performance.now(); fn(); const dt = performance.now() - t;
    pumps++; pumpTotal += dt; pumpMax = Math.max(pumpMax, dt);
  }
  return {pumps, pumpMeanMs: pumpTotal / pumps, pumpMaxMs: pumpMax, ...m.stats()};
}

const rows = [];
// XenCore caps a project at MAX_EVENTS (16 384). Above it, tile the 10 000-event fixture in time and
// measure only the layers downstream of XenCore (resolveSound, transport) on the synthetic event list.
async function synthetic(N) {
  const {doc, project} = await buildTidalPrism(base, {events: 10000, beats: 208});
  const one = music.toAudioEvents(project), span = Math.max(...one.map(e => e.releaseAudioSeconds)) + 1;
  const audio = [], evs = [];
  for (let c = 0; audio.length < N; c++) for (const e of one) {
    if (audio.length >= N) break;
    const id = e.voiceId + '_' + c, sh = c * span, m = project.events.find ? null : null;
    audio.push({...e, voiceId: id, onsetAudioSeconds: e.onsetAudioSeconds + sh, releaseAudioSeconds: e.releaseAudioSeconds + sh});
    evs.push({id, start: e.onsetAudioSeconds + sh, duration: e.releaseAudioSeconds - e.onsetAudioSeconds});
  }
  return {doc, audio, project: {events: evs}, seconds: span * Math.ceil(N / 10000)};
}
for (const N of [100, 500, 1000, 5000, 10000, 50000, 100000]) {
  if (N > music.MAX_EVENTS) {
    const s = await synthetic(N);
    const rs = time(() => resolveSound(s.audio, s.doc.sound, {project: s.project, fromSeconds: 0, tempoMap: s.doc.project.tempoMap}), 1);
    const m = mockAudio(); let pending = null, pumps = 0, tot = 0, mx = 0;
    const transport = createXenTransport({audio: m.audio, groupId: 't', setTimer: fn => { pending = fn; return 1; }, clearTimer: () => { pending = null; }, prepareRun: null});
    // Drive the pump directly on the synthetic list through a prepared run.
    const tr2 = createXenTransport({audio: m.audio, groupId: 't2', setTimer: fn => { pending = fn; return 1; }, clearTimer: () => { pending = null; },
      prepareRun: async () => ({events: s.audio, tailSeconds: 0, latencySeconds: 0, schedule: m.run.schedule, dispose() {}})});
    const fake = {events: [{id: 'x', start: 0, duration: s.seconds, amplitude: 0.1, pitchCurve: [{offsetSeconds: 0, pitch: 6000}]}]};
    await tr2.play(music.createProject([music.createEvent(fake.events[0])]));
    while (pending) { const fn = pending; pending = null; m.advance(0.025); const t = performance.now(); fn(); const d = performance.now() - t; pumps++; tot += d; mx = Math.max(mx, d); }
    rows.push({events: N, supportedByXenCore: false, note: 'synthetic: XenCore MAX_EVENTS = ' + music.MAX_EVENTS, seconds: +s.seconds.toFixed(1),
      resolveSoundMs: +rs.ms.toFixed(1), resolveSoundUsPerEvent: +(rs.ms * 1000 / N).toFixed(1), pumps, pumpMeanMs: tot / pumps, pumpMaxMs: mx, ...m.stats()});
    console.log(rows.at(-1));
    continue;
  }
  const beats = Math.max(128, Math.ceil(N / 49 / 16) * 16);   // ~50 % grid density across 12 tracks
  const tb = performance.now();
  const {doc, project, stats} = await buildTidalPrism(base, {events: N, beats, presets: 114});
  const buildMs = performance.now() - tb;
  const ae = time(() => music.toAudioEvents(project));
  const rs = time(() => resolveSound(ae.v, doc.sound, {project, fromSeconds: 0, tempoMap: doc.project.tempoMap}), N > 10000 ? 1 : 3);
  const timingBytes = rs.v.events.reduce((n, e) => n + (e.timing ? JSON.stringify(e.timing).length : 0), 0);
  const seek = time(() => music.toAudioEvents(project, {fromSeconds: stats.seconds / 2}));
  const tr = await transportCost(project);
  rows.push({events: N, beats, seconds: +stats.seconds.toFixed(1), buildAndRealizeMs: +buildMs.toFixed(1), toAudioEventsMs: +ae.ms.toFixed(1),
    resolveSoundMs: +rs.ms.toFixed(1), resolveSoundUsPerEvent: +(rs.ms * 1000 / N).toFixed(1), timingPayloadBytesPerEvent: Math.round(timingBytes / N),
    seekHalfwayMs: +seek.ms.toFixed(1), ...tr});
  console.log(rows.at(-1));
}

// Controlled xen variables at 10 000 events: only the named factor changes.
const variants = [
  ['baseline: mixed tunings, xen grids, ramps, curves', {}],
  ['12edo only', {tuning: '12edo'}], ['4-per-beat grid only', {grids: 'four'}],
  ['constant tempo', {tempo: 'constant'}], ['no pitch curves', {curves: false}],
  ['conventional: 12edo, 4/beat, constant, static', {tuning: '12edo', grids: 'four', tempo: 'constant', curves: false}]];
const xen = [];
for (const [label, o] of variants) {
  const tb = performance.now();
  const {doc, project} = await buildTidalPrism(base, {events: 10000, beats: 896, ...o});
  const buildMs = performance.now() - tb;
  const ae = time(() => music.toAudioEvents(project));
  const rs = time(() => resolveSound(ae.v, doc.sound, {project, fromSeconds: 0, tempoMap: doc.project.tempoMap}));
  const pts = ae.v.reduce((n, e) => n + (e.pitchCurve?.length ?? 1), 0);
  xen.push({label, buildAndRealizeMs: +buildMs.toFixed(1), toAudioEventsMs: +ae.ms.toFixed(1), resolveSoundMs: +rs.ms.toFixed(1), curvePoints: pts});
  console.log(xen.at(-1));
}
// beatClock alone: per voice, up to 1024 secondsToBeat evaluations.
const {doc} = await buildTidalPrism(base, {events: 100});
const bc = time(() => { for (let i = 0; i < 1000; i++) beatClock(doc.project.tempoMap, i * 0.05, i * 0.05 + 2 + 30); });
const env = {node: process.version, cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, date: new Date().toISOString()};
writeFileSync(new URL('../results/scheduling.json', import.meta.url), JSON.stringify({env, rows, xen, beatClockUsPerVoice: +(bc.ms).toFixed(1)}, null, 1));
console.log('beatClock µs/voice', bc.ms.toFixed(1));
