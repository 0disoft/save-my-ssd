import assert from 'node:assert/strict';
import test from 'node:test';
import {unzipSync} from 'fflate';
import {previewArchive} from '../scripts/preview-archive.mjs';
import {hash} from '../scripts/sources.mjs';

test('preview identity follows file content, independent of traversal and clock', t => {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2025,0,1)});
  const a = Uint8Array.of(0,255), b = Uint8Array.of(1);
  const first = previewArchive({'policies/0.js':a,'background.js':b});
  t.mock.timers.tick(86400000);
  const second = previewArchive({'background.js':b,'policies/0.js':a});
  assert.deepEqual(first,second);
  const files = unzipSync(second.archive);
  assert.deepEqual(Object.keys(files),['background.js','policies/0.js']);
  assert.deepEqual(files['policies/0.js'],a);
  assert.equal(first.entries['background.js'],hash(b));
  assert.equal(first.sha256,hash(first.archive));
  b[0]++;
  const changed = previewArchive({'background.js':b,'policies/0.js':a});
  assert.notEqual(first.sha256,changed.sha256);
  assert.notEqual(first.entries['background.js'],changed.entries['background.js']);
  assert.equal(first.entries['policies/0.js'],changed.entries['policies/0.js']);
});
