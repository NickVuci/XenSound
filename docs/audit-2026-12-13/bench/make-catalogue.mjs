// Build the instrument performance catalogue (Markdown + CSV) from raw benchmark results.
// Inputs (results/): kernel-presets.json, browser-ref.json, browser-presets.json, browser-fx.json,
// browser-ceiling.json (optional, calibrates the usable real-time fraction of the audio thread).
// Usage: node docs/audit-2026-12-13/bench/make-catalogue.mjs
import {readFileSync, writeFileSync, existsSync} from 'node:fs';

const R = new URL('../results/', import.meta.url), OUT = new URL('../', import.meta.url);
const load = f => JSON.parse(readFileSync(new URL(f, R)));
const kernel = load('kernel-presets.json'), ref = load('browser-ref.json'), chrome = load('browser-presets.json'), fx = load('browser-fx.json');
const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const US_PER_OVE = med(ref.osc.map(r => r.usPerVoiceSecond));
const byId = Object.fromEntries(chrome.rows.map(r => [r.id, r]));

// Usable fraction of one audio render thread before the clock falls behind, from the live ceiling runs.
let usable = 0.7, usableSource = 'assumed 70 % (no ceiling results)';
if (existsSync(new URL('browser-ceiling.json', R))) {
  const c = load('browser-ceiling.json');
  const fr = c.rows.map(run => {
    const ok = run.rows.filter(r => r.clockRatio >= 0.99 && (r.underrunsInWindow ?? 0) <= 2).at(-1);
    const us = byId[run.id]?.usPerVoiceSecond;
    return ok && us ? ok.voices * us / 1e6 : null;
  }).filter(x => x !== null);
  if (fr.length) { usable = med(fr); usableSource = `median of ${fr.length} live ceiling runs (last stable step)`; }
}

// Measured offline effect costs (OVE per rack): reverb interpolated over impulse length; others constant.
const rev = fx.rows.filter(r => r.stage === 'reverb' && r.input === 'tone' && r.racks === 1).map(r => [r.param + 0.02, r.usPerRackSecond / US_PER_OVE]).sort((a, b) => a[0] - b[0]);
const stageOVE = Object.fromEntries(['delay', 'chorus', 'drive'].map(s => [s, fx.rows.find(r => r.stage === s).usPerRackSecond / US_PER_OVE]));
function reverbOVE(sec) {
  if (sec <= rev[0][0]) return rev[0][1] * sec / rev[0][0];
  for (let i = 1; i < rev.length; i++) if (sec <= rev[i][0]) { const [a, x] = rev[i - 1], [b, y] = rev[i]; return x + (y - x) * (sec - a) / (b - a); }
  return rev.at(-1)[1] * sec / rev.at(-1)[0];
}

function opportunities(k, measured) {
  const o = [];
  if (k.pmOversample === 2) o.push('PM 2x oversampling: adaptive (1x below ~2 kHz f0 or low index)');
  if (k.driveOversample === 2) o.push('voice drive 2x oversampling: skip when drive envelope is ~0');
  if (k.fxStages.includes('reverb')) o.push(`shared/send reverb (${k.reverbIRSeconds.toFixed(1)} s IR) + IR cache; algorithmic option`);
  if (k.fxStages.includes('drive')) o.push('rack drive uses 4x WaveShaper: 2x or polynomial ADAA');
  if (k.fxStages.includes('chorus') || k.fxStages.includes('delay')) o.push('share modulation/delay across instances on one bus');
  if (k.partials >= 16) o.push('additive: partial culling by level/Nyquist, SIMD/WASM batch');
  if (k.noise) o.push('noise: shared block generator');
  if (k.tailSeconds > 4) o.push('long tail holds rack/voice budget: silence detection');
  if (measured && measured < k.modelOVE * 0.75) o.push('model overcharges ~' + Math.round((1 - measured / k.modelOVE) * 100) + ' %');
  if (measured && measured > k.modelOVE * 1.05) o.push('model undercharges ~' + Math.round((measured / k.modelOVE - 1) * 100) + ' %');
  return o.join('; ') || '—';
}

const rows = kernel.rows.map(k => {
  const c = byId[k.presetId];
  const measured = c ? c.usPerVoiceSecond / US_PER_OVE : null;
  const fxMeasured = (k.fxStages.includes('reverb') ? reverbOVE(k.reverbIRSeconds) : 0) +
    ['delay', 'chorus', 'drive'].filter(s => k.fxStages.includes(s)).reduce((n, s) => n + stageOVE[s], 0);
  const us = c ? c.usPerVoiceSecond : k.usPerVoiceSecond;
  return {
    name: k.name, presetId: k.presetId, family: k.family, synthesis: k.slots + (k.sub ? ' + sub' : '') + (k.noise ? ' + noise' : '') + (k.filter ? ' + SVF' : ''),
    modelOVE: +k.modelOVE.toFixed(2), measuredOVEChrome: measured && +measured.toFixed(2), kernelOVENode: +(k.usPerVoiceSecond / US_PER_OVE).toFixed(2),
    usPerVoiceSecondChrome: Math.round(us), fxModelOVE: +k.fxOVE.toFixed(2), fxMeasuredOVEOffline: +fxMeasured.toFixed(2), fxStages: k.fxStages,
    polyphonyUnder512Budget: Math.max(0, Math.floor((512 - k.fxOVE) / k.modelOVE)),
    polyphonyRealtimeEstimate: Math.floor(usable * 1e6 / us),
    oscillators: k.oscillators, partials: k.partials, routes: k.modulation, oversample: k.oversample + 'x', stereo: k.stereo,
    ampReleaseS: k.ampRelease, fxTailS: +k.fxTailSeconds.toFixed(2), totalTailS: +k.tailSeconds.toFixed(2),
    wavetableKB: +(k.tableBytes / 1024).toFixed(1), reverbIRKBEstimate: Math.round(k.irBytesEstimate / 1024),
    optimizations: opportunities(k, measured)};
});

