// B.05.2 native PCM verification of XenSound instruments (real browser OfflineAudioContext).
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). Prints measured metrics.
import assert from 'node:assert/strict';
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
      const {createXenAudioEngine} = await import(base + 'src/engine.mjs');
      const S = await import(base + 'src/instruments/index.mjs');
      const X = await import(base + 'src/synthesis.mjs');
      const {LEGACY_PRESETS} = await import(base + 'src/synthesis/legacy-presets.mjs');
      const H = await import(base + 'tests/pcm-helpers.mjs');
      await X.registerReferenceTone();
      // Schedules are deferred to render(), where each batch's instruments are prepared first (the hybrid
      // engine loads its worklet and tables in prepareInstruments; the retired native engine needed none).
      const offline = async (seconds, options) => {
        const f = await H.offline(createXenAudioEngine, seconds, options), schedule = f.engine.scheduleInstrumentVoices.bind(f.engine), render = f.render, queue = [];
        f.engine.scheduleInstrumentVoices = (events, g) => { queue.push([events, g]); return []; };
        f.render = async () => { for (const [events, g] of queue) { await f.engine.prepareInstruments(events.map(e => e.instrument)); schedule(events, g); } return render(); };
        return f;
      };
      const {SR} = H;
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const inst = (values, id = 'i') => S.instantiate({definition: {id: 'xs.subtractive', version: 1}, values}, {instanceId: id});
      const preset = id => S.instantiate(LEGACY_PRESETS.find(p => p.presetId === id), {instanceId: id});
      const group = {groupId: 'g'};
      const sine = (extra = {}) => inst({'osc1.wave': 'sine', 'amp.attack': 0.004, 'amp.sustain': 1, ...extra});

      // 1. The basic oscillator instrument is sample-identical to scheduleFrequencyVoices.
      {
        const rand = H.prng(20261205), waves = ['sine', 'triangle', 'sawtooth', 'square'];
        const events = Array.from({length: 64}, (_, i) => {
          const onset = 0.02 + rand() * 1.5, dur = 0.01 + rand() * 0.6, hz = 40 * 2 ** (rand() * 8);
          const curve = rand() < 0.5 ? null : [{offsetSeconds: 0, hz}, {offsetSeconds: dur * rand(), hz: hz * 2 ** (rand() * 2 - 1)}];
          return {voiceId: 'v' + i, onsetAudioSeconds: onset, releaseAudioSeconds: onset + dur, wave: waves[i % 4],
            gain: 0.02 + rand() * 0.1, ...(curve && curve[1].offsetSeconds > 0 ? {pitchCurve: curve} : {frequencyHz: hz})};
        });
        events.push({voiceId: 'static', frequencyHz: 317.25, onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, gain: 0.2},
          {voiceId: 'glide', onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, gain: 0.2,
            pitchCurve: [{offsetSeconds: 0, hz: 220}, {offsetSeconds: 1, hz: 880}]});
        const instances = Object.fromEntries(waves.map(w => [w, S.instantiate({definition: {id: 'xs.basic-oscillator', version: 1},
          values: {'osc.wave': w}}, {instanceId: 'basic-' + w})]));
        const asInstrument = ({wave = 'sine', gain, ...e}) => ({...e, instrument: instances[wave], dynamic: gain});
        const maxDiff = (x, y) => { let d = 0; for (let i = 0; i < x.length; i++) d = Math.max(d, Math.abs(x[i] - y[i])); return d; };
        // (a) Every voice alone: bit-identical through both APIs.
        let worstSingle = 0;
        for (const e of events) {
          const a = await offline(e.releaseAudioSeconds + 0.1), b = await offline(e.releaseAudioSeconds + 0.1);
          a.engine.scheduleFrequencyVoices([e], group);
          b.engine.scheduleInstrumentVoices([asInstrument(e)], group);
          worstSingle = Math.max(worstSingle, maxDiff(await a.render(), await b.render()));
        }
        check('basic oscillator instrument bit-identical per voice (66 voices rendered alone)', worstSingle === 0, worstSingle);
        // (b) The polyphonic mix: within scheduleFrequencyVoices' own run-to-run variation (Chromium sums many
        // inputs in varying order, so even the unchanged API is not bit-reproducible across contexts).
        const render = async useInstrument => {
          const f = await offline(2.4);
          if (useInstrument) f.engine.scheduleInstrumentVoices(events.map(asInstrument), group);
          else f.engine.scheduleFrequencyVoices(events, group);
          return f.render();
        };
        const [l1, l2, inst1] = [await render(false), await render(false), await render(true)];
        const self = maxDiff(l1, l2), across = maxDiff(l1, inst1);
        check('basic oscillator polyphonic mix within Hz-voice self-variation (<= max(self, 1e-6))', across <= Math.max(self, 1e-6) && H.peak(l1) > 0.1, {across, self});
      }

      // 2. Oscillator ratio and detune accuracy relative to the nominal pitch (<= 0.1 cents).
      for (const [f0, ratio, detune] of [[15, 1, 0], [55, 1.5, 0], [220, 1.5, 0], [317.25, 1, 13.7], [1000, 2.5, -31], [4000, 1.25, 0], [8000, 1, 0]]) {
        const f = await offline(3.2);
        f.engine.scheduleInstrumentVoices([{voiceId: 'o', frequencyHz: f0, onsetAudioSeconds: 0.1, releaseAudioSeconds: 3.1, dynamic: 0.2,
          instrument: sine({'osc1.ratio': ratio, 'osc1.detune': detune})}], group);
        const pcm = await f.render(), n = 131072, expected = f0 * ratio * 2 ** (detune / 1200);
        const err = H.cents(H.peakHz(H.spectrum(pcm, Math.floor(0.2 * SR), n), n), expected);
        check('oscillator frequency ' + f0 + ' Hz x ' + ratio + ' ' + detune + ' c', Math.abs(err) <= 0.1, err);
      }

      // 3. Custom and pulse PeriodicWave harmonic amplitudes (+/- 0.5 dB relative to the fundamental).
      {
        const amps = [1, 0.5, 0.25, 0, 0.125];
        const f = await offline(1.6);
        f.engine.scheduleInstrumentVoices([{voiceId: 'c', frequencyHz: 220, onsetAudioSeconds: 0.05, releaseAudioSeconds: 1.5, dynamic: 0.2,
          instrument: inst({'osc1.wave': 'custom', 'osc1.harmonics': amps})}], group);
        const pcm = await f.render(), n = 32768, p = H.spectrum(pcm, Math.floor(0.3 * SR), n), p1 = H.bandPower(p, n, 220);
        let worst = 0;
        for (const [k, a] of amps.entries()) if (a > 0 && k > 0) worst = Math.max(worst, Math.abs(10 * Math.log10(H.bandPower(p, n, 220 * (k + 1)) / p1) - H.db(a)));
        check('custom harmonic amplitudes', worst <= 0.5, worst);
        check('custom zero harmonic absent (<= -60 dB)', 10 * Math.log10(H.bandPower(p, n, 880) / p1) <= -60, 10 * Math.log10(H.bandPower(p, n, 880) / p1));
        const g = await offline(1.6), d = 0.25;
        g.engine.scheduleInstrumentVoices([{voiceId: 'p', frequencyHz: 220, onsetAudioSeconds: 0.05, releaseAudioSeconds: 1.5, dynamic: 0.2,
          instrument: inst({'osc1.wave': 'pulse', 'osc1.pulseWidth': d})}], group);
        const q = H.spectrum(await g.render(), Math.floor(0.3 * SR), n), q1 = H.bandPower(q, n, 220);
        let pw = 0;
        for (const k of [2, 3, 5, 6]) pw = Math.max(pw, Math.abs(10 * Math.log10(H.bandPower(q, n, 220 * k) / q1) - H.db(Math.abs(Math.sin(Math.PI * k * d)) / (k * Math.sin(Math.PI * d)))));
        check('pulse 25% harmonic amplitudes', pw <= 0.5, pw);
        check('pulse 25% 4th harmonic absent (<= -60 dB)', 10 * Math.log10(H.bandPower(q, n, 880) / q1) <= -60, 10 * Math.log10(H.bandPower(q, n, 880) / q1));
      }

      // 4. Alias floor of instrument oscillators (relative to total energy).
      for (const [wave, extra] of [['sawtooth', {}], ['square', {}], ['pulse', {'osc1.pulseWidth': 0.2}]])
        for (const hz of [1000, 3520]) {
          const f = await offline(1.6);
          f.engine.scheduleInstrumentVoices([{voiceId: 'a', frequencyHz: hz, onsetAudioSeconds: 0.05, releaseAudioSeconds: 1.5, dynamic: 0.2,
            instrument: inst({'osc1.wave': wave, ...extra})}], group);
          const n = 32768, r = H.aliasRatioDb(H.spectrum(await f.render(), Math.floor(0.3 * SR), n), n, hz);
          check('alias floor ' + wave + ' ' + hz + ' Hz (<= -80 dB)', r <= -80, r);
        }

      // 5. Amplitude envelope against the ADS x R oracle, sample by sample.
      for (const [label, env, onset, release, tol] of [
        ['linear ADSR', {'amp.attack': 0.05, 'amp.attackCurve': 0, 'amp.decay': 0.1, 'amp.decayCurve': 0, 'amp.sustain': 0.5, 'amp.release': 0.2, 'amp.releaseCurve': 0}, 0.1, 0.6, 0.01],
        ['curved ADSR', {'amp.attack': 0.08, 'amp.attackCurve': -0.6, 'amp.decay': 0.15, 'amp.decayCurve': 0.8, 'amp.sustain': 0.4, 'amp.release': 0.3, 'amp.releaseCurve': 0.7}, 0.1, 0.7, 0.02],
        ['release during attack', {'amp.attack': 0.3, 'amp.attackCurve': 0, 'amp.release': 0.1, 'amp.releaseCurve': 0.5}, 0.1, 0.2, 0.02]]) {
        const f = await offline(1.4), hz = 1000, scale = 0.25;
        const instrument = sine(env);
        f.engine.scheduleInstrumentVoices([{voiceId: 'e', frequencyHz: hz, onsetAudioSeconds: onset, releaseAudioSeconds: release, dynamic: scale, instrument}], group);
        const pcm = await f.render(), e = S.envelopeFrom(instrument.values, 'amp');
        let worst = 0;
        for (let i = 0; i < pcm.length; i++) {
          const t = i / SR - onset;
          const model = t < 0 ? 0 : scale * S.envelopeValue(e, t, release - onset) * Math.sin(2 * Math.PI * hz * t);
          worst = Math.max(worst, Math.abs(pcm[i] - model));
        }
        check('envelope oracle: ' + label + ' (max error / peak <= ' + tol + ')', worst / scale <= tol, worst / scale);
        check('envelope silent after tail: ' + label, H.peak(pcm, release + e.release + 0.0001) === 0, H.peak(pcm, release + e.release + 0.0001));
      }

      // 5b. ADSR stage boundaries measured directly (exit criterion 3d, "within 1 sample"). The voice is divided,
      // sample by sample, by an identical voice with a flat envelope, which leaves the rendered envelope alone.
      // Straight lines fitted to each linear stage are intersected; each intersection is a measured boundary.
      {
        const onset = 0.1, release = 0.7, hz = 1000, dyn = 0.25;
        const env = {'amp.attack': 0.05, 'amp.attackCurve': 0, 'amp.decay': 0.12, 'amp.decayCurve': 0, 'amp.sustain': 0.4,
          'amp.release': 0.15, 'amp.releaseCurve': 0};
        const render = async (values, releaseAt) => {
          const f = await offline(1.1);
          f.engine.scheduleInstrumentVoices([{voiceId: 'b', frequencyHz: hz, onsetAudioSeconds: onset, releaseAudioSeconds: releaseAt, dynamic: dyn,
            instrument: sine(values)}], group);
          return f.render();
        };
        // The divisor holds a flat level until 1.0 s, past the shaped voice's release end (0.85 s).
        const shaped = await render(env, release), flat = await render({'amp.attack': 0.001, 'amp.decay': 0.001, 'amp.sustain': 1}, 1.0);
        const e = i => Math.abs(flat[i]) > 0.05 * dyn ? shaped[i] / flat[i] : NaN;
        const fit = (a, b) => {   // least squares e = m t + c over seconds [a, b], skipping near-zero divisors
          let n = 0, st = 0, se = 0, stt = 0, ste = 0;
          for (let i = Math.ceil(a * SR); i <= Math.floor(b * SR); i++) { const v = e(i); if (!Number.isFinite(v)) continue; const t = i / SR; n++; st += t; se += v; stt += t * t; ste += t * v; }
          const m = (n * ste - st * se) / (n * stt - st * st); return {m, c: (se - m * st) / n};
        };
        const meet = (p, q) => (q.c - p.c) / (p.m - q.m);
        const a = env['amp.attack'], d = env['amp.decay'], r = env['amp.release'], gap = 0.004;
        const attack = fit(onset + gap, onset + a - gap), decay = fit(onset + a + gap, onset + a + d - gap),
          sustain = fit(onset + a + d + gap, release - gap), rel = fit(release + gap, release + r - gap);
        const boundaries = [['attack end', meet(attack, decay), onset + a], ['decay end', meet(decay, sustain), onset + a + d],
          ['release start', meet(sustain, rel), release], ['release end', rel.c / -rel.m, release + r]];
        for (const [name, measured, expected] of boundaries)
          check('ADSR boundary ' + name + ' within 1 sample (direct)', Math.abs(measured - expected) * SR <= 1, (measured - expected) * SR);
        const onsetSample = shaped.findIndex(x => x !== 0);
        check('ADSR onset: first nonzero sample within 1 sample of onset', Math.abs(onsetSample - onset * SR) <= 1, onsetSample - onset * SR);
      }

      // 6. Click proxies: onset and cancellation slopes never exceed the steady waveform's.
      {
        const f = await offline(1);
        f.engine.scheduleInstrumentVoices([{voiceId: 'k', frequencyHz: 80, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.9, dynamic: 0.3, instrument: sine()}], group);
        // Cancelling mid-render needs OfflineAudioContext.suspend(time), which Firefox does not implement.
        const canSuspend = typeof f.ctx.suspend === 'function';
        const at = canSuspend ? f.ctx.suspend(0.5).then(() => { f.engine.cancelGroup('g'); return f.ctx.resume(); }) : null;
        const pcm = await f.render(); if (at) await at;
        const steady = H.maxStep(pcm, 0.2, 0.45);
        check('onset discontinuity ratio (<= 1.05)', H.maxStep(pcm, 0.095, 0.12) / steady <= 1.05, H.maxStep(pcm, 0.095, 0.12) / steady);
        if (canSuspend) {
          check('cancellation discontinuity ratio (<= 1.05)', H.maxStep(pcm, 0.49, 0.58) / steady <= 1.05, H.maxStep(pcm, 0.49, 0.58) / steady);
          check('cancelled voice silent after 70 ms', H.peak(pcm, 0.58) === 0, H.peak(pcm, 0.58));
        } else {
          const why = 'not measurable: OfflineAudioContext.suspend() unavailable in this engine';
          results.push({name: 'cancellation discontinuity ratio (<= 1.05)', skip: true, value: why});
          results.push({name: 'cancelled voice silent after 70 ms', skip: true, value: why});
        }
      }

      // 6b. Cancellation without OfflineAudioContext.suspend() (alternative method, every engine). The engine is
      // given a clock that reads 0.5 s before rendering starts, so Stop schedules the real 60 ms gate fade at 0.5 s;
      // the browser then renders that automation natively. What this does not cover is the call arriving during a
      // live render; that path is covered by suspend() where available and by the lab's real-time Stop check.
      {
        const ctx = new OfflineAudioContext(1, SR, SR);
        let now = null;
        const adapter = H.offlineAdapter(ctx);
        Object.defineProperty(adapter, 'currentTime', {get: () => now ?? ctx.currentTime});
        const engine = createXenAudioEngine({createContext: () => adapter, maxVoices: 64, budget: 1e6});
        await engine.prepare();
        const instrument = sine();
        await engine.prepareInstruments([instrument]);
        engine.scheduleInstrumentVoices([{voiceId: 'k', frequencyHz: 80, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.9, dynamic: 0.3, instrument}], group);
        now = 0.5;
        engine.cancelGroup('g');
        now = null;
        const pcm = (await ctx.startRendering()).getChannelData(0), steady = H.maxStep(pcm, 0.2, 0.45);
        check('cancellation discontinuity ratio, clock-shifted method (<= 1.05)', H.maxStep(pcm, 0.49, 0.58) / steady <= 1.05, H.maxStep(pcm, 0.49, 0.58) / steady);
        check('cancelled voice silent after 70 ms, clock-shifted method', H.peak(pcm, 0.58) === 0, H.peak(pcm, 0.58));
        check('cancellation fade begins at the cancel time, clock-shifted method', H.peak(pcm, 0.45, 0.5) > 0.25, H.peak(pcm, 0.45, 0.5));
      }

      // 7. Filter magnitude response against the analytic biquad (+/- 0.5 dB where |H| >= -40 dB).
      for (const [type, q] of [['lowpass', 2], ['highpass', 0.7071], ['bandpass', 3], ['notch', 1]]) {
        let worst = 0;
        for (const hz of [100, 300, 700, 1000, 1400, 3000, 8000]) {
          const expected = H.db(H.biquadMagnitude(type, 1000, q, hz));
          if (expected < -40) continue;
          const f = await offline(1.1);
          f.engine.scheduleInstrumentVoices([{voiceId: 'f', frequencyHz: hz, onsetAudioSeconds: 0.02, releaseAudioSeconds: 1.05, dynamic: 0.1,
            instrument: sine({'filter.type': type, 'filter.cutoff': 1000, 'filter.resonance': q})}], group);
          const measured = H.db(H.rms(await f.render(), 0.5, 1.0) * Math.SQRT2 / 0.1);
          worst = Math.max(worst, Math.abs(measured - expected));
        }
        check('filter response ' + type + ' Q ' + q, worst <= 0.5, worst);
      }

      // 8. Key tracking: a narrow band-pass tracking the nominal pitch stays centred (1% ~ 0.17 dB at Q 10).
      {
        let worst = 0;
        for (const hz of [55, 220, 880, 3000]) {
          const f = await offline(1.1);
          f.engine.scheduleInstrumentVoices([{voiceId: 't', frequencyHz: hz, onsetAudioSeconds: 0.02, releaseAudioSeconds: 1.05, dynamic: 0.1,
            instrument: sine({'filter.type': 'bandpass', 'filter.cutoff': 220, 'filter.keyTrack': 1, 'filter.trackReference': 220, 'filter.resonance': 10})}], group);
          worst = Math.max(worst, Math.abs(H.db(H.rms(await f.render(), 0.5, 1.0) * Math.SQRT2 / 0.1)));
        }
        check('key-tracked band-pass centred (<= 0.17 dB)', worst <= 0.17, worst);
      }

      // 9. Filter envelope on detune: +2400 cents moves a 200 Hz low-pass to 800 Hz (|H| = Q there).
      {
        const f = await offline(1.1);
        f.engine.scheduleInstrumentVoices([{voiceId: 'v', frequencyHz: 800, onsetAudioSeconds: 0.02, releaseAudioSeconds: 1.05, dynamic: 0.1,
          instrument: sine({'filter.type': 'lowpass', 'filter.cutoff': 200, 'filter.resonance': Math.SQRT1_2, 'filter.envAmount': 2400,
            'fenv.attack': 0.001, 'fenv.decay': 0.001, 'fenv.sustain': 1})}], group);
        const measured = H.db(H.rms(await f.render(), 0.5, 1.0) * Math.SQRT2 / 0.1), expected = H.db(H.biquadMagnitude('lowpass', 800, Math.SQRT1_2, 800));
        check('filter envelope cents on cutoff', Math.abs(measured - expected) <= 0.5, measured - expected);
      }

      // 10. Seeded noise is deterministic per seed and differs between seeds.
      {
        const reed = preset('xs.reed'), renders = [];
        for (const seed of ['a', 'a', 'b']) {
          const f = await offline(0.5);
          f.engine.scheduleInstrumentVoices([{voiceId: 'n', seed, frequencyHz: 220, onsetAudioSeconds: 0.01, releaseAudioSeconds: 0.4, dynamic: 0.14, instrument: reed}], group);
          renders.push(await f.render());
        }
        // Same seed: equal up to float summation order (Chromium mixes 3+ node inputs in varying order,
        // ~1 ulp); different seeds: different noise.
        let same = 0, differ = 0;
        for (let i = 0; i < renders[0].length; i++) { same = Math.max(same, Math.abs(renders[0][i] - renders[1][i])); differ = Math.max(differ, Math.abs(renders[0][i] - renders[2][i])); }
        check('deterministic seeded noise (same seed <= 1e-6, other seed > 1e-3)', same <= 1e-6 && differ > 1e-3, {same, differ});
      }

      // 11. Every retired preset, converted to the hybrid engine (D-049), against the retired engines' own
      // renders (tests/fixtures/legacy-reference.json; same note, dynamic and window, output stage off):
      // loudness over the note within 0.5 dB, early and late windows within 0.75 dB (where audible),
      // spectral centroid within 12 %.
      const levels = {};
      {
        const A = await import(base + 'src/analysis.mjs');
        const reference = (await (await fetch(base + 'tests/fixtures/legacy-reference.json')).json()).presets;
        for (const p of LEGACY_PRESETS) {
          const ref = reference[p.presetId], instrument = preset(p.presetId);
          let worst = {note: 0, window: 0, centroid: 0};
          for (const hz of ['110', '261.63', '659.26']) {
            const f = await offline(2, {outputLimiter: false});
            f.engine.scheduleInstrumentVoices([{voiceId: 'v', frequencyHz: Number(hz), onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, dynamic: 0.14, instrument}], group);
            const pcm = await f.render();
            const db = (a, b) => 20 * Math.log10(Math.max(H.rms(pcm, a, b), 1e-9));
            const n = 16384, P = A.powerSpectrum(pcm, Math.floor(0.25 * SR), n);
            let num = 0, den = 0; for (let k = 2; k < n / 2; k++) { num += k * SR / n * P[k]; den += P[k]; }
            const o = ref[hz];
            worst.note = Math.max(worst.note, Math.abs(db(0.1, 1.1) - o.noteDb));
            worst.window = Math.max(worst.window, Math.abs(db(0.1, 0.4) - o.earlyDb), o.lateDb > -60 ? Math.abs(db(0.7, 1.1) - o.lateDb) : 0);
            worst.centroid = Math.max(worst.centroid, Math.abs(num / den / o.centroidHz - 1));
          }
          levels[p.presetId] = worst;
          check('converted ' + p.presetId + ' matches the retired engine (note <= 0.5 dB, windows <= 0.75 dB, centroid <= 12 %)',
            worst.note <= 0.5 && worst.window <= 0.75 && worst.centroid <= 0.12, worst);
        }
      }
      return {userAgent: navigator.userAgent, results, levels};
    }, base);
  } finally { await browser.close(); }
}

for (const engine of engines) {
  const out = await run(engine);
  console.log('XenSound PCM [' + engine + '] ' + out.userAgent);
  for (const r of out.results) {
    if (r.skip) { console.log('SKIP ' + r.name + ': ' + r.value); continue; }
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + ': ' + JSON.stringify(r.value));
  }
  console.log('LEVELS ' + engine + ' ' + JSON.stringify(out.levels));
}
assert.equal(failed, 0, failed + ' XenSound PCM check(s) failed');
console.log('XenSound conversion and instrument-path PCM verification passed in: ' + engines.join(', '));
