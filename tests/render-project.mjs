// XenCore projects played and rendered in real browsers through the public entry point (project.mjs):
//   transport  a mixed window (an instrument and the basic oscillator) equals scheduling it directly; a
//              compressor and the dry path stay aligned; Stop cuts effect tails; over budget, nothing starts
//   samples    each of XenCore's sample projects with instruments plays through XenCore's transport at the
//              app's budget, audibly and below the limiter's ceiling
//   WAV        renderSong() starts on time, has the right length, follows the track mix, plays recordings
//              beside the notes, and gives the pitch the project says
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). PLAYWRIGHT_CHANNEL=chrome uses an
// installed Chrome instead of Playwright's Chromium.
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
let failed = 0;

async function run(engine) {
  const channel = engine === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL : undefined;
  const browser = await playwright[engine].launch({headless: true, ...(channel ? {channel} : {})});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(0);
    const base = await servePackage(page);
    return await page.evaluate(async base => {
      const {createXenAudioEngine} = await import(base + 'src/engine.mjs');
      const {createOfflineRender} = await import(base + 'src/offline.mjs');
      const {instantiate, getPreset} = await import(base + 'src/instruments.mjs');
      const {bankEntry, validateMix} = await import(base + 'src/synthesis.mjs');
      const {soundPlayback, renderSong, createTrackMix} = await import(base + 'src/project.mjs');
      const {hzToPitch} = await import('xencore');
      const music = await import('xencore/music');
      const {createXenTransport} = await import('xencore/transport');
      const {createPitchDocument, decodePitchDocument, emptySound} = await import('xencore/project');
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const SR = 48000;
      const offline = async (seconds, {clock, ...engineOptions} = {}) => {
        const r = await createOfflineRender({seconds, channels: 1, clock, engineOptions});
        return {engine: r.engine, async render() { return (await r.render()).channels[0]; }};
      };
      const peak = pcm => pcm.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
      const sine = instantiate(getPreset('xs.reference-sine'), {instanceId: 'sine'});
      const pad = instantiate(bankEntry('xs.soft-sine').preset, {instanceId: 'pad'});

      // ---- Transport ----
      {
        const note = (id, start = 0) => music.createNote({id, start, duration: .18, pitch: hzToPitch(220), amplitude: .12});
        const project = music.createProject([note('pad'), note('plain', .01)]);
        const failures = [];
        const run = (engine, sound) => createXenTransport({audio: engine,
          prepareRun: soundPlayback(engine, () => ({sound, project: {tempoMap: null}})),
          setTimer: () => 1, clearTimer() {}, onChange: info => { if (info.error) failures.push(info.error.message); }});
        const mixed = await offline(.8), direct = await offline(.8);
        const started = await run(mixed.engine, {...emptySound(), instruments: {pad}, events: {pad: {instrument: 'pad'}}}).play(project);
        const [voice, plain] = music.toAudioEvents(project, {audioStartSeconds: .05});
        await direct.engine.prepareInstruments([pad]);   // a hybrid patch: worklets load before scheduling
        direct.engine.scheduleFrequencyVoices([plain], {groupId: 'plain'});
        direct.engine.scheduleInstrumentVoices([{...voice, instrument: pad, dynamic: voice.gain}], {groupId: 'pad'});
        const a = await mixed.render(), b = await direct.render();
        check('a mixed window through the transport equals direct scheduling', started && peak(a) > 1e-3 && a.every((v, i) => v === b[i]), {started, peak: peak(a), failures});

        const busRender = async compressed => {
          const fixture = await offline(.45);
          await run(fixture.engine, {...emptySound(), defaultInstrument: 'sine', instruments: {sine}, routing: compressed ? {sine: 'compressed'} : {},
            mix: validateMix({buses: [{busId: 'compressed', inserts: [{type: 'compressor', threshold: 0, ratio: 1}]}]})}).play(music.createProject([note('note')]));
          return fixture.render();
        };
        const first = pcm => pcm.findIndex(v => Math.abs(v) > 1e-5);
        const dry = first(await busRender(false)), wet = first(await busRender(true));
        check('a compressor bus and the dry path start within one sample', dry > 0 && Math.abs(dry - wet) <= 1, {dry, wet});

        let clock = 0;
        const feedback = await offline(1, {clock: () => clock});
        const stopped = run(feedback.engine, {...emptySound(), defaultInstrument: 'sine', instruments: {sine}, routing: {sine: 'echo'},
          mix: validateMix({buses: [{busId: 'echo', inserts: [{type: 'delay', time: .1, feedback: .8, mix: 1}]}]})});
        await stopped.play(music.createProject([note('note')]));
        clock = .32;
        stopped.stop();
        const echo = await feedback.render();
        check('Stop cuts an effect tail that was still sounding', peak(echo.subarray(.3 * SR, .32 * SR)) > 1e-5 && peak(echo.subarray(.4 * SR)) <= 1e-7,
          {before: peak(echo.subarray(.3 * SR, .32 * SR)), after: peak(echo.subarray(.4 * SR))});

        const limit = await offline(.4, {budget: 2});
        const release = limit.engine.reserveAudioCost(1);
        let refusal = null;
        try { limit.engine.scheduleVoiceWindow([plain], [{...voice, instrument: sine, dynamic: .12}], {groupId: 'limit'}); } catch (error) { refusal = error.message; }
        check('a window over the budget is refused whole', /needs 3 OVE/.test(refusal ?? '') && limit.engine.getStatus().activeVoices === 0, refusal);
        release();
      }

      // ---- XenCore's sample projects ----
      const sample = async name => decodePitchDocument(await (await fetch('/node_modules/xencore/packages/xen-project/samples/' + name + '.json')).text());
      const index = await (await fetch('/node_modules/xencore/packages/xen-project/samples/index.json')).json();
      for (const {name} of index.filter(entry => entry.instruments)) {
        const doc = await sample(name);
        let clock = 0, failure = null, tick;
        const fixture = await offline(1.25, {budget: 512, clock: () => clock});
        const transport = createXenTransport({audio: fixture.engine, prepareRun: soundPlayback(fixture.engine, () => doc), lookaheadSeconds: .3,
          onChange: info => { if (info.error) failure = info.error.message; },
          setTimer: fn => { tick = fn; return 1; }, clearTimer: () => { tick = null; }});
        const started = await transport.play(music.realizePitchContourProject(doc.project));
        for (let step = 1; step <= 10; step++) { clock = step / 10; tick?.(); }
        const pcm = await fixture.render(), scheduled = transport.snapshot().statistics.scheduled;
        check('plays ' + name, started && !failure && scheduled > 0 && peak(pcm) > 1e-5 && peak(pcm) <= Math.fround(.95), failure ?? {peak: +peak(pcm).toFixed(4), scheduled});
        transport.dispose();
      }

      // ---- WAV ----
      const read = wav => {
        const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength), frames = (wav.byteLength - 44) / 4;
        const text = (i, n) => new TextDecoder().decode(wav.subarray(i, i + n));
        const left = new Float32Array(frames), right = new Float32Array(frames);
        for (let i = 0; i < frames; i++) { left[i] = view.getInt16(44 + 4 * i, true) / 32767; right[i] = view.getInt16(46 + 4 * i, true) / 32767; }
        return {left, right, frames, format: text(0, 4) + text(8, 4), rate: view.getUint32(24, true)};
      };
      /** Mean frequency from the zero crossings in [from, to] seconds. */
      const frequency = (pcm, from, to) => {
        const at = [];
        for (let i = Math.floor(from * SR) + 1; i < to * SR; i++) if (pcm[i - 1] <= 0 && pcm[i] > 0) at.push((i - 1 - pcm[i - 1] / (pcm[i] - pcm[i - 1])) / SR);
        return (at.length - 1) / (at.at(-1) - at[0]);
      };
      const tone = (id, start, duration, hz) => music.createSecondsEvent({id, start, duration, amplitude: .2, pitchCurve: [{offsetSeconds: 0, pitch: hzToPitch(hz)}]});
      const document = (events, extra = {}) => createPitchDocument({project: music.createPitchContourProject({events}), ...extra});
      {
        const {left, frames, format, rate} = read(await renderSong(document([tone('a', .25, 1, 311.7)])));
        const start = left.findIndex(v => Math.abs(v) > 1e-3) / SR, hz = frequency(left, .4, 1.1);
        check('a WAV starts on time, ends after its last note, and has the pitch of the project', format === 'RIFFWAVE' && rate === SR &&
          Math.abs(start - .25) < .003 && frames / SR >= 1.25 && frames / SR < 1.4 && Math.abs(1200 * Math.log2(hz / 311.7)) < .2,
          {start: +start.toFixed(5), seconds: +(frames / SR).toFixed(3), hz: +hz.toFixed(3)});
      }
      {
        const doc = document([tone('low', 0, .5, 200), tone('high', 1, .5, 900)], {tracks: [{id: 't1', name: 'One'}, {id: 't2', name: 'Two', events: ['high']}]});
        const mix = createTrackMix();
        mix.set('t2', {muted: true});
        const {left} = read(await renderSong(doc, {trackMix: mix.snapshot()}));
        const heard = peak(left.subarray(.1 * SR, .4 * SR)), muted = peak(left.subarray(1.05 * SR));
        check('a WAV follows the track mix', heard > .05 && muted === 0, {heard: +heard.toFixed(4), muted});
      }
      {
        // A recording: a 500 Hz tone from 1 s to 1.5 s, played by the app into the mix input it is given.
        const media = {end: 1.5, start({context, node}, at) {
          const buffer = context.createBuffer(1, SR / 2, SR), data = buffer.getChannelData(0);
          for (let i = 0; i < data.length; i++) data[i] = .25 * Math.sin(2 * Math.PI * 500 * i / SR);
          const source = context.createBufferSource();
          source.buffer = buffer; source.connect(node); source.start(at + 1);
        }};
        const {left, frames} = read(await renderSong(document([tone('a', 0, .5, 311.7)]), {media}));
        const hz = frequency(left, 1.05, 1.45);
        check('a WAV includes recordings beside the notes', frames / SR >= 1.5 && Math.abs(hz - 500) < .5 && peak(left.subarray(.8 * SR, .95 * SR)) === 0,
          {seconds: +(frames / SR).toFixed(3), hz: +hz.toFixed(3)});
      }
      {
        const doc = await sample('studio-03-13edt-glides');
        const {left, right, frames} = read(await renderSong(doc)), end = music.projectDuration(music.realizePitchContourProject(doc.project));
        check('a WAV of a sample project is audible, stereo and whole', peak(left) > .01 && peak(right) > .01 && frames / SR >= end, {seconds: +(frames / SR).toFixed(2), end: +end.toFixed(2), peak: +peak(left).toFixed(3)});
        const none = await renderSong(document([])).catch(error => error.message);
        check('an empty project has nothing to export', /before exporting/.test(none), none);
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
if (failed) { console.error(failed + ' project check(s) failed.'); process.exit(1); }
console.log('Project playback and rendering passed in: ' + engines.join(', '));
