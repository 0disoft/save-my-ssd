// Candidate discovery only. Never install a new rule or fetch account data.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline/promises';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openFirefox } from '../tests/firefox.mjs';
import { geckoCatalog } from '../core/catalog.ts';
import { base, pkg } from '../scripts/sources.mjs';
import { fingerprint } from '../scripts/policies.mjs';
import { archive } from '../scripts/review-matrix.mjs';
import { signatureId, buildId } from '../scripts/build-selection.mjs';
import { geminiRoute } from '../adapters/preview-route.ts';
import { installMeter } from './installed-meter.mjs';
import { frozen } from '../scripts/candidate.mjs';
import { captureStatus, geckoRule } from '../scripts/gecko-proof.mjs';
import { geckoProbe } from './gecko-guest.mjs';

const args=process.argv.slice(2);
const candidate=args.at(-1)==='--candidate';
if(candidate)args.pop();
const interactive=args.length===1 && args[0]==='--account';
assert.ok(!candidate && !args.length || interactive && process.stdin.isTTY,'Use --account in an interactive terminal');
const binding=geckoCatalog.bindings.find(b=>b.factory==='createGeckoGemini');
const url=binding.policy.url;
const measured=candidate?frozen('firefox-gemini'):null;
const zip=measured?.meta.archive??archive('firefox');
assert.ok(zip);
const report={source:interactive?'attended':'guest',eligible:false,engine:'firefox',
  version:pkg.version,archive:zip,route:url,fingerprint:fingerprint(binding),signatures:[]};
const exe=process.env.FIREFOX_BIN || (process.platform==='win32'?
  join(process.env.ProgramFiles,'Mozilla Firefox','firefox.exe'):'/usr/bin/firefox');
let close;
async function collect(){
  const browser=await openFirefox({after:f=>close=f,diagnostic:v=>report.browserVersion=v.slice(8)},
    true,measured?.file,exe,undefined,{interactive});
  const {send,navigate,evaluate,run}=browser;
  assert.equal(await run('browser.runtime.getManifest().version'),pkg.version);
  assert.equal(await run('browser.permissions.getAll().then(p=>p.origins.length)'),0);
  const {context}=await send('browsingContext.create',{type:'tab'});
  const read=expr=>evaluate(context,expr);
  await navigate(context,url);
  if(interactive){
    const input=createInterface({input:process.stdin,output:process.stdout});
    try{
      if(await input.question('시험 계정으로 로그인하고 빈 Gemini 새 채팅에서 임시 입력·삭제를 허용하려면 YES 입력 (전송 없음) ')!=='YES')
        return 'cancelled';
      report.accountConfirmed=true;
    }finally{input.close()}
  }
  const box='document.querySelector(".ql-editor[contenteditable=true]")';
  for(let i=0;i<50 && !await read('!!'+box);i++)await sleep(200);
  if(geminiRoute(await read('location.href'))!==url || !await read('!!'+box))return 'unavailable';
  const exact=t=>read('('+box+'?.textContent==='+JSON.stringify(t)+' && '+box+'===document.activeElement)');
  await read(box+'.focus();true');
  if(!await exact(''))return 'not-blank';
  await read('('+installMeter+')('+JSON.stringify({origin:new URL(url).origin,chat:false})+');true');
  await read('('+geckoProbe+')(false);true');
  const prefix='sms'+Date.now();
  await read('smsTrial.start('+JSON.stringify(prefix)+');true');
  let text='';
  try{
    for(const part of [prefix,'a','b','c']){
      if(geminiRoute(await read('location.href'))!==url || !await exact(text))return 'editor-changed';
      await send('input.performActions',{context,actions:[{type:'key',id:'probe',
        actions:[...part].flatMap(value=>[{type:'keyDown',value},{type:'keyUp',value}])}]});
      text+=part;
      await sleep(380);
    }
    const sample=async()=>JSON.parse(await read('smsTrial.sample('+JSON.stringify(text)+').then(JSON.stringify)'));
    const first=await sample();
    const start=performance.now();
    await sleep(3100);
    const late=await sample();
    report.lateDelayMs=Math.floor(performance.now()-start);
    report.commits=first.commits;
    report.lateCommits=late.commits;
    const rules=JSON.parse(await read('JSON.stringify(geckoResult().rules)'));
    for(const rule of rules){
      assert.equal(rule.assetBase,'https://gemini.gstatic.com/');
      assert.ok([rule.scheduler,rule.update,rule.draft].every(v=>/^[\w.$<>]*:\d+:\d+$/.test(v)));
      assert.ok(rule.callers.length===1 && /^\d+$/.test(rule.callers[0]));
      assert.match(rule.callback,/^\(\)=>\{(?:[\w$]+\.[\w$]+=void 0;)?[\w$]+\([\w$,]+\)\}$/);
      const {assetBase,scheduler,update,draft,callers,callback}=rule;
      const safe={assetBase,scheduler,update,draft,callers,callback};
      if(!geckoRule(safe))return 'unverified-rule';
      const signature=signatureId(safe);
      report.signatures.push({signature,build:buildId(report.fingerprint,signature),rule:safe});
    }
    if(![first,late].every(s=>s.match===true && s.pending===0 && s.failures===0 &&
      Number.isSafeInteger(s.commits) && s.commits>1) || first.commits!==late.commits)return 'insufficient';
    if(!interactive)return 'guest-only';
    return rules.length===1?'needs-independent-review':'unresolved-build';
  }finally{
    if(text && geminiRoute(await read('location.href'))===url && await exact(text)){
      await read('(()=>{const r=document.createRange();r.selectNodeContents('+box+');const s=getSelection();s.removeAllRanges();s.addRange(r);return document.execCommand("delete")})()');
      await sleep(1200);
      assert.ok(await exact(''));
      report.removed=await read('smsTrial.restored('+JSON.stringify(prefix)+',null)');
      assert.equal(report.removed,true);
    }
  }
}
try{
  const outcome=await collect().catch(()=> 'interrupted');
  report.status=captureStatus(outcome,report.removed);
  assert.equal(candidate?frozen('firefox-gemini').meta.archive:archive('firefox'),zip);
  const path='.output/'+base+'-gecko-build-'+report.source+'-'+Date.now()+'.json';
  await writeFile(path,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(path,report.status);
  if(report.status==='interrupted' || (interactive && report.status!=='needs-independent-review')){
    const reason={
      cancelled:'동의하지 않아 입력을 시작하지 않았습니다.',
      unavailable:'Gemini 새 채팅의 입력창을 찾지 못했습니다.',
      'not-blank':'입력창이 비어 있지 않아 중단했습니다.',
      'editor-changed':'입력창이나 대화가 바뀌어 중단했습니다.',
      'cleanup-unconfirmed':'시험 초안 삭제를 확인할 수 없습니다.',
      'unverified-rule':'독립된 Firefox 호출 규칙을 확인할 수 없습니다.',
      'unresolved-build':'호출 규칙을 하나로 특정하지 못했습니다.',
      insufficient:'저장 완료 횟수 또는 첫 조회와 지연 조회의 일치 조건을 충족하지 못했습니다.',
    }[report.status] ?? 'Firefox 측정이 중단됐습니다.';
    console.error(reason,report.accountConfirmed && report.removed!==true ?
      '시험 계정에 임시 초안이 남아 있는지 확인하세요.' : '');
    process.exitCode=1;
  }
}finally{await close?.()}
