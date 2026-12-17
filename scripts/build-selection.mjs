import {hash} from './sources.mjs';
import {chatRows,geminiRules} from '../adapters/build-data.ts';
import {liveRules} from '../adapters/live-chat.ts';

export const signatureId=rule=>hash(JSON.stringify(rule));
export const buildId=(runtime,signature)=>hash(JSON.stringify(['build-v1',runtime,signature]));
const day=s=>typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;

// Expiry is exclusive, in UTC. Preview pins are never production approvals.
export function buildState(runtime,signature,row,today=new Date().toISOString().slice(0,10)){
  if(!row)return 'unreviewed';
  if(row.status==='retired')return 'retired';
  if(!['preview','approved'].includes(row.status)||row.signature!==signature||
    !day(today)||!day(row.date)||row.date>today||
    (row.expires!==null&&(!day(row.expires)||row.expires<=row.date)))return 'invalid';
  if(row.expires && row.expires<=today)return 'expired';
  if(row.build!==buildId(runtime,signature))return 'runtime-changed';
  return row.status;
}

export function inventoryFor(binding,runtime,rows,today){
  const ids=binding.signatures.map(signatureId);
  if(new Set(ids).size!==ids.length)throw Error('Duplicate build signature');
  return ids.map((signature,i)=>{
    const matches=rows.filter(r=>r?.signature===signature);
    if(matches.length>1)throw Error('Duplicate build decision');
    const row=matches[0];
    return {signature,build:buildId(runtime,signature),rule:binding.signatures[i],
      date:row?.date??null,expires:row?.expires??null,status:buildState(runtime,signature,row,today)};
  });
}

// Serialize only exact rows selected by the planner. The adapter reconstructs
// frame positions locally. No decision metadata or remote rule is executable.
export function buildData(items){
  const ids=new Set(items.flatMap(i=>i.signatures.map(signatureId)));
  const selected=rules=>rules.map((r,i)=>ids.has(signatureId(r))?i:-1).filter(i=>i>=0);
  const chat=selected(liveRules).map(i=>chatRows[i]);
  const gemini=selected(geminiRules).map(i=>geminiRules[i]);
  // Rolldown renames private members. Emit the same identifier keys as
  // TypeScript rather than quoted JSON keys, which retain their spelling.
  const objects=gemini.map(r=>'{'+['assetBase','scheduler','update','draft','callers','callback']
    .map(key=>key+':'+JSON.stringify(r[key])).join(',')+'}');
  return 'export const chatRows='+JSON.stringify(chat)+
    ',geminiRules=['+objects.join(',')+'],geminiRule=geminiRules[0];';
}
