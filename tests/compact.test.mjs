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
  const repeated = 'function job(){return ["onlyInJob","onlyInJob","onlyInJob","onlyInJob"]}({func:job}).func.toString()';
  const standalone = runInNewContext(compact(repeated));
  assert.equal(standalone.split('onlyInJob').length,2);
  assert.deepEqual([...runInNewContext('(' + standalone + ')()')],Array(4).fill('onlyInJob'));
  const keys = 'const x={"nameLong":1,"valueLong":2};[x.nameLong,x.nameLong,x.nameLong,x.nameLong,"nameLong"]';
  assert.deepEqual([...runInNewContext(compact(keys))],[1,1,1,1,'nameLong']);
});

test('pooled field names preserve destructuring, getters, shorthand and prototype semantics', () => {
  const src = `const prototypeName = 2, base = {inherited:3};
    const row = {__proto__:base, prototypeName, get testGetter(){return 4}};
    const {prototypeName: n} = row;
    [n,row.inherited,row.testGetter,${Array(9).fill('({prototypeName:5}).prototypeName').join(',')}]`;
  const output = compact(src);
  assert.ok(output.length < src.length);
  assert.deepEqual([...runInNewContext(output)],[...runInNewContext(src)]);
});

test('build uses parsed template order and only converts static call arguments',async()=>{
  const {labels,compileLabels}=await import('../scripts/labels.mjs');
  const map=labels('<button id="run"></button><template id="labels"><span data-en="Y" id="text-yes" data-ko="예"></span></template>');
  assert.deepEqual(map,{keys:['yes'],ids:['run','labels']});
  assert.equal(compileLabels('id("run");labelText( "yes", n);labelText(name)',map),'id(0);labelText( 0, n);labelText(name)');
  assert.throws(()=>compileLabels("id('missing')",map));
});

test('packed keys preserve shorthand default values and independent copies',()=>{
  const code = 'const {longFieldName=7}={};const item={longFieldName};['+
    Array(9).fill('item.longFieldName').join(',')+']';
  assert.deepEqual([...runInNewContext(compact(code))],Array(9).fill(7));
});
