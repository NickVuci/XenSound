// Deterministic "Tidal Prism"-equivalent stress project, built with XenStudio's own document modules.
// The original Tidal Prism file was not available to this audit; this generator reproduces its stated
// characteristics (12 tracks, 128 beats, 80–156 bpm linear-BPM ramps, JI + several EDOs + 13edt + MOS,
// concurrent grids 3 4 5 7 11 13 17 19, continuous pitch contours, every hybrid preset used).
//
//   const {doc, project, stats} = await buildTidalPrism(baseUrlOfXenStudioCheckout, {events: 1651})
//
// Options: events (exact count), beats (128), effects ('original' | 'off'), maxRelease (seconds or null),
// presets (number of distinct presets to cycle, default all), tuning ('mixed' | '12edo'), curves (true),
// tempo ('ramps' | 'constant'), grids ('xen' | 'four').
export async function buildTidalPrism(base, opts = {}) {
  const {events: N = 1651, beats = 128, effects = 'original', maxRelease = null, presets: P = null,
    tuning = 'mixed', curves = true, tempo = 'ramps', grids = 'xen', seed = 1} = opts;
  const music = await import(base + 'packages/xen-music/index.mjs');
  const rhythm = await import(base + 'packages/xen-rhythm/index.mjs');
  const {instantiate, editInstance} = await import(base + 'packages/xen-audio/instruments.mjs');
  const X = await import(base + 'packages/xen-audio/synthesis.mjs');
  const D = await import(base + 'apps/workstation/sound-document.mjs');

  // xorshift32, deterministic across hosts.
  let s = (seed * 2654435761) >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };

  const cents = hz => 1200 * Math.log2(hz);
  const edo = (n, period = 2) => k => period ** (k / n);
  const ji = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8, 7 / 4, 11 / 8, 13 / 8];
  const mos22 = [0, 3, 6, 9, 13, 16, 19];               // 5L 2s in 22edo (steps 3 3 3 4 3 3 3)
  const systems = tuning === '12edo' ? Array(12).fill(k => edo(12)(k)) : [
    k => ji[((k % ji.length) + ji.length) % ji.length] * 2 ** Math.floor(k / ji.length),   // 7/11/13-limit JI
    edo(12), edo(22), edo(31), edo(13, 3),               // 13edt (tritave)
    k => edo(22)(mos22[((k % 7) + 7) % 7] + 22 * Math.floor(k / 7)),
    edo(17), edo(19), edo(41), edo(53), edo(72), edo(8, 3 / 2)];   // last: 8 equal divisions of 3/2 (non-octave)
  const subs = grids === 'four' ? Array(12).fill(4) : [3, 4, 5, 7, 11, 13, 17, 19, 3, 5, 7, 4];
  const roots = [110, 220, 165, 330, 98, 147, 196, 262, 82.5, 123, 440, 185];

  // Candidate onsets on every track's grid; pick exactly N by deterministic random priority.
  const cand = [];
  for (let t = 0; t < 12; t++) for (let k = 0; k < beats * subs[t]; k++) cand.push({t, k, r: rnd()});
  if (N > cand.length) throw new RangeError('At most ' + cand.length + ' events for ' + beats + ' beats.');
  cand.sort((a, b) => a.r - b.r);
  const picked = cand.slice(0, N).sort((a, b) => a.t - b.t || a.k - b.k);

  const bank = X.HYBRID_PRESETS.slice(0, P ?? X.HYBRID_PRESETS.length);
  const evs = [], owner = new Map();
  picked.forEach(({t, k}, i) => {
    const sub = subs[t], steps = 1 + Math.floor(rnd() * 4), dur = Math.min(steps, beats * sub - k);
    const degree = Math.floor(rnd() * 15) - 4, hz = roots[t] * systems[t](degree);
    const id = 'e' + i;
    let pitchCurve = [{offsetBeats: '0/1', pitch: cents(hz)}];
    if (curves && rnd() < 0.3) {   // continuous contour: glide to a neighbouring degree and back
      const to = roots[t] * systems[t](degree + (rnd() < 0.5 ? 1 : -2));
      pitchCurve = [{offsetBeats: '0/1', pitch: cents(hz)}, {offsetBeats: `${dur}/${2 * sub}`, pitch: cents(to)},
        {offsetBeats: `${dur}/${sub}`, pitch: cents(hz * 1.0005)}];
    }
    evs.push(music.createBeatEvent({anchor: 'beats', id, startBeat: `${k}/${sub}`, durationBeats: `${dur}/${sub}`,
      amplitude: 0.06 + 0.06 * rnd(), pitchCurve}));
    owner.set(id, {track: t, preset: bank[(t * 7 + Math.floor(k / sub)) % bank.length]});
  });

  const points = tempo === 'constant' ? [{beat: '0/1', bpm: '120/1', interpolation: 'step'}] :
    Array.from({length: Math.floor(beats / 16) + 1}, (_, i) => ({beat: `${i * 16}/1`, bpm: i % 2 ? '156/1' : '80/1',
      interpolation: i === Math.floor(beats / 16) ? 'step' : 'linear-bpm'}));
  const tempoMap = rhythm.createTempoMap({startSeconds: '0/1', points});
  const anchored = music.createAnchoredProject({tempoMap, events: evs});
  const project = music.realizeAnchoredProject(anchored);

  // One instrument instance per preset used; effects/release edits model the "reduced" run.
  const used = [...new Set([...owner.values()].map(o => o.preset))];
  let sound = D.emptySound();
  const instanceOf = new Map();
  used.forEach((preset, i) => {
    let inst = instantiate(preset, {instanceId: 'i' + i});
    const changes = {};
    if (effects === 'off') Object.assign(changes, {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.delay.mix': 0, 'fx.reverb.mix': 0});
    if (maxRelease !== null && inst.values['amp.release'] > maxRelease) changes['amp.release'] = maxRelease;
    if (Object.keys(changes).length) inst = editInstance(inst, changes);
    sound = D.addInstrument(sound, inst);
    instanceOf.set(preset, inst.instanceId);
  });
  sound = D.setDefaultInstrument(sound, 'i0');
  // The sample preset needs its asset manifest in the project (as a saved project carries it).
  const tone = X.getSampleAsset('xs.reference-tone');
  if (tone) sound = D.addAssetManifest(sound, tone.manifest);
  const byInstance = new Map();
  for (const [id, o] of owner) { const iid = instanceOf.get(o.preset); byInstance.set(iid, [...(byInstance.get(iid) ?? []), id]); }
  for (const [iid, ids] of byInstance) sound = D.assignInstrument(sound, ids, iid);
  const tracks = Array.from({length: 12}, (_, t) => ({id: 't' + (t + 1), events: [...owner].filter(([, o]) => o.track === t).map(([id]) => id)}));
  const duration = Math.max(...project.events.map(e => e.start + e.duration));
  return {doc: {project: anchored, sound, tracks}, project,
    stats: {events: project.events.length, instruments: used.length, beats, seconds: duration, tracks: 12, subdivisions: subs, tuning, effects, maxRelease}};
}
