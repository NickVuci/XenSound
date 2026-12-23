// XenSound Studio — xs.hybrid@1 in a real browser (OfflineAudioContext, real AudioWorklet): the worklet
// renders what the host-independent harness renders, glides and seeks behave, expression targets
// reach the kernel, and the measured render cost of 24 voices is reported.
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium).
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
      await import(base + 'src/synthesis/index.mjs');
      const {renderHybrid} = await import(base + 'src/synthesis/hybrid/render.mjs');
      const A = await import(base + 'src/synthesis/hybrid/analysis.mjs');
      const H = await import(base + 'tests/pcm-helpers.mjs');
      const {SR} = H;
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const make = (values, id = 'h') => S.instantiate({definition: {id: 'xs.hybrid', version: 1}, values}, {instanceId: id});
      const flat = {'amp.attack': 0.005, 'amp.decay': 0.1, 'amp.sustain': 1, 'amp.release': 0.05};
      async function render(seconds, events) {
        const f = await H.offline(createXenAudioEngine, seconds);
        await f.engine.prepareInstruments(events.map(e => e.instrument));
        f.engine.scheduleInstrumentVoices(events, {groupId: 'g'});
        return f.render();
      }
      const diffDb = (a, b, from, to) => {
        let e = 0, s = 0;
        for (let i = Math.floor(from * SR); i < Math.floor(to * SR); i++) { e += (a[i] - b[i]) ** 2; s += b[i] ** 2; }
        return 10 * Math.log10(Math.max(e, 1e-30) / s);
      };

      // ---- Worklet = harness (mono and stereo patches, release included) ----------------------------
      const patches = {
        'wavetable': {...flat, 'a.table': 'vowels', 'a.position': 0.4, 'filter.mode': 'lowpass', 'filter.cutoff': 1800, 'filter.resonance': 0.4},
        'additive + pm': {...flat, 'a.mode': 'additive', 'b.mode': 'pm', 'b.level': 0.4, 'b.pm.op2.index': 2},
        'modulated': {...flat, 'a.table': 'evolve', 'lfo1.rate': 3, 'sub.level': 0.3, 'drive.amount': 0.4,
          routes: [{source: 'lfo1', destination: 'a.position', amount: 0.4}, {source: 'filterEnv', destination: 'filter.cutoff', amount: 2400}],
          'filter.mode': 'lowpass', 'filter.cutoff': 800},
        'stereo unison': {...flat, 'a.unison': '4', 'a.unisonWidth': 1, 'a.table': 'strings'}
      };
      for (const [name, over] of Object.entries(patches)) {
        const inst = make(over);
        const pcm = await render(1.2, [{voiceId: 'v', frequencyHz: 196, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.9, dynamic: 0.2, instrument: inst}]);
        const ref = renderHybrid(inst.values, [{hz: 196, onset: 0.1, release: 0.9, dynamic: 0.2, seed: 'v'}], {seconds: 1.2, sampleRate: SR});
        // Mono destination: a stereo voice is down-mixed as (L + R) / 2; a mono voice has R = L in the harness.
        const mono = Float32Array.from(ref.left, (l, i) => (l + ref.right[i]) / 2);
        check('worklet = harness: ' + name + ' (<= -60 dB difference)', diffDb(pcm, mono, 0.1, 1.2) <= -60, diffDb(pcm, mono, 0.1, 1.2));
      }

      // ---- Glide: f0 follows the exponential pitch curve; continuous waveform ------------------------
      {
        const inst = make({...flat, 'a.mode': 'additive', 'a.spectrum': {format: 'xs-spectrum-1', partials: [{ratio: 1, amplitude: 1}]}});
        const pcm = await render(1.6, [{voiceId: 'g', onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.5, dynamic: 0.2, instrument: inst,
          pitchCurve: [{offsetSeconds: 0, hz: 220}, {offsetSeconds: 0.2, hz: 220}, {offsetSeconds: 0.7, hz: 330}]}]);
        const f = A.frequencyByPhase(pcm, SR, 330, {start: 0.9, end: 1.4});
        check('glide: target pitch after the curve (<= 0.1 c)', Math.abs(A.cents(f, 330)) <= 0.1, A.cents(f, 330));
        const mid = A.frequencyByPhase(pcm, SR, 220 * 1.5 ** 0.5, {start: 0.54, end: 0.56, cycles: 1});
        check('glide: geometric midpoint at half time (<= 2 c, short window)', Math.abs(A.cents(mid, 220 * 1.5 ** 0.5)) <= 2, A.cents(mid, 220 * 1.5 ** 0.5));
        const amp = A.rms(pcm, Math.round(0.3 * SR), Math.round(1.3 * SR)) * Math.SQRT2, step = A.discontinuity(pcm, Math.round(0.2 * SR), Math.round(1.4 * SR)).step;
        check('glide: no step beyond the sine slope bound', step <= 2 * Math.PI * 330 * amp / SR * 1.05, {step, bound: 2 * Math.PI * 330 * amp / SR});
      }

      // ---- Seek: timing.age restores the envelope (sustain level reached at once, no replayed attack) --
      {
        const inst = make({...flat, 'amp.attack': 0.6, 'amp.decay': 0.4, 'amp.sustain': 0.5, 'a.position': 0});
        const whole = await render(2, [{voiceId: 's', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.9, dynamic: 0.2, instrument: inst,
          timing: {age: 0, projectSeconds: 0}}]);
        const seek = await render(1, [{voiceId: 's', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.9, dynamic: 0.2, instrument: inst,
          timing: {age: 0.8, projectSeconds: 0}}]);
        const a = H.rms(whole, 0.95, 1.05), b = H.rms(seek, 0.15, 0.25);
        check('seek: entered 0.8 s into the note matches the uninterrupted level (<= 0.1 dB)', Math.abs(H.db(a / b)) <= 0.1, H.db(a / b));
        const unseeked = await render(1, [{voiceId: 's', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.9, dynamic: 0.2, instrument: inst}]);
        check('seek: without timing the attack replays (control)', H.rms(unseeked, 0.15, 0.25) < 0.5 * b, H.db(H.rms(unseeked, 0.15, 0.25) / b));
      }

      // ---- Expression targets reach the kernel ------------------------------------------------------
      {
        const inst = make({...flat, 'a.mode': 'additive', 'a.spectrum': {format: 'xs-spectrum-1', partials: [{ratio: 1, amplitude: 1}]}});
        const pcm = await render(1.2, [{voiceId: 'e', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 1.1, dynamic: 0.2, instrument: inst,
          expression: {automation: {'pitch.offset': {knots: [{t: 0, v: 100}]}}}}]);
        const f = A.frequencyByPhase(pcm, SR, 220 * 2 ** (1 / 12), {start: 0.3, end: 1});
        check('expression: pitch.offset adds cents after modulation (<= 0.1 c)', Math.abs(A.cents(f, 220 * 2 ** (1 / 12))) <= 0.1, A.cents(f, 220 * 2 ** (1 / 12)));
        const lp = make({...flat, 'filter.mode': 'lowpass', 'filter.cutoff': 300, 'filter.keyTrack': 0, 'a.table': 'classic', 'a.position': 1 / 3});
        const quiet = H.rms(await render(0.8, [{voiceId: 'c', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.7, dynamic: 0.2, instrument: lp}]), 0.3, 0.6);
        const open = H.rms(await render(0.8, [{voiceId: 'c', frequencyHz: 220, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.7, dynamic: 0.2, instrument: lp,
          expression: {automation: {'filter.cutoff': {knots: [{t: 0, v: 4800}]}}}}]), 0.3, 0.6);
        check('expression: filter.cutoff opens the filter (+4 octaves raises the level)', open > quiet * 1.2, H.db(open / quiet));
      }

      // ---- Effects rack: tempo-synced echo, reverb tail, rack lifetime and budget release --------------
      {
        const click = {...flat, 'amp.attack': 0.001, 'amp.decay': 0.02, 'amp.sustain': 0, 'amp.release': 0.01, 'a.position': 0};
        const echo = make({...click, 'fx.delay.mix': 0.5, 'fx.delay.sync': '1/2', 'fx.delay.feedback': 0.5, 'fx.delay.pingPong': 0}, 'fx1');
        const f = await H.offline(createXenAudioEngine, 3.5);   // the echo tail (fb 0.5 to −60 dB) is 2.74 s
        await f.engine.prepareInstruments([echo]);
        f.engine.scheduleInstrumentVoices([{voiceId: 'x', frequencyHz: 440, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.13, dynamic: 0.3, instrument: echo,
          timing: {age: 0, projectSeconds: 0, beats: {t: [0, 10], b: [0, 20]}}}], {groupId: 'g'});
        const used = f.engine.getStatus().budgetUsed;
        const pcm = await f.render();
        const first = H.rms(pcm, 0.1, 0.13), echo1 = H.rms(pcm, 0.35, 0.38), gap = H.rms(pcm, 0.2, 0.33);
        check('fx delay: 1/2 beat at 120 bpm echoes 0.25 s later (mix 0.5: echo level = dry level ± 1 dB, silent gap)', Math.abs(H.db(echo1 / first)) < 1 && gap < 0.01 * first, {echoDb: H.db(echo1 / first), gapDb: H.db(gap / first)});
        // Firefox can dispatch the tail sources' "ended" events after startRendering() resolves: wait
        // (≤ 1 s) for the release rather than reading the budget at that instant. A leak still fails.
        for (let i = 0; i < 100 && f.engine.getStatus().budgetUsed !== 0; i++) await new Promise(r => setTimeout(r, 10));
        check('fx rack: reserved cost while live, released when its tail has ended', used > f.engine.getInstrumentInfo(echo).costPerVoice && f.engine.getStatus().budgetUsed === 0,
          {used, after: f.engine.getStatus().budgetUsed});
        const verb = make({...click, 'fx.reverb.mix': 0.4, 'fx.reverb.size': 1.2}, 'fx2');
        const r = await render(1.6, [{voiceId: 'y', frequencyHz: 440, onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.13, dynamic: 0.3, instrument: verb}]);
        const t1 = H.rms(r, 0.5, 0.6), t2 = H.rms(r, 1.1, 1.2);
        check('fx reverb: decays about 60 dB per size seconds (tail at +0.6 s about −30 dB re +0 s)', H.db(t2 / t1) < -20 && H.db(t2 / t1) > -40, H.db(t2 / t1));
        const plain = make(flat, 'fx3'), trimmed = make({...flat, 'fx.trim': 0.5}, 'fx4');
        const a = await render(0.5, [{voiceId: 'z', frequencyHz: 300, onsetAudioSeconds: 0.05, releaseAudioSeconds: 0.45, dynamic: 0.2, instrument: plain}]);
        const b = await render(0.5, [{voiceId: 'z', frequencyHz: 300, onsetAudioSeconds: 0.05, releaseAudioSeconds: 0.45, dynamic: 0.2, instrument: trimmed}]);
        check('fx trim: 0.5 is exactly −6.02 dB', Math.abs(H.db(H.rms(b, 0.1, 0.4) / H.rms(a, 0.1, 0.4)) - 20 * Math.log10(0.5)) < 0.01, H.db(H.rms(b, 0.1, 0.4) / H.rms(a, 0.1, 0.4)));
      }

      // ---- Cost: 24 voices of the default patch and of a heavy patch, offline render speed -----------
      const speed = {};
      for (const [name, over] of [['default', {}], ['heavy', {'a.unison': '4', 'b.mode': 'pm', 'filter.mode': 'lowpass', 'drive.amount': 0.4,
        'sub.level': 0.3, 'noise.level': 0.1, routes: [{source: 'lfo1', destination: 'a.position', amount: 0.3}]}]]) {
        const inst = make({...flat, ...over}), seconds = 4;
        const events = Array.from({length: 24}, (_, i) => ({voiceId: 'p' + i, frequencyHz: 110 * 2 ** (i / 12), onsetAudioSeconds: 0.01, releaseAudioSeconds: seconds - 0.2, dynamic: 0.03, instrument: inst}));
        const f = await H.offline(createXenAudioEngine, seconds);
        await f.engine.prepareInstruments([inst]);
        f.engine.scheduleInstrumentVoices(events, {groupId: 'g'});
        const t0 = performance.now();
        await f.render();
        const ms = performance.now() - t0;
        speed[name] = {realtimeFraction: +(ms / 1000 / seconds).toFixed(4), costOVE: f.engine.getInstrumentInfo(inst).costPerVoice * 24};
      }
      results.push({name: 'cost: offline render time / audio time for 24 voices (informational; real-time headroom)', ok: true, value: speed});
      return {userAgent: navigator.userAgent, results};
    }, base);
  } finally { await browser.close(); }
}

for (const engine of engines) {
  const out = await run(engine);
  console.log('xs.hybrid PCM [' + engine + '] ' + out.userAgent);
  for (const r of out.results) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name + ': ' + JSON.stringify(r.value));
  }
}
assert.equal(failed, 0, failed + ' xs.hybrid PCM check(s) failed');
console.log('xs.hybrid browser verification passed in: ' + engines.join(', '));
