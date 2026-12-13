// B.05.3–B.05.7 native PCM verification of the xensound layer (real browser OfflineAudioContext,
// real AudioWorklet). Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium).
// Thresholds are the exit criteria of docs/xensound/XENSOUND_PLAN.md and the B.05 brief; none is
// loosened per engine. Measured values are printed so acceptance records cite real numbers.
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
      const {createXenAudioEngine} = await import(base + 'index.mjs');
      const S = await import(base + 'sound/index.mjs');
      const X = await import(base + 'xensound/index.mjs');
      const H = await import(base + 'tests/pcm-helpers.mjs');
      const {SR} = H;
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const group = {groupId: 'g'};
      const make = (id, values, instanceId = id) => S.instantiate({definition: {id, version: 1}, values}, {instanceId});
      const flat = {'amp.attack': 0.005, 'amp.decay': 0.1, 'amp.sustain': 1, 'amp.release': 0.05};
      const voice = (instrument, extra = {}) => ({voiceId: 'v', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 2.95, dynamic: 0.2, instrument, ...extra});
      async function render(seconds, events, {prepare = [], setup} = {}) {
        const f = await H.offline(createXenAudioEngine, seconds);
        await f.engine.prepareInstruments(prepare.length ? prepare : events.map(e => e.instrument));
        const extra = setup ? setup(f) : null;
        f.engine.scheduleInstrumentVoices(events, group);
        const pcm = await f.render();
        return {pcm, f, extra};
      }
      const N = 131072;
      const partialDb = (power, hz, refHz) => 10 * Math.log10(H.bandPower(power, N, hz) / H.bandPower(power, N, refHz));
      // Instantaneous frequency from upward zero crossings of a (near-)sinusoidal signal (linear interpolation).
      function crossings(pcm, a, b) {
        const out = [];
        for (let i = Math.floor(a * SR) + 1; i < Math.floor(b * SR); i++)
          if (pcm[i - 1] < 0 && pcm[i] >= 0) out.push((i - 1 + pcm[i - 1] / (pcm[i - 1] - pcm[i])) / SR);
        return out;
      }
      const freqTrack = (pcm, a, b) => { const c = crossings(pcm, a, b); return c.slice(1).map((t, i) => ({t: (t + c[i]) / 2, hz: 1 / (t - c[i])})); };

      // ---- B.05.3 additive ----------------------------------------------------------------------------
      const testSpectrum = X.validateSpectrum({partials: [{ratio: 1, amplitude: 1}, {ratio: 2.5, amplitude: 0.5}, {ratio: 3.7, amplitude: 0.25, phase: 1},
        {ratio: 5, amplitude: 0.125}, {ratio: 7.31, amplitude: 0.0625}]});
      for (const runtime of ['native', 'worklet']) {
        const inst = make('xs.additive', {spectrum: testSpectrum, runtime, ...flat});
        const {pcm} = await render(3, [voice(inst)]);
        const power = H.spectrum(pcm, Math.floor(0.15 * SR), N);
        let worstHz = 0, worstDb = 0;
        for (const p of testSpectrum.partials) {
          const expected = 220 * p.ratio, measured = H.peakHz(power, N, expected - 40, expected + 40);
          worstHz = Math.max(worstHz, Math.abs(H.cents(measured, expected)));
          worstDb = Math.max(worstDb, Math.abs(partialDb(power, expected, 220) - 20 * Math.log10(p.amplitude)));
        }
        check('additive ' + runtime + ': partial frequencies (<= 0.1 c)', worstHz <= 0.1, worstHz);
        check('additive ' + runtime + ': partial amplitudes (+/- 0.25 dB)', worstDb <= 0.25, worstDb);
      }
      // Native vs worklet: the same spectrum renders the same waveform (phases included).
      {
        const pcms = [];
        for (const runtime of ['native', 'worklet']) pcms.push((await render(1, [voice(make('xs.additive', {spectrum: testSpectrum, runtime, ...flat}), {releaseAudioSeconds: 0.9})])).pcm);
        let err = 0, sig = 0;
        for (let i = Math.floor(0.2 * SR); i < Math.floor(0.8 * SR); i++) { err += (pcms[0][i] - pcms[1][i]) ** 2; sig += pcms[0][i] ** 2; }
        const db = 10 * Math.log10(err / sig);
        check('additive native vs worklet waveform difference (<= -40 dB, phases honoured)', db <= -40, db);
      }
      // Nyquist taper during glides: no partial ever sounds above the taper end (no aliasing), and the
      // taper introduces no discontinuity beyond the waveform's own steepest slope (ratio <= 1.05).
      for (const runtime of ['native', 'worklet']) {
        const one = X.validateSpectrum({partials: [{ratio: 10, amplitude: 1}]});
        const e = voice(make('xs.additive', {spectrum: one, runtime, ...flat}), {releaseAudioSeconds: 2.6});
        delete e.frequencyHz;
        e.pitchCurve = [{offsetSeconds: 0, hz: 1500}, {offsetSeconds: 2, hz: 2600}];   // partial 15 kHz -> 26 kHz through the 19.2–21.6 kHz band
        const {pcm} = await render(2.8, [e]);
        // Analytic bound on |x[n] - x[n-1]| for A(t) sin(phase): 2 A(t) sin(pi f(t) / SR) + |dA| per sample.
        let ratio = 0;
        for (let i = Math.floor(0.12 * SR); i < Math.floor(2.08 * SR); i++) {
          const t = i / SR - 0.1, f = 10 * X.nominalAt(1500, [{offsetSeconds: 2, hz: 2600}], Math.min(2, t));
          const A = 0.2 * X.taperGain(f, SR), dA = 0.2 * Math.abs(X.taperGain(f, SR) - X.taperGain(10 * X.nominalAt(1500, [{offsetSeconds: 2, hz: 2600}], Math.min(2, t - 1 / SR)), SR));
          const bound = 2 * A * Math.sin(Math.PI * Math.min(f, SR / 2) / SR) + dA;
          const step = Math.abs(pcm[i] - pcm[i - 1]);
          if (bound > 1e-3) ratio = Math.max(ratio, step / bound);
          else ratio = Math.max(ratio, step / 1e-3 > 1.05 ? step / 1e-3 : 0);
        }
        check('additive ' + runtime + ': Nyquist taper discontinuity ratio during a glide (<= 1.05)', ratio <= 1.05, ratio);
        const after = H.peak(pcm, 0.1 + 1.6, 2.6);  // partial >= 22.9 kHz (> 0.45 fs) from 1.6 s on
        check('additive ' + runtime + ': silent once the partial passes the taper end (no aliasing)', after <= 1e-4, after);
      }
      // Static voice with partials above Nyquist: no alias energy.
      for (const runtime of ['native', 'worklet']) {
        const {pcm} = await render(3, [voice(make('xs.additive', {spectrum: X.harmonicSpectrum(16), runtime, ...flat}), {frequencyHz: 1900})]);
        const power = H.spectrum(pcm, Math.floor(0.15 * SR), N), alias = H.aliasRatioDb(power, N, 1900);
        check('additive ' + runtime + ': alias energy with partials beyond Nyquist (<= -90 dB)', alias <= -90, alias);
      }
      // Stop: the shared 60 ms cancellation reaches every partial (clock-shifted method, every engine).
      for (const runtime of ['native', 'worklet']) {
        const ctx = new OfflineAudioContext(1, SR, SR);
        let now = null;
        const adapter = H.offlineAdapter(ctx);
        Object.defineProperty(adapter, 'currentTime', {get: () => now ?? ctx.currentTime});
        const engine = createXenAudioEngine({createContext: () => adapter, maxVoices: 64, budget: 1e6});
        await engine.prepare();
        const inst = make('xs.additive', {spectrum: X.harmonicSpectrum(8), runtime, ...flat});
        await engine.prepareInstruments([inst]);
        engine.scheduleInstrumentVoices([voice(inst, {frequencyHz: 110, releaseAudioSeconds: 0.9})], group);
        now = 0.5; engine.cancelGroup('g'); now = null;
        const pcm = (await ctx.startRendering()).getChannelData(0);
        check('additive ' + runtime + ': cancelled voice silent 70 ms after Stop', H.peak(pcm, 0.57) === 0 && H.peak(pcm, 0.45, 0.5) > 0.05, {after: H.peak(pcm, 0.57), before: H.peak(pcm, 0.45, 0.5)});
      }
      // 44.1 kHz: partial accuracy and the taper with partials beyond Nyquist (taper band 17.64–19.85 kHz).
      for (const runtime of ['native', 'worklet']) {
        const rate = 44100, k = 48000 / rate;   // pcm-helpers assume 48 kHz bins: scale Hz in and out
        const ctx = new OfflineAudioContext(1, Math.ceil(rate * 3.4), rate);
        const engine = createXenAudioEngine({createContext: () => H.offlineAdapter(ctx), maxVoices: 64, budget: 1e6});
        await engine.prepare();
        const inst = make('xs.additive', {spectrum: X.harmonicSpectrum(16), runtime, ...flat});
        await engine.prepareInstruments([inst]);
        engine.scheduleInstrumentVoices([voice(inst, {frequencyHz: 1700, releaseAudioSeconds: 3.3})], group);   // FFT window 0.15–3.12 s
        const pcm = (await ctx.startRendering()).getChannelData(0), power = H.spectrum(pcm, Math.floor(0.15 * rate), N);
        let worst = 0;
        for (let h = 1; h <= 10; h++) worst = Math.max(worst, Math.abs(H.cents(H.peakHz(power, N, (1700 * h - 30) * k, (1700 * h + 30) * k) / k, 1700 * h)));
        const alias = H.aliasRatioDb(power, N, 1700 * k);
        check('additive ' + runtime + ' at 44.1 kHz: partial frequencies <= 0.1 c and alias energy <= -90 dB', worst <= 0.1 && alias <= -90, {worst, alias});
      }
      // Decaying partials (S7 modal): measured decay constant matches tau (+/- 2 %).
      {
        const spec = X.validateSpectrum({partials: [{ratio: 1, amplitude: 1, decay: 0.4}]});
        const {pcm} = await render(2, [voice(make('xs.additive', {spectrum: spec, ...flat}), {frequencyHz: 440, releaseAudioSeconds: 1.9})]);
        const r1 = H.rms(pcm, 0.3, 0.35), r2 = H.rms(pcm, 0.9, 0.95), tau = 0.6 / Math.log(r1 / r2);
        check('additive decaying partial time constant (0.4 s +/- 2 %)', Math.abs(tau / 0.4 - 1) <= 0.02, tau);
      }

      // ---- B.05.4 FM / PM -------------------------------------------------------------------------------
      // Bessel sidebands: carrier fc, modulator fm, index I: sideband k has amplitude |J_k(I)|.
      const bessel = (k, x) => { let s = 0; for (let m = 0; m < 40; m++) { let t = (x / 2) ** (2 * m + k); for (let j = 1; j <= m; j++) t /= j; for (let j = 1; j <= m + k; j++) t /= j; s += (m % 2 ? -1 : 1) * t; } return s; };
      for (const [id, I] of [['xs.fm', 2], ['xs.fm', 1.2], ['xs.pm', 2], ['xs.pm', 1.2]]) {
        const inst = make(id, {'op1.ratio': 1, 'op2.ratio': 0.137, 'op2.index': I, ...flat});
        const {pcm} = await render(3, [voice(inst, {frequencyHz: 1000})]);
        const power = H.spectrum(pcm, Math.floor(0.15 * SR), N), fm = 137;
        const ref = Math.abs(bessel(1, I));
        let worst = 0, levels = [];
        for (let k = -5; k <= 5; k++) {
          const expected = 20 * Math.log10(Math.abs(bessel(Math.abs(k), I)) / ref);
          if (expected < -50) continue;
          const measured = partialDb(power, 1000 + k * fm, 1000 + fm);
          levels.push([k, +measured.toFixed(2), +expected.toFixed(2)]);
          worst = Math.max(worst, Math.abs(measured - expected));
        }
        check(id + ' I=' + I + ': Bessel sideband levels k <= 5 (+/- 0.5 dB)', worst <= 0.5, {worst, levels});
        const carrier = H.peakHz(power, N, 990, 1010);
        check(id + ' I=' + I + ': carrier at the nominal pitch (<= 0.1 c)', Math.abs(H.cents(carrier, 1000)) <= 0.1, H.cents(carrier, 1000));
      }
      // Index along a glide: tracked keeps I constant (equal sideband ratio before and after), fixed-hz does not.
      for (const [id, tracking] of [['xs.fm', 'tracked'], ['xs.fm', 'fixed-hz'], ['xs.pm', null]]) {
        const inst = make(id, {'op2.ratio': 0.137, 'op2.index': 1.5, ...(tracking ? {'index.tracking': tracking} : {}), ...flat});
        const e = voice(inst, {releaseAudioSeconds: 4.4}); delete e.frequencyHz;
        e.pitchCurve = [{offsetSeconds: 0, hz: 800}, {offsetSeconds: 1.4, hz: 800}, {offsetSeconds: 1.8, hz: 1200}, {offsetSeconds: 4.3, hz: 1200}];
        const {pcm} = await render(4.5, [e]);
        const ratioAt = (start, f0) => { const p = H.spectrum(pcm, Math.floor(start * SR), 65536); const b = (power, hz) => { const c = Math.round(hz * 65536 / SR); let s = 0; for (let k = c - 6; k <= c + 6; k++) s += power[k]; return s; };
          return 10 * Math.log10(b(p, f0 + 0.137 * f0) / b(p, f0)); };
        const before = ratioAt(0.15, 800), after = ratioAt(2.4, 1200), expected = 20 * Math.log10(Math.abs(bessel(1, 1.5) / bessel(0, 1.5)));
        if (tracking === 'fixed-hz') check(id + ' fixed-hz: index falls as the pitch rises (J1/J0 changes > 2 dB)', Math.abs(after - before) > 2, {before, after});
        else check(id + (tracking ? ' ' + tracking : '') + ': constant index through a glide (J1/J0 within 0.5 dB of theory before and after)',
          Math.abs(before - expected) <= 0.5 && Math.abs(after - expected) <= 0.5, {before, after, expected});
      }
      // FM vs PM semantics of a modulator DC bias: FM shifts the carrier frequency by bias·I·fm Hz; PM only shifts phase.
      for (const id of ['xs.fm', 'xs.pm']) {
        const inst = make(id, {'op2.ratio': 0.5, 'op2.index': 0.001, 'op2.bias': 0.5, ...flat});
        const {pcm} = await render(3, [voice(inst, {frequencyHz: 1000})]);
        const power = H.spectrum(pcm, Math.floor(0.15 * SR), N), measured = H.peakHz(power, N, 900, 1100);
        // FM: depth = I·fm = 0.001 × 500 Hz = 0.5 Hz per unit; bias 0.5 -> +0.25 Hz.  PM: no shift.
        const expected = id === 'xs.fm' ? 1000.25 : 1000;
        check(id + ': modulator bias semantics (carrier at ' + expected + ' Hz, <= 0.02 Hz)', Math.abs(measured - expected) <= 0.02, measured);
      }
      // Operator feedback (PM): deterministic, and a feedback-only operator produces a sawtooth-like series.
      {
        const inst = make('xs.pm', {algorithm: '1+2+3+4', 'op1.feedback': 1, 'op2.index': 0, ...flat});
        const a = (await render(1, [voice(inst, {releaseAudioSeconds: 0.9})])).pcm, b = (await render(1, [voice(inst, {releaseAudioSeconds: 0.9})])).pcm;
        let same = 0; for (let i = 0; i < a.length; i++) same = Math.max(same, Math.abs(a[i] - b[i]));
        const power = H.spectrum(a, Math.floor(0.2 * SR), 32768), b2 = (hz) => { const c = Math.round(hz * 32768 / SR); let s = 0; for (let k = c - 6; k <= c + 6; k++) s += power[k]; return s; };
        const h2 = 10 * Math.log10(b2(440) / b2(220));
        check('pm feedback: deterministic (bit-identical) and adds harmonics (h2 > -30 dB)', same === 0 && h2 > -30, {same, h2});
      }
      // FM aliasing guard: the carrier taper removes carriers beyond the taper end (Nyquist-aware).
      {
        const inst = make('xs.fm', {'op1.ratio': 12, 'op2.ratio': 1, 'op2.index': 0.5, ...flat});
        const {pcm} = await render(1, [voice(inst, {frequencyHz: 2000, releaseAudioSeconds: 0.9})]);
        check('fm: carrier at 24 kHz is tapered to silence', H.peak(pcm) <= 1e-4, H.peak(pcm));
      }

      // ---- B.05.5 samples ---------------------------------------------------------------------------------
      const sine = await X.registerReferenceTone('xs.test-sine', {referenceHz: 220, count: 1});
      const rich = await X.registerReferenceTone('xs.reference-tone');
      const zone = (asset, extra = {}) => ({assetId: asset.manifest.assetId, referenceHz: 220, loHz: 15, hiHz: 16001, loop: asset.loop, ...extra});
      for (const runtime of ['native', 'worklet']) {
        for (const hz of [220, 330, 151.3]) {
          const inst = make('xs.sample', {zones: [zone(rich)], runtime, ...flat});
          const {pcm} = await render(3, [voice(inst, {frequencyHz: hz})]);
          const measured = H.peakHz(H.spectrum(pcm, Math.floor(0.15 * SR), N), N, hz * 0.95, hz * 1.05);
          check('sample ' + runtime + ': static pitch ' + hz + ' Hz (<= 0.5 c)', Math.abs(H.cents(measured, hz)) <= 0.5, H.cents(measured, hz));
        }
        // Glide precision: one octave per second on a pure sine asset, zero-crossing frequency vs the nominal curve.
        {
          const inst = make('xs.sample', {zones: [zone(sine)], runtime, ...flat});
          const e = voice(inst, {releaseAudioSeconds: 1.6}); delete e.frequencyHz;
          const curve = [{offsetSeconds: 0, hz: 220}, {offsetSeconds: 1, hz: 440}];
          e.pitchCurve = curve;
          const {pcm} = await render(1.8, [e]);
          let worst = 0;
          for (const {t, hz} of freqTrack(pcm, 0.15, 1.05)) worst = Math.max(worst, Math.abs(H.cents(hz, X.nominalAt(220, curve.slice(1), t - 0.1))));
          if (runtime === 'worklet') check('sample worklet: glide follows the nominal curve per sample (<= 1 c)', worst <= 1, worst);
          else check('sample native: glide staircase error recorded (k-rate playbackRate, <= 5 c at 1200 c/s)', worst <= 5, worst);
        }
        // Loops: a 3 s note on a 2 s asset keeps sounding with no discontinuity at the loop seam.
        {
          const inst = make('xs.sample', {zones: [zone(sine)], runtime, ...flat});
          const {pcm} = await render(3.2, [voice(inst, {releaseAudioSeconds: 3.0})]);
          const steady = H.maxStep(pcm, 0.3, 0.6), worst = H.maxStep(pcm, 0.6, 2.9), level = H.rms(pcm, 2.5, 2.9) / H.rms(pcm, 0.3, 0.6);
          check('sample ' + runtime + ': loop seam discontinuity ratio (<= 1.05) and level held', worst / steady <= 1.05 && Math.abs(H.db(level)) <= 0.1, {ratio: worst / steady, levelDb: H.db(level)});
        }
      }
      // Missing asset: the batch is rejected before any node; the next valid batch is unaffected.
      {
        const f = await H.offline(createXenAudioEngine, 1);
        const missing = make('xs.sample', {zones: [{assetId: 'not.loaded', referenceHz: 220, loHz: 15, hiHz: 16001}]});
        let message = '';
        try { f.engine.scheduleInstrumentVoices([voice(make('xs.sample', {zones: [zone(rich)]})), voice(missing, {voiceId: 'm'})], group); } catch (e) { message = String(e.message); }
        f.engine.scheduleInstrumentVoices([voice(make('xs.sample', {zones: [zone(rich)]}), {releaseAudioSeconds: 0.9})], group);
        const pcm = await f.render();
        check('sample: unavailable asset rejects the whole batch with an explicit error', /not\.loaded is unavailable/.test(message) && H.peak(pcm) > 0.05 && f.engine.getStatus().activeVoices <= 1, message);
      }

      // ---- B.05.6 expression ----------------------------------------------------------------------------------
      {
        // Amplitude lane: dB-linear from -12 to 0 dB over 1 s; PCM RMS in 20 ms windows vs the oracle.
        const inst = make('xs.additive', {spectrum: X.harmonicSpectrum(1), ...flat});
        const expression = {automation: {'amp.level': {knots: [{t: 0.2, v: -12}, {t: 1.2, v: 0}]}}};
        const [{pcm: lane}, {pcm: plain}] = [await render(1.6, [voice(inst, {releaseAudioSeconds: 1.5, expression})]), await render(1.6, [voice(inst, {releaseAudioSeconds: 1.5})])];
        let worst = 0;
        for (let t = 0.2; t < 1.4; t += 0.02) {
          const expected = X.validateLane(expression.automation['amp.level'], 'amp.level');
          const measured = H.db(H.rms(lane, t, t + 0.02) / H.rms(plain, t, t + 0.02));
          const oracle = H.db((X.dbGain(X.sampleLane(expected, t - 0.1)) + X.dbGain(X.sampleLane(expected, t + 0.02 - 0.1))) / 2);
          worst = Math.max(worst, Math.abs(measured - oracle));
        }
        check('amp.level lane matches the oracle (+/- 0.25 dB)', worst <= 0.25, worst);
        // Pitch offset lane (cents): zero-crossing frequency vs oracle; the nominal pitch is unchanged afterwards.
        const pitch = {automation: {'pitch.offset': {knots: [{t: 0.2, v: 0}, {t: 0.7, v: 100}, {t: 1.2, v: 0}]}}};
        const {pcm} = await render(1.6, [voice(inst, {releaseAudioSeconds: 1.5, expression: pitch})]);
        const lanep = X.validateLane(pitch.automation['pitch.offset'], 'pitch.offset');
        let worstC = 0;
        for (const {t, hz} of freqTrack(pcm, 0.15, 1.45)) worstC = Math.max(worstC, Math.abs(H.cents(hz, 220) - X.sampleLane(lanep, t - 0.1)));
        check('pitch.offset lane matches the oracle (<= 1 c)', worstC <= 1, worstC);
        // LFO vibrato: oracle vs measured.
        const vib = {modulators: [{type: 'lfo', target: 'pitch.offset', rateHz: 5, depth: 30, delay: 0.2, shape: 'sine'}]};
        const {pcm: v} = await render(1.6, [voice(inst, {releaseAudioSeconds: 1.5, expression: vib})]);
        const m = X.validateExpression(S.getDefinition('xs.additive', 1), inst.values, vib).modulators[0];
        let worstV = 0;
        for (const {t, hz} of freqTrack(v, 0.15, 1.45)) worstV = Math.max(worstV, Math.abs(H.cents(hz, 220) - X.modulatorValue(m, t - 0.1)));
        check('LFO vibrato matches the oracle (<= 1.5 c)', worstV <= 1.5, worstV);
        // Seeded random: same seed -> identical PCM; other seed -> different.
        const rnd = seed => ({modulators: [{type: 'random', target: 'pitch.offset', rateHz: 12, depth: 40, seed}]});
        const r1 = (await render(1, [voice(inst, {releaseAudioSeconds: 0.9, expression: rnd('a')})])).pcm;
        const r2 = (await render(1, [voice(inst, {releaseAudioSeconds: 0.9, expression: rnd('a')})])).pcm;
        const r3 = (await render(1, [voice(inst, {releaseAudioSeconds: 0.9, expression: rnd('b')})])).pcm;
        let same = 0, diff = 0;
        for (let i = 0; i < r1.length; i++) { same = Math.max(same, Math.abs(r1[i] - r2[i])); diff = Math.max(diff, Math.abs(r1[i] - r3[i])); }
        check('seeded random modulation deterministic (same seed identical, other seed differs)', same === 0 && diff > 1e-3, {same, diff});
        // fm.index factor lanes (FM and PM): factor 2 doubles the preset index (1.5 -> 3); carrier pitch unchanged.
        for (const id of ['xs.fm', 'xs.pm']) {
          const fmi = make(id, {'op2.ratio': 0.137, 'op2.index': 1.5, ...flat});
          const {pcm: fp} = await render(3.2, [voice(fmi, {frequencyHz: 1000, expression: {automation: {'fm.index': {knots: [{t: 0, v: 2}]}}}})]);
          const fpow = H.spectrum(fp, Math.floor(0.15 * SR), N);
          const j = 20 * Math.log10(Math.abs(bessel(1, 3) / bessel(0, 3)));
          check(id + ': fm.index factor-2 lane doubles the index (J1/J0 of I = 3 within 0.5 dB; carrier <= 0.1 c)',
            Math.abs(partialDb(fpow, 1137, 1000) - j) <= 0.5 && Math.abs(H.cents(H.peakHz(fpow, N, 990, 1010), 1000)) <= 0.1, {measured: partialDb(fpow, 1137, 1000), expected: j});
        }
      }

      // ---- B.05.7 mixing -------------------------------------------------------------------------------------
      {
        const inst = make('xs.additive', {spectrum: X.harmonicSpectrum(1), ...flat});
        const direct = (await render(1.2, [voice(inst, {releaseAudioSeconds: 1.0})])).pcm;
        const routed = (await render(1.2, [voice(inst, {releaseAudioSeconds: 1.0, busId: 'a'})], {setup: f => X.createMixer(f.engine, {buses: [{busId: 'a', gainDb: -6}]})})).pcm;
        const gain = H.db(H.rms(routed, 0.3, 0.9) / H.rms(direct, 0.3, 0.9));
        check('mixer: bus gain -6 dB (+/- 0.05 dB)', Math.abs(gain + 6) <= 0.05, gain);
        // Delay: an echo of a short note appears at the delay time with the feedback ratio.
        const blip = voice(make('xs.additive', {spectrum: X.harmonicSpectrum(1), 'amp.attack': 0.002, 'amp.decay': 0.01, 'amp.sustain': 1, 'amp.release': 0.005}),
          {frequencyHz: 1000, releaseAudioSeconds: 0.14, busId: 'd'});
        const {pcm: echo, extra: mixer} = await render(1.4, [blip], {setup: f => X.createMixer(f.engine, {buses: [{busId: 'd', inserts: [{type: 'delay', time: 0.3, feedback: 0.5, mix: 0.5, damping: 20000}]}]})});
        const first = H.rms(echo, 0.105, 0.135), e1 = H.rms(echo, 0.405, 0.435), e2 = H.rms(echo, 0.705, 0.735);
        check('mixer: delay echoes at 0.3 s with feedback 0.5 (second/first echo -6 dB +/- 0.5)', e1 > 0.2 * first && Math.abs(H.db(e2 / e1) + 6.02) <= 0.5, {first, e1, e2, ratioDb: H.db(e2 / e1)});
        check('mixer: reported tail covers the delay tail', mixer.tailSeconds() >= 0.3 * 20, mixer.tailSeconds());
        // Stop (clock-shifted): bus and delay tail are silent 70 ms after Stop.
        const ctx = new OfflineAudioContext(1, Math.ceil(1.4 * SR), SR);
        let now = null;
        const adapter = H.offlineAdapter(ctx);
        Object.defineProperty(adapter, 'currentTime', {get: () => now ?? ctx.currentTime});
        const engine = createXenAudioEngine({createContext: () => adapter, maxVoices: 64, budget: 1e6});
        await engine.prepare();
        await engine.prepareInstruments([blip.instrument]);
        X.createMixer(engine, {buses: [{busId: 'd', inserts: [{type: 'delay', time: 0.3, feedback: 0.9, mix: 0.5}]}], returns: []});
        engine.scheduleInstrumentVoices([blip], group);
        now = 0.6; engine.stopAll(); now = null;
        const pcm = (await ctx.startRendering()).getChannelData(0);
        check('mixer: Stop silences the delay tail within 70 ms', H.peak(pcm, 0.67) === 0 && H.peak(pcm, 0.35, 0.6) > 0.01, {after: H.peak(pcm, 0.67), before: H.peak(pcm, 0.35, 0.6)});
        // Output protection still applies to buses: 12 loud voices through a +12 dB bus stay within the protector ceiling.
        {
          const loud = make('xs.additive', {spectrum: X.harmonicSpectrum(4), ...flat, 'output.level': 4});
          const list = Array.from({length: 12}, (_, i) => voice(loud, {voiceId: 'l' + i, frequencyHz: 110 * (1 + i / 7), releaseAudioSeconds: 1.0, dynamic: 0.3, busId: 'hot'}));
          const {pcm: hot} = await render(1.2, list, {setup: f => X.createMixer(f.engine, {buses: [{busId: 'hot', gainDb: 12}]})});
          check('mixer: output protection holds for a +12 dB bus (peak <= 0.951, as tests/render.mjs: float32 ceiling)', H.peak(hot) <= 0.951 && H.peak(hot) > 0.5, H.peak(hot));
        }
        // Compressor latency (measured, reported in the acceptance record) and reverb tail.
        const click = voice(make('xs.additive', {spectrum: X.harmonicSpectrum(1), 'amp.attack': 0.001, 'amp.decay': 0.005, 'amp.sustain': 1, 'amp.release': 0.005}),
          {frequencyHz: 2000, releaseAudioSeconds: 0.103, busId: 'c'});
        const dry = (await render(0.4, [{...click, busId: undefined}])).pcm;
        const comp = (await render(0.4, [click], {setup: f => X.createMixer(f.engine, {buses: [{busId: 'c', inserts: [{type: 'compressor', threshold: -50, ratio: 1}]}]})})).pcm;
        let best = 0, lag = 0;
        for (let d = 0; d < 0.02 * SR; d++) { let s = 0; for (let i = Math.floor(0.09 * SR); i < Math.floor(0.13 * SR); i++) s += dry[i] * comp[i + d]; if (s > best) { best = s; lag = d; } }
        results.push({name: 'mixer: compressor latency (measured, informational)', ok: true, value: {seconds: lag / SR}});
        const verb = (await render(3, [{...click, busId: 'r'}], {setup: f => X.createMixer(f.engine, {returns: [{returnId: 'rv', effect: {type: 'reverb', seconds: 1.5, seed: 's'}}],
          buses: [{busId: 'r', sends: [{returnId: 'rv', levelDb: 0}]}]})})).pcm;
        check('mixer: reverb tail decays within its reported length (peak after 1.75 s <= -60 dB of the click)', H.peak(verb, 1.75) <= H.peak(verb, 0.09, 0.12) * 1e-3 && H.peak(verb, 0.4, 0.6) > 0, {late: H.peak(verb, 1.75), mid: H.peak(verb, 0.4, 0.6)});
      }

      // Diagnostic (informational, not gating): integer-ratio FM output level depends on the modulator–carrier
      // phase relation, so engine timing differences show up here (Firefox differs from Chromium/WebKit; this
      // is why the keys preset uses PM). The PM keys values on the native FM engine; variants are RMS relative to
      // the full FM design over the loudness window; 'PM (preset engine)' is the same design on the PM worklet.
      {
        const design = {algorithm: '2>1,4>3', 'op1.level': 0.8, 'op2.index': 1.2, 'op2.decay': 0.8, 'op3.ratio': 2, 'op3.level': 0.25,
          'op4.ratio': 2, 'op4.index': 2, 'op4.decay': 0.25, 'amp.attack': 0.003, 'amp.decay': 1.5, 'amp.sustain': 0.3, 'amp.release': 0.25};
        const keys = X.getXensoundPreset('xs.pm-keys'), fmDefinition = X.getXensoundPreset('xs.fm-bell').definition;
        const rms = async (values, definition = fmDefinition) => {
          const {pcm} = await render(1.4, [{voiceId: 'd', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, dynamic: 0.14,
            instrument: S.instantiate({definition, values: {...design, ...values}}, {instanceId: 'diag'})}]);
          return H.rms(pcm, 0.1, 1.1);
        };
        const full = await rms({}), out = {'PM (preset engine)': +H.db(await rms({}, keys.definition) / full).toFixed(3)};
        for (const [label, v] of [['pair 1 only', {'op3.level': 0}], ['pair 2 only', {'op1.level': 0}], ['pair 1 unmodulated', {'op2.index': 0}],
          ['pair 2 unmodulated', {'op4.index': 0}], ['pair 1 ratio 1.37', {'op2.ratio': 1.37}], ['no index decay', {'op2.decay': 0, 'op4.decay': 0}]])
          out[label] = +H.db(await rms(v) / full).toFixed(3);
        results.push({name: 'diagnostic: integer-ratio FM (keys design on native FM) variants, dB re the full FM design (informational)', ok: true, value: out});
      }

      // ---- Loudness normalisation of the xensound presets (D-008 rule) -----------------------------------------
      const levels = {};
      {
        const measure = async instrument => {
          const {pcm} = await render(1.4, [{voiceId: 'l', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, dynamic: 0.14, instrument}]);
          return {rms: H.rms(pcm, 0.1, 1.1), peak: H.peak(pcm)};
        };
        const reference = await measure(S.instantiate(S.getPreset('xs.reference-sine'), {instanceId: 'ref'}));
        for (const p of X.XENSOUND_PRESETS) {
          const m = await measure(S.instantiate(p, {instanceId: p.presetId})), offset = H.db(m.rms / reference.rms);
          const suggestedLevel = p.values['output.level'] * Math.min(reference.rms / m.rms, S.PEAK_CAP / m.peak);
          levels[p.presetId] = {rmsDb: offset, peak: m.peak, suggestedLevel};
          const peakLimited = Math.abs(m.peak - S.PEAK_CAP) <= 0.003;
          check('normalised loudness ' + p.presetId + (peakLimited ? ' (peak-limited)' : ''), Math.abs(offset) <= 0.5 || peakLimited, {rmsDb: offset, peak: m.peak});
        }
      }
      return {userAgent: navigator.userAgent, results, levels};
    }, base);
  } finally { await browser.close(); }
}

for (const engine of engines) {
  const out = await run(engine);
  console.log('xensound PCM [' + engine + '] ' + out.userAgent);
  for (const r of out.results) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + ': ' + JSON.stringify(r.value));
  }
  console.log('LEVELS ' + engine + ' ' + JSON.stringify(out.levels));
}
assert.equal(failed, 0, failed + ' xensound PCM check(s) failed');
console.log('xensound native PCM verification passed in: ' + engines.join(', '));
