// A failing worklet voice is reported through onError, never left to play silence unnoticed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {watchWorkletNode} from '../xensound/worklets.mjs';

test('worklet voice failures reach reportError: processor exceptions and posted errors', () => {
  const reported = [];
  const node = {port: {}};
  watchWorkletNode(node, {reportError: e => reported.push(e.message)}, 'hybrid voice');
  node.onprocessorerror({});
  node.port.onmessage({data: {error: 'table missing'}});
  node.port.onmessage({data: {stored: 'x'}});   // ordinary messages are not errors
  assert.deepEqual(reported, ['XenSound hybrid voice failed: the audio processor stopped with an error',
    'XenSound hybrid voice failed: table missing']);
});

test('every worklet voice engine watches its nodes', async () => {
  const {readFile} = await import('node:fs/promises');
  for (const file of ['../xensound/hybrid/engine.mjs', '../xensound/engines/additive.mjs', '../xensound/engines/operators.mjs', '../xensound/engines/sample.mjs']) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const created = (source.match(/new AudioWorkletNode\(/g) ?? []).length, watched = (source.match(/watchWorkletNode\(node/g) ?? []).length;
    assert.ok(created > 0 && watched === created, file + ': ' + created + ' nodes, ' + watched + ' watched');
  }
});
