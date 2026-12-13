// OVE breakdown (voices vs effects racks) at a given project time for a Tidal-equivalent fixture,
// computed from the same cost functions the engine charges. Usage: XEN_REPOS=... node bench/rejection-breakdown.mjs <events> <seconds>
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {buildTidalPrism} from './fixtures/tidal-prism.mjs';
const base = pathToFileURL(join(process.env.XEN_REPOS, 'XenStudio') + '/').href;
const X = await import(base + 'packages/xen-audio/synthesis.mjs');
await X.registerReferenceTone('xs.reference-tone');
const music = await import(base + 'packages/xen-music/index.mjs');
const [N = 1651, T = 0.82] = process.argv.slice(2).map(Number);
const {doc, project} = await buildTidalPrism(base, {events: N});
const lookahead = 0.25 + 0.05;
const inst = id => { const iid = Object.entries(doc.sound.assignments ?? {}).find(([e]) => e === id)?.[1]; return doc.sound.instruments[iid ?? doc.sound.defaultInstrument]; };
const D = await import(base + 'apps/workstation/sound-document.mjs');
let voices = 0, n = 0; const racks = new Map();
for (const e of music.toAudioEvents(project)) {
  const i = D.instrumentFor(doc.sound, e.voiceId) ?? doc.sound.instruments[doc.sound.defaultInstrument];
  const tail = X.hybridTail(i.values), amp = i.values['amp.release'];
  if (e.onsetAudioSeconds <= T + lookahead && e.releaseAudioSeconds + amp > T) { voices += X.hybridCost(i.values); n++; }
  if (e.onsetAudioSeconds <= T + lookahead && e.releaseAudioSeconds + tail + 0.05 > T && X.fxCost(i.values) > 0) racks.set(i.instanceId, X.fxCost(i.values));
}
const rackSum = [...racks.values()].reduce((a, b) => a + b, 0);
console.log(JSON.stringify({events: N, atSeconds: T, liveVoices: n, voiceOVE: +voices.toFixed(2), racks: racks.size, rackOVE: +rackSum.toFixed(2), total: +(voices + rackSum).toFixed(2), rackShare: +(rackSum / (voices + rackSum)).toFixed(3)}));
