// Per-preset hybrid kernel cost, measured in Node (V8) on the same kernel source the AudioWorklet runs.
// Usage: XEN_REPOS=<dir containing XenSound/> node docs/audit-2026-12-13/bench/kernel-presets.mjs [voices=16] [seconds=2] [trials=5]
// Output: docs/audit-2026-12-13/results/kernel-presets.json (raw) — consumed by make-catalogue.mjs.
import {writeFileSync, mkdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {join, dirname} from 'node:path';
import os from 'node:os';

const REPOS = process.env.XEN_REPOS;
if (!REPOS) throw new Error('Set XEN_REPOS to the folder holding the XenSound checkout.');
const pkg = join(REPOS, 'XenSound', 'packages', 'xen-audio');
const imp = p => import(pathToFileURL(join(pkg, p)).href);
const X = await imp('synthesis.mjs');   // registers the hybrid engine
await X.registerReferenceTone('xs.reference-tone');
const {HYBRID_BANK} = await imp('xensound/hybrid/bank.mjs');
const D = await imp('xensound/hybrid/definition.mjs');
const {fxCost} = await imp('xensound/hybrid/fx.mjs');
const {HYBRID_KERNEL: K} = await imp('xensound/hybrid/render.mjs');

const [VOICES = 16, SECONDS = 2, TRIALS = 5] = process.argv.slice(2).map(Number);
const SR = 48000, Q = 128;
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function measure(values, voices, seconds, hz = 220) {
  const tables = new Map(D.hybridTables(values).map(t => [t.id, t]));
  const qL = new Float32Array(Q), qR = new Float32Array(Q);
  const P = {freq: new Float32Array([hz]), gate: new Float32Array([1]), detune: new Float32Array([0]), cutoff: new Float32Array([0]), index: new Float32Array([1])};
  const vs = Array.from({length: voices}, (_, k) => new K.Voice(D.voiceConfig(values, {startFrame: 0, hz: hz * 2 ** (k / 17), seed: 'v' + k}), tables, SR));
  const frames = Math.ceil(seconds * SR);
  let sink = 0;
  const t0 = process.hrtime.bigint();
  for (let f = 0; f < frames; f += Q) for (const v of vs) { v.process(qL, qR, Q, f, P); sink += qL[7]; }
  const ns = Number(process.hrtime.bigint() - t0);
  if (!Number.isFinite(sink)) throw new Error('non-finite output');
  return ns / 1000 / (voices * seconds);   // µs of CPU per voice-second
}

function describe(e) {
  const v = e.preset.values, cfg = D.compileHybrid(v);
  const slot = s => ['off', 'wavetable', 'additive', 'pm', 'sample'][s.mode] +
    (s.mode === 1 ? `(u${s.wt.unison})` : s.mode === 2 ? `(${s.add.n}p)` : s.mode === 3 ? `(${s.pm.ops.length}op,os${s.pm.oversample})` : '');
  const partials = cfg.slots.reduce((n, s) => n + (s.mode === 2 ? s.add.n : 0), 0);
  const oscillators = cfg.slots.reduce((n, s) => n + (s.mode === 1 ? s.wt.unison : s.mode === 2 ? s.add.n : s.mode === 3 ? s.pm.ops.length : s.mode === 4 ? 1 : 0), 0)
    + (cfg.sub.level > 0 ? 1 : 0) + (cfg.noise.level > 0 ? 1 : 0);
  const os = Math.max(1, ...cfg.slots.map(s => s.mode === 3 ? s.pm.oversample : 1), cfg.drive.amount > 0 ? cfg.drive.oversample : 1);
  const tableBytes = D.hybridTables(v).reduce((n, t) => n + (t.data?.byteLength ?? 0), 0);
  const irSeconds = v['fx.reverb.mix'] > 0 ? v['fx.reverb.size'] + v['fx.reverb.preDelay'] : 0;
  const fx = ['drive', 'chorus', 'delay', 'reverb'].filter(k => (k === 'drive' ? v['fx.drive'] : v['fx.' + k + '.mix']) > 0);
  return {
    presetId: e.preset.presetId, name: e.preset.name, family: e.family,
    slots: cfg.slots.map(slot).join(' + '), oscillators, partials, oversample: os,
    pmOversample: Math.max(1, ...cfg.slots.map(s => s.mode === 3 ? s.pm.oversample : 1)),
    driveOversample: cfg.drive.amount > 0 ? cfg.drive.oversample : 0,
    sub: cfg.sub.level > 0, noise: cfg.noise.level > 0, filter: cfg.filter.mode !== 0, stereo: cfg.stereo,
    routes: cfg.routes.src.length, lfoCount: 2, modulation: cfg.routes.src.length,
    modelOVE: D.hybridCost(v), fxOVE: fxCost(v), fxStages: fx.join('+') || 'none',
    ampRelease: v['amp.release'], tailSeconds: D.hybridTail(v), fxTailSeconds: Math.max(0, D.hybridTail(v) - v['amp.release']),
    reverbIRSeconds: irSeconds, tableBytes,
    // A Chromium ConvolverNode keeps the IR plus FFT partitions; ~3× the raw float data is a lower bound.
    irBytesEstimate: Math.round(irSeconds * SR * 2 * 4 * 3),
  };
}

const rows = [];
// Warm the JIT on one representative patch so the first preset is not penalised.
for (let i = 0; i < 3; i++) measure(HYBRID_BANK[0].preset.values, 8, 0.5);
for (const e of HYBRID_BANK) {
  const d = describe(e);
  measure(e.preset.values, 4, 0.25);   // per-patch warm-up
  const trials = Array.from({length: TRIALS}, () => measure(e.preset.values, VOICES, SECONDS));
  rows.push({...d, usPerVoiceSecond: median(trials), usPerVoiceSecondP90: [...trials].sort((a, b) => a - b)[Math.floor(trials.length * 0.9)],
    usTrials: trials.map(x => +x.toFixed(1))});
  process.stdout.write('.');
}
const env = {node: process.version, cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, platform: `${os.platform()} ${os.release()}`,
  memGB: +(os.totalmem() / 2 ** 30).toFixed(1), voices: VOICES, seconds: SECONDS, trials: TRIALS, sampleRate: SR, date: new Date().toISOString()};
const out = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'results', 'kernel-presets.json');
mkdirSync(dirname(out), {recursive: true});
writeFileSync(out, JSON.stringify({env, rows}, null, 1));
console.log('\n' + rows.length + ' presets ->', out);
