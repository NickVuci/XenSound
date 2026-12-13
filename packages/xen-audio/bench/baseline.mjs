// B.05.1a: quantitative baseline of the xen-audio oscillator engine.
// Real Chromium OfflineAudioContext PCM. Measurement only: no assertions about
// desired future behaviour, and no change to synthesis. Prints JSON and, with
// --out <file>, writes it for the XenSound baseline record.
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {servePackage} from '../tests/serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const outIndex = process.argv.indexOf('--out');
const browser = await playwright.chromium.launch({headless: true});
try {
  const page = await browser.newPage();
  // Real package modules from a virtual origin (index.mjs has relative imports since B.05.2).
  const url = (await servePackage(page)) + 'index.mjs';
  const result = await page.evaluate(async url => {
    const {createXenAudioEngine} = await import(url);
    const sr = 48000;
    async function fixture(seconds, channels = 1) {
      const ctx = new OfflineAudioContext(channels, Math.ceil(sr * seconds), sr);
      const adapter = {state: 'running', get currentTime() { return ctx.currentTime; },
        sampleRate: ctx.sampleRate, destination: ctx.destination,
        createGain: ctx.createGain.bind(ctx), createOscillator: ctx.createOscillator.bind(ctx),
        createWaveShaper: ctx.createWaveShaper.bind(ctx)};
      const engine = createXenAudioEngine({createContext: () => adapter, maxVoices: 4096});
      await engine.prepare();
      return {engine, ctx, async render() { return (await ctx.startRendering()).getChannelData(0); }};
    }
    const ev = (id, hz, extra = {}) => ({voiceId: id, frequencyHz: hz, onsetAudioSeconds: 0.1,
      releaseAudioSeconds: 1.1, gain: 0.14, ...extra});
    const cents = (a, b) => 1200 * Math.log2(a / b);
    const peak = (pcm, a, b) => { let p = 0; for (let i = Math.floor(a * sr); i < Math.min(pcm.length, Math.floor(b * sr)); i++) p = Math.max(p, Math.abs(pcm[i])); return p; };
    const rms = (pcm, a, b) => { let s = 0, n = 0; for (let i = Math.floor(a * sr); i < Math.floor(b * sr); i++) { s += pcm[i] ** 2; n++; } return Math.sqrt(s / n); };
    // Radix-2 FFT power spectrum, 4-term Blackman-Harris window (sidelobes ~-92 dB),
    // so leakage does not masquerade as aliasing.
    function spectrum(pcm, start, n) {
      const re = new Float64Array(n), im = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const x = 2 * Math.PI * i / (n - 1);
        re[i] = pcm[start + i] * (0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x));
      }
      for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
      }
      for (let len = 2; len <= n; len <<= 1) {
        const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
          let cr = 1, ci = 0;
          for (let k = 0; k < len / 2; k++) {
            const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
            re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
            const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
          }
        }
      }
      const power = new Float64Array(n / 2);
      for (let k = 0; k < n / 2; k++) power[k] = re[k] ** 2 + im[k] ** 2;
      return power;
    }
    // Frequency estimate: parabolic interpolation of log power around the peak bin.
    function peakHz(power, n) {
      let k = 1; for (let i = 2; i < power.length - 1; i++) if (power[i] > power[k]) k = i;
      const a = Math.log(power[k - 1] + 1e-30), b = Math.log(power[k]), c = Math.log(power[k + 1] + 1e-30);
      return (k + 0.5 * (a - c) / (a - 2 * b + c)) * sr / n;
    }
    const out = {sampleRate: sr, userAgent: navigator.userAgent};

    // 1. Absolute frequency accuracy (sine), whole engine bounds.
    out.frequencyAccuracy = [];
    for (const hz of [15, 27.5, 61.7354, 317.25, 1000, 4186.009, 12000, 15999]) {
      const f = await fixture(3.2); f.engine.scheduleFrequencyVoices([ev('f', hz, {releaseAudioSeconds: 3.1, wave: 'sine'})], {groupId: 'g'});
      const pcm = await f.render(), n = 131072, p = spectrum(pcm, Math.floor(0.2 * sr), n);
      const measured = peakHz(p, n);
      out.frequencyAccuracy.push({hz, measuredHz: measured, errorCents: cents(measured, hz)});
    }

    // 2. Aliasing / inharmonic residue of the built-in waves. Energy farther than
    // +/-8 bins from any harmonic below Nyquist, relative to total energy; the sine
    // rows give the measurement floor. Also reports the highest harmonic within
    // 80 dB of the fundamental (band-limiting of the browser's wave tables).
    out.aliasing = [];
    for (const wave of ['sine', 'triangle', 'square', 'sawtooth'])
      for (const hz of [110, 1000, 3520, 7040, 12000]) {
        const f = await fixture(1.6); f.engine.scheduleFrequencyVoices([ev('a', hz, {releaseAudioSeconds: 1.5, wave})], {groupId: 'g'});
        const pcm = await f.render(), n = 32768, p = spectrum(pcm, Math.floor(0.3 * sr), n), bin = sr / n;
        let total = 0, alias = 0;
        const harmonicPower = new Map();
        for (let k = 1; k < p.length; k++) {
          total += p[k];
          const h = Math.round(k * bin / hz), near = h >= 1 && Math.abs(k - h * hz / bin) <= 8;
          if (!near) alias += p[k];
          else harmonicPower.set(h, (harmonicPower.get(h) ?? 0) + p[k]);
        }
        const fundamental = harmonicPower.get(1);
        let highest = 1;
        for (const [h, power] of harmonicPower) if (h * hz < sr / 2 && power > fundamental * 1e-8) highest = Math.max(highest, h);
        out.aliasing.push({wave, hz, harmonicsBelowNyquist: Math.floor(sr / 2 / hz), highestHarmonicWithin80dB: highest,
          aliasToTotalDb: 10 * Math.log10(alias / total + 1e-30)});
      }

    // 3. Envelope timing: scheduled Hz voices (4 ms linear attack, 60 ms raised-cosine release).
    {
      const f = await fixture(1); f.engine.scheduleFrequencyVoices([ev('e', 1000, {onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.5, wave: 'sine', gain: 0.2})], {groupId: 'g'});
      const pcm = await f.render(), steady = peak(pcm, 0.2, 0.45);
      const envAt = t => peak(pcm, t - 0.0005, t + 0.0005) / steady;
      let first = null, reach90 = null, silent = null;
      for (let i = Math.floor(0.09 * sr); i < pcm.length; i++) {
        const t = i / sr;
        if (first === null && Math.abs(pcm[i]) > 0) first = t;
        if (reach90 === null && first !== null && Math.abs(pcm[i]) >= 0.9 * steady) reach90 = t;
      }
      for (let i = pcm.length - 1; i > 0; i--) if (Math.abs(pcm[i]) > 1e-6) { silent = (i + 1) / sr; break; }
      out.envelope = {firstNonzeroSeconds: first, onsetErrorMs: (first - 0.1) * 1000,
        attackTo90PercentMs: (reach90 - 0.1) * 1000, releaseStartSeconds: 0.5,
        lastNonzeroSeconds: silent, releaseTailMs: (silent - 0.5) * 1000,
        envelopeAtHalfRelease: envAt(0.53), steadyPeak: steady};
    }

    // 4. Gain staging: single-voice output peak per wave at default gains,
    // and the soft-clipper threshold in summed voice gain.
    out.gainStaging = [];
    for (const [wave, gain] of [['sine', 0.14], ['triangle', 0.14], ['sawtooth', 0.06], ['square', 0.14], ['sine', 0.10]]) {
      const f = await fixture(0.6); f.engine.scheduleFrequencyVoices([ev('g', 220, {releaseAudioSeconds: 0.5, wave, gain})], {groupId: 'g'});
      const pcm = await f.render();
      out.gainStaging.push({wave, gain, outputPeak: peak(pcm, 0.2, 0.45), outputRms: rms(pcm, 0.2, 0.45)});
    }
    // Input gain 0.25 and the curve domain x = 4 * input cancel: net unity gain,
    // linear until the summed voice signal reaches |0.6|, ceiling 0.95.
    out.protection = {inputGain: 0.25, curveInputScale: 4, linearUntilSummedVoicePeak: 0.6, ceiling: 0.95};
    // Soft-clipper distortion: N in-phase sines at 0.14 each (worst-case coherent sum).
    out.protectionTHD = [];
    for (const voicesN of [1, 8, 17, 32, 64]) {
      const f = await fixture(1.2);
      f.engine.scheduleFrequencyVoices(Array.from({length: voicesN}, (_, i) => ev('c' + i, 500, {wave: 'sine'})), {groupId: 'g'});
      const pcm = await f.render(), n = 16384, p = spectrum(pcm, Math.floor(0.3 * sr), n), bin = sr / n;
      let fund = 0, harm = 0;
      for (let k = 1; k < p.length; k++) {
        const h = Math.round(k * bin / 500);
        if (h >= 1 && Math.abs(k - h * 500 / bin) <= 4) { if (h === 1) fund += p[k]; else harm += p[k]; }
      }
      out.protectionTHD.push({coherentVoices: voicesN, summedGain: voicesN * 0.14, outputPeak: peak(pcm, 0.3, 1.0), thdPercent: 100 * Math.sqrt(harm / fund)});
    }

    // 5. Offline render cost: N sustained voices with logarithmic curves, 10 s.
    out.renderCost = [];
    for (const voicesN of [1, 32, 128, 512, 1024]) {
      const seconds = 10, f = await fixture(seconds);
      const list = Array.from({length: voicesN}, (_, i) => ({voiceId: 'r' + i, onsetAudioSeconds: 0.01, releaseAudioSeconds: seconds - 0.1,
        gain: 0.001, wave: 'triangle', pitchCurve: [{offsetSeconds: 0, hz: 100 + i}, {offsetSeconds: 4, hz: 200 + i * 1.5}, {offsetSeconds: 9, hz: 150 + i}]}));
      const s0 = performance.now(); f.engine.scheduleFrequencyVoices(list, {groupId: 'g'}); const scheduleMs = performance.now() - s0;
      const r0 = performance.now(); await f.render(); const renderMs = performance.now() - r0;
      out.renderCost.push({voices: voicesN, audioSeconds: seconds, scheduleMs, renderMs,
        realtimeFactor: seconds * 1000 / renderMs, microsecondsPerVoiceSecond: renderMs * 1000 / (voicesN * seconds)});
    }

    // 6. Scheduling overhead for dense pitch curves (main-thread JS + AudioParam events).
    out.curveScheduling = [];
    for (const points of [2, 64, 1024, 16384]) {
      const f = await fixture(0.1);
      const curve = Array.from({length: points}, (_, i) => ({offsetSeconds: i * (9 / points), hz: 200 * 2 ** (i / points)}));
      const t0 = performance.now();
      f.engine.scheduleFrequencyVoices(Array.from({length: 16}, (_, v) => ({voiceId: 'p' + v, onsetAudioSeconds: 0.01, releaseAudioSeconds: 9.5, gain: 0.01, pitchCurve: curve})), {groupId: 'g'});
      out.curveScheduling.push({curvePoints: points, voices: 16, scheduleMs: performance.now() - t0});
    }

    // 7. Click metric: largest sample-to-sample step at onset/release relative to steady state.
    {
      const f = await fixture(1); f.engine.scheduleFrequencyVoices([ev('k', 80, {onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.5, wave: 'sine', gain: 0.3})], {groupId: 'g'});
      const pcm = await f.render(), step = (a, b) => { let m = 0; for (let i = Math.max(1, Math.floor(a * sr)); i < Math.floor(b * sr); i++) m = Math.max(m, Math.abs(pcm[i] - pcm[i - 1])); return m; };
      const steady = step(0.2, 0.45);
      out.discontinuity = {steadyMaxStep: steady, onsetMaxStepRatio: step(0.095, 0.12) / steady, releaseMaxStepRatio: step(0.495, 0.58) / steady};
    }
    return out;
  }, url);
  const json = JSON.stringify(result, null, 2);
  console.log(json);
  if (outIndex > 0) await writeFile(process.argv[outIndex + 1], json + '\n');
} finally { await browser.close(); }
