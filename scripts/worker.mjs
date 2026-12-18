import assert from 'node:assert/strict';
import {parseSync,Visitor} from 'rolldown/utils';
import { build } from 'rolldown';
import { statSync } from 'node:fs';

// Flatten only for Node's isolated VM. Count original files, including every
// transitive import, before the test harness performs any tree shaking.
export async function worker(engine) {
  return scriptGraph('./.output/' + engine + '-mv3/background.js');
}

export async function scriptGraph(input) {
  const { output } = await build({
    input,
    tsconfig: false, platform: 'browser', write: false, treeshake: false,
    output: { format: 'iife' },
  });
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
    throw Error('Unexpected worker dependency');
  const bytes = chunk.moduleIds.reduce((sum, file) => sum + statSync(file).size, 0);
  return { source: chunk.code, bytes, modules: chunk.moduleIds };
}

export function injectionSizes(path,code){
  if (/^policies\/\d+\.js$/.test(path)) return [{path,name:path,bytes:Buffer.byteLength(code),policy:true}];
  const {program,errors}=parseSync(path,code);
  assert.equal(errors.length,0);
  const names=new Set();
  new Visitor({Property(n){if(n.key.name==='func') names.add(n.value.name);}}).visit(program);
  return [...names].map(name=>{
    const node=program.body.find(n=>n.type==='FunctionDeclaration' && n.id?.name===name);
    assert.ok(node,'Unresolved injection '+name);
    const source=code.slice(node.start,node.end);
    return {path,name,bytes:Buffer.byteLength(source),policy:false};
  });
}
