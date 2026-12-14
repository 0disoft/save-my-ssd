import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { compact } from '../scripts/compact.mjs';

test('pooled member names preserve public keys, optional chaining, receivers and standalone injection', () => {
  const source = `"use strict";
    function inject(a) {
      "use strict";
      const b = a?.longPublicProperty;
      if (!b) return this;
      a.longPublicProperty++;
      a.longPublicProperty += b;
      return a.longPublicProperty;
    }
    const z = {func:inject};
    const obj = {longPublicProperty:2};
    obj.longPublicProperty++; obj.longPublicProperty++;
    [obj.longPublicProperty,z.func.toString()]`;
  const code = compact(source);
  assert.ok(code.length < source.length);
  const [n, fn] = runInNewContext(code);
  assert.equal(n, 4);
  const copied = runInNewContext('(' + fn + ')');
  assert.equal(copied(null), undefined);
  const obj = { longPublicProperty: 3 };
  assert.equal(copied(obj), 7);
  assert.deepEqual(obj, { longPublicProperty: 7 });
  assert.throws(() => compact('const x = {func: importedHandler}'));
  const audit = 'navigator.sendBeacon();'.repeat(6);
  assert.equal(compact(audit), audit);
});