const cols = Object.keys(rows[0]);
const csv = [cols.join(','), ...rows.map(r => cols.map(c => { const v = r[c] ?? ''; const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(','))].join('\n');
writeFileSync(new URL('E-instrument-catalogue.csv', OUT), csv + '\n');

const head = ['Preset', 'ID', 'Family', 'Synthesis', 'Model OVE/voice', 'Measured OVE/voice (Chrome)', 'Kernel OVE (Node)', 'FX model OVE', 'FX measured OVE (offline)',
  'Poly @512 budget', 'Poly real-time est.', 'Osc', 'Partials', 'Routes', 'OS', 'Release s', 'FX tail s', 'Wavetable KB', 'IR KB est.', 'Optimisation opportunities'];
const keys = ['name', 'presetId', 'family', 'synthesis', 'modelOVE', 'measuredOVEChrome', 'kernelOVENode', 'fxModelOVE', 'fxMeasuredOVEOffline', 'polyphonyUnder512Budget',
  'polyphonyRealtimeEstimate', 'oscillators', 'partials', 'routes', 'oversample', 'ampReleaseS', 'fxTailS', 'wavetableKB', 'reverbIRKBEstimate', 'optimizations'];
const sorted = [...rows].sort((a, b) => (b.measuredOVEChrome ?? 0) - (a.measuredOVEChrome ?? 0));
const ratio = rows.filter(r => r.measuredOVEChrome).map(r => r.measuredOVEChrome / r.modelOVE).sort((a, b) => a - b);
const md = `# E. Instrument performance catalogue

Machine-generated by \`bench/make-catalogue.mjs\` from \`results/\`. **${rows.length} presets** (every preset in \`HYBRID_PRESETS\` at XenSound \`38306bc\` = \`main\` \`e49fedf\`).

## How to read this table

- **1 OVE** is measured here, not assumed: one basic oscillator voice (OscillatorNode → gain → gate) costs **${US_PER_OVE.toFixed(0)} µs of CPU per voice-second** in ${chrome.env.browser.match(/Chrome\/[\d.]+/)?.[0] ?? 'Chrome'} on ${chrome.env.cpu} (${ref.osc.length} trials, median).
- **Model OVE/voice** is \`hybridCost(values)\`, the number the engine charges against the budget.
- **Measured OVE/voice (Chrome)** is the real engine path (one AudioWorkletNode + ConstantSource + gate per voice), 16 held voices × 3 s in an OfflineAudioContext, effects disabled, minus an empty-engine render, divided by 1 OVE. Median of 3 trials.
- **Kernel OVE (Node)** is the same kernel source run directly in Node/V8 (no Web Audio graph) — the difference from the Chrome column is the per-voice graph overhead (median ≈ 2.2 OVE).
- **FX model OVE** is \`fxCost(values)\` (charged once per live rack). **FX measured OVE (offline)** sums the measured offline cost of each active stage (reverb interpolated by impulse length). Offline, Chromium computes every convolution partition on the render thread; live playback moves long partitions to a background thread, so offline reverb figures overstate audio-thread cost relative to voices (live on this machine: 8 racks of 4.5 s stable, 16 unstable — results/browser-ceiling.json; see F-06).
- **Poly @512 budget** = ⌊(512 − FX model) / Model OVE⌋: the most simultaneous voices of this patch alone that the production budget admits.
- **Poly real-time est.** = ⌊${(usable * 100).toFixed(0)} % × 10⁶ / µs-per-voice-second⌋ — the usable fraction of one audio render thread is the ${usableSource}. It is an estimate for this machine only.
- Measured/model ratio over the bank: min ${ratio[0].toFixed(2)}, median ${ratio[ratio.length >> 1].toFixed(2)}, max ${ratio.at(-1).toFixed(2)}.

## Most expensive presets (per voice, measured)

${sorted.slice(0, 10).map((r, i) => `${i + 1}. **${r.name}** (\`${r.presetId}\`) — ${r.measuredOVEChrome} OVE measured vs ${r.modelOVE} modelled; ${r.synthesis}; ${r.oversample} oversampling. ${r.optimizations}`).join('\n')}

## Most expensive effects racks

${[...rows].sort((a, b) => b.fxModelOVE - a.fxModelOVE).slice(0, 10).map((r, i) => `${i + 1}. **${r.name}** (\`${r.presetId}\`) — ${r.fxStages}; model ${r.fxModelOVE} OVE, measured offline ${r.fxMeasuredOVEOffline} OVE; tail ${r.totalTailS} s`).join('\n')}

## Full table (sorted by measured cost)

| ${head.join(' | ')} |
|${head.map(() => '---').join('|')}|
${sorted.map(r => '| ' + keys.map(k => String(r[k] ?? '—').replace(/\|/g, '/')).join(' | ') + ' |').join('\n')}
`;
writeFileSync(new URL('E-instrument-catalogue.md', OUT), md);
console.log('catalogue:', rows.length, 'rows; 1 OVE =', US_PER_OVE.toFixed(0), 'µs; usable fraction', usable.toFixed(2), '(' + usableSource + ')');
