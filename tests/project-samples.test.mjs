// XenCore's 25 sample projects, with XenSound's real rules for instruments, automation and mixes in force.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPitchWorkstationSession, decodePitchDocument, encodePitchDocument, hasSoundRules, projectEventIds} from 'xencore/project';
import * as project from '../src/project.mjs';
import {soundReport} from '../src/project/instruments.mjs';

const read = name => readFileSync(new URL(import.meta.resolve('xencore/samples/' + name + '.json')), 'utf8');
const samples = JSON.parse(read('index'));

test('importing the project entry point gives XenCore the rules', () => {
  assert.equal(hasSoundRules(), true);
  const wire = JSON.parse(read('studio-01-22edo-mos')), id = Object.keys(wire.sound.instruments)[0];
  wire.sound.instruments[id].values['output.level'] = -1;
  assert.throws(() => decodePitchDocument(JSON.stringify(wire)), error => error.path === '$.sound.instruments.' + id);
});

for (const {name, instruments} of samples) test(name + ' opens, plays every instrument it names, and saves back byte for byte', () => {
  const text = read(name), doc = decodePitchDocument(text);
  assert.equal(encodePitchDocument(doc), text);
  if (!instruments) return assert.equal(doc.sound, null);
  // Samples are loaded by the app; everything else must be playable with nothing lost.
  const report = soundReport(doc.sound, projectEventIds(doc.project), {assetAvailable: () => true});
  assert.deepEqual(report, {unavailableInstruments: [], missingAssets: [], inactiveLanes: [], ok: true});
  for (const id of projectEventIds(doc.project)) assert.ok(project.playableInstrument(doc.sound, id), id);
});

test('undo after a sound edit gives back the same file', () => {
  const text = read('studio-02-ji-comparison'), session = createPitchWorkstationSession(decodePitchDocument(text));
  const [id] = Object.keys(session.snapshot().value.sound.instruments);
  session.editSound(sound => project.editInstrument(sound, id, {'output.level': 0.5}), 'Quieter');
  assert.equal(session.snapshot().value.sound.instruments[id].values['output.level'], 0.5);
  session.undo();
  assert.equal(encodePitchDocument(session.snapshot().value), text);
});
