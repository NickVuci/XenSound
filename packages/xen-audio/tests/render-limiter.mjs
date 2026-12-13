// Output limiter in real browsers (OfflineAudioContext, real AudioWorklet): transparent below the
// threshold, a hard ceiling with no overshoot, far less distortion than the protector alone,
// recovery to exact transparency, and its latency reported.
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium).
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
let failed = 0;

async function run(engine) {
  const browser = await playwright[engine].launch({headless: true});
  try {
    const page = await browser.newPage();
    const base = await servePackage(page);
    return await page.evaluate(async base => {
      const {createXenAudioEngine} = await import(base + 'index.mjs');
      const {offlineAdapter} = await import(base + 'offline-context.mjs');
      const S = await import(base + 'sound/index.mjs');
      const X = await import(base + 'xensound/index.mjs');
      const SR = 48000, results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      // Renders a mono mix of `schedule(engine)`, aligned by the reported output-stage latency.
      async function render(seconds, schedule, options = {}) {
        const pad = 1024, ctx = new OfflineAudioContext(2, Math.ceil(SR * seconds) + pad, SR), errors = [];
        const audio = createXenAudioEngine({createContext: () => offlineAdapter(ctx), onError: e => errors.push(String(e)), maxVoices: 256, budget: 1e6, ...options});
        await audio.prepare();
        await schedule(audio);
        const status = audio.getStatus(), shift = Math.round(status.outputStageLatencyMs * SR / 1000);
        const b = await ctx.startRendering();
        if (errors.length) throw Error(errors.join('; '));
        const L = b.getChannelData(0), R = b.getChannelData(1), n = Math.ceil(SR * seconds);
        return {pcm: Float32Array.from({length: n}, (_, i) => (L[i + shift] + R[i + shift]) / 2), status, outputLatencyMs: audio.outputLatency()};
      }
      const peak = (x, a = 0, b = x.length / SR) => { let p = 0; for (let i = Math.floor(a * SR); i < Math.min(x.length, Math.floor(b * SR)); i++) p = Math.max(p, Math.abs(x[i])); return p; };
      const maxDiff = (a, b, from = 0, to = a.length / SR) => { let d = 0; for (let i = Math.floor(from * SR); i < Math.floor(to * SR); i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };
      // Distortion with slow gain changes removed: least-squares gain per 10 ms block, residual energy.
      const residualDb = (x, ref, from, to) => {
        let e = 0, s = 0;
        for (let i0 = Math.floor(from * SR); i0 + 480 <= Math.floor(to * SR); i0 += 480) {
          let xr = 0, rr = 0;
          for (let i = i0; i < i0 + 480; i++) { xr += x[i] * ref[i]; rr += ref[i] * ref[i]; }
          const k = rr ? xr / rr : 0;
          for (let i = i0; i < i0 + 480; i++) { e += (x[i] - k * ref[i]) ** 2; s += (k * ref[i]) ** 2; }
        }
        return 10 * Math.log10(Math.max(e, 1e-30) / s);
      };
      const tones = (hzs, gain, onset, release, prefix = 'v') => hzs.map((hz, i) => ({voiceId: prefix + i, frequencyHz: hz, onsetAudioSeconds: onset, releaseAudioSeconds: release, gain}));

      // 1. Installed, with its latency reported to the position clock.
      {
        const r = await render(0.2, () => {});
        check('limiter installed (outputStage)', r.status.outputStage === 'limiter', r.status.outputStage);
        check('latency reported: 145 frames at 48 kHz', Math.abs(r.status.outputStageLatencyMs - 145 / 48) < 1e-9, r.status.outputStageLatencyMs);
      }
      // 2. Transparent below the threshold: equal to the protector-only chain after the delay.
      // Effect-free patches: WebKit's ConvolverNode runs later reverb stages on background threads, so a
      // reverb tail can differ slightly between two renders whatever the output stage does.
      const presets = [S.getPreset('xs.strings'), S.getPreset('xs.reed'), ...['xss.bass-reese', 'xss.paper-tines'].map(id => X.HYBRID_PRESETS.find(p => p.presetId === id))];
      for (const preset of presets) {
        const inst = S.instantiate(preset, {instanceId: 'i'});
        const play = async a => { await a.prepareInstruments([inst]); a.scheduleInstrumentVoices([{voiceId: 'n', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, dynamic: 0.14, instrument: inst}], {groupId: 'g'}); };
        const on = await render(1.6, play), off = await render(1.6, play, {outputLimiter: false});
        check('transparent below threshold: ' + preset.presetId + ' (max difference <= 1e-6)', maxDiff(on.pcm, off.pcm) <= 1e-6, maxDiff(on.pcm, off.pcm));
      }
      // 3. Ceiling and no overshoot: eight loud sines starting together (a step from silence).
      const loud = [130.81, 163.51, 196.22, 228.92, 294.32, 359.73, 425.13, 490.54];
      {
        const r = await render(1.2, a => a.scheduleFrequencyVoices(tones(loud, 0.6, 0.1, 1.0), {groupId: 'g'}));
        check('ceiling: peak never above the threshold (0.6), so the protector never bends', peak(r.pcm) <= 0.6 + 1e-6, peak(r.pcm));
        check('ceiling: the limiter is working (peak close to 0.6)', peak(r.pcm) > 0.55, peak(r.pcm));
      }
      // 4. Distortion of a dense loud chord: limiter versus protector alone (reference: linear render).
      {
        const chord = a => a.scheduleFrequencyVoices(tones([130.81, 163.51, 196.22, 228.92, 294.32, 359.73], 0.35, 0.1, 1.5), {groupId: 'g'});
        const lim = await render(1.6, chord), prot = await render(1.6, chord, {outputLimiter: false});
        const lin = await render(1.6, async a => { a.setHeadroomGain(0.125); await chord(a); }, {outputLimiter: false});
        const ref = lin.pcm.map(v => v * 8);
        const dl = residualDb(lim.pcm, ref, 0.25, 1.45), dp = residualDb(prot.pcm, ref, 0.25, 1.45);
        check('distortion (sustain): limiter residual <= -30 dB on a chord peaking near 2.0', dl <= -30, dl);
        check('distortion: limiter at least 10 dB cleaner than the protector alone', dl <= dp - 10, {limiter: dl, protector: dp});
      }
      // 5. Recovery: after a loud burst ends, a quiet tone returns to exact transparency.
      {
        // Worst case: gain 0.125 at the burst; release 0.25 s reaches the 0.9999 snap after ln(0.875/1e-4) · 0.25 ≈ 2.3 s.
        const both = a => a.scheduleFrequencyVoices([...tones(loud, 0.6, 0.1, 0.5, 'l'), ...tones([440], 0.1, 0.1, 3.4, 'q')], {groupId: 'g'});
        const quiet = a => a.scheduleFrequencyVoices(tones([440], 0.1, 0.1, 3.4, 'q'), {groupId: 'g'});
        const r = await render(3.6, both), ref = await render(3.6, quiet, {outputLimiter: false});
        check('recovery: within 0.25 dB 1 s after the burst (from 18 dB of reduction)', maxDiff(r.pcm, ref.pcm, 1.6, 1.7) <= 0.1 * 0.0292, maxDiff(r.pcm, ref.pcm, 1.6, 1.7));
        check('recovery: exactly transparent again 2.5 s after the burst (<= 1e-6)', maxDiff(r.pcm, ref.pcm, 3.1, 3.3) <= 1e-6, maxDiff(r.pcm, ref.pcm, 3.1, 3.3));
      }
      // 6. Output latency includes the limiter; disabling it removes both.
      {
        const on = await render(0.2, () => {}), off = await render(0.2, () => {}, {outputLimiter: false});
        check('outputLatency() includes the limiter delay', Math.abs((on.outputLatencyMs - off.outputLatencyMs) - 145 / 48) < 1e-6, {on: on.outputLatencyMs, off: off.outputLatencyMs});
        check('outputLimiter: false is protector-only', off.status.outputStage === 'protector' && off.status.outputStageLatencyMs === 0, off.status);
      }
      // 7. renderOffline (public offline entry): aligned to the audio clock, same as live output.
      {
        const {renderOffline} = await import(base + 'offline.mjs');
        const play = a => a.scheduleFrequencyVoices(tones([440], 0.2, 0.1, 0.5), {groupId: 'g'});
        const r = await renderOffline({seconds: 0.8, schedule: play});
        const ref = await renderOffline({seconds: 0.8, schedule: play, engineOptions: {outputLimiter: false}});
        const first = ch => ch.findIndex(v => v !== 0);
        check('renderOffline: limiter active, onset exactly at 0.1 s', r.status.outputStage === 'limiter' && first(r.channels[0]) === first(ref.channels[0]) && Math.abs(first(r.channels[0]) - 0.1 * SR) <= 1,
          {stage: r.status.outputStage, onset: first(r.channels[0]), reference: first(ref.channels[0])});
        check('renderOffline: equal to the protector-only render (<= 1e-6), full length', maxDiff(r.channels[0], ref.channels[0]) <= 1e-6 && r.channels[0].length === 0.8 * SR,
          {diff: maxDiff(r.channels[0], ref.channels[0]), length: r.channels[0].length});
      }
      // 8. createOfflineRender with a clock: Stop at 0.5 s silences within the 60 ms fade.
      {
        const {createOfflineRender} = await import(base + 'offline.mjs');
        let now = null;
        const f = await createOfflineRender({seconds: 1, channels: 1, clock: () => now ?? 0});
        f.engine.scheduleFrequencyVoices(tones([330], 0.2, 0.1, 0.9), {groupId: 'g'});
        now = 0.5; f.engine.cancelGroup('g'); now = null;
        const pcm = (await f.render()).channels[0];
        check('createOfflineRender: clock-shifted Stop silent 70 ms later, sounding before', peak(pcm, 0.57) === 0 && peak(pcm, 0.45, 0.5) > 0.1,
          {after: peak(pcm, 0.57), before: peak(pcm, 0.45, 0.5)});
      }
      return results;
    }, base);
  } finally { await browser.close(); }
}

for (const engine of engines) {
  const results = await run(engine);
  for (const r of results) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + engine + ' ' + r.name + ': ' + JSON.stringify(r.value));
  }
}
if (failed) { console.error(failed + ' limiter check(s) failed.'); process.exit(1); }
console.log('Output limiter verification passed in: ' + engines.join(', '));
