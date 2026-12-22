import assert from 'node:assert/strict';
import {base,hash,pkg} from '../scripts/sources.mjs';
import {unzipSync} from 'fflate';
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

export async function unpackPreview(dir) {
  const meta=JSON.parse(await readFile('.output/'+base+'-preview.json','utf8'));
  const archive=await readFile('.output/'+base+'-draft-preview.zip');
  assert.equal(hash(archive),meta.sha256);
  return unpackExtension(dir,archive);
}

export async function unpackExtension(dir,archive) {
  const seen=new Set();
  const files=unzipSync(archive,{filter:({name})=>{
    assert.match(name,/^[\w.-]+(?:\/[\w.-]+)*$/);
    assert.ok(!name.split('/').some(p=>p==='..'||p==='.')&&!seen.has(name.toLowerCase()));
    seen.add(name.toLowerCase());
    return true;
  }});
  const manifest=JSON.parse(Buffer.from(files['manifest.json']).toString());
  assert.equal(manifest.version,pkg.version);
  assert.equal(manifest.host_permissions,undefined);
  for(const [path,data] of Object.entries(files)){
    await mkdir(join(dir,path,'..'),{recursive:true});
    await writeFile(join(dir,path),data,{flag:'wx'});
  }
  async function verify(){
    const names=(await readdir(dir,{recursive:true,withFileTypes:true})).filter(f=>!f.isDirectory());
    assert.equal(names.length,Object.keys(files).length);
    for(const [path,data] of Object.entries(files))
      assert.equal(hash(await readFile(join(dir,path))),hash(data),path);
  }
  await verify();
  return {archive:hash(archive),version:manifest.version,verify};
}
