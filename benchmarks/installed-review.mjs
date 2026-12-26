import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline/promises';
import {base,hash} from '../scripts/sources.mjs';
import {previewGroups} from '../scripts/preview-catalog.mjs';
import {fingerprint} from '../scripts/policies.mjs';
import {signatureId,buildId} from '../scripts/build-selection.mjs';
import {grant} from '../core/catalog.ts';
import {indexEvidence,nextTrials,cadences,copyRun} from '../scripts/evidence.mjs';
import {report} from '../scripts/trials.mjs';
import {openPopup} from '../tests/chromium.mjs';
import {setupDraftFixture} from '../tests/draft-fixture.mjs';
import {unpackPreview} from './preview-package.mjs';
import {approve,revoke} from './consent.mjs';
import {installMeter} from './installed-meter.mjs';
import {sample,pilot,editor} from './installed-sample.mjs';

const [mode,site,option,value,...extra]=process.argv.slice(2);
class ReviewStop extends Error {}
const resume=option==='--resume';
const only=option==='--only';
assert.ok(!option || (mode==='--live' && (resume && value || only && cadences.includes(value))),
  'Use --resume <report> or --only normal|rapid|mixed');
const fixture=mode==='--fixture';
const origins={chatgpt:'https://chatgpt.com',gemini:'https://gemini.google.com'};
assert.ok(!extra.length && (fixture?!site:mode==='--live' && Object.hasOwn(origins,site) && process.stdin.isTTY),
  'Use --fixture or --live chatgpt|gemini in a terminal');
const groups=previewGroups.filter(g=>fixture||g.origin===origins[site]);
assert.equal(groups.length,fixture?2:1);
const output='.output/'+base+'-review-'+(fixture?'fixture':'live-'+site)+'.json';
if(fixture)await rm(output,{force:true});
const previous=resume?indexEvidence(JSON.parse(await readFile(value,'utf8')),groups.flatMap(g=>g.items)):null;
const destination=resume?output.replace('.json','-continued-'+Date.now()+'.json'):only?output.replace('.json','-'+value+'.json'):output;

function identify(rules,assets,chat){
  const matches=rules.filter(rule=>{
    if(chat)return [rule.scheduler,rule.draft,...rule.callers].every(f=>assets.has(f.replace(/:\d+:\d+$/,'')));
    for(const src of assets){
      if(!src.startsWith(rule.assetBase))continue;
      let h=2166136261;
      for(const c of new URL(src).pathname)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
      if(rule.callers.includes(String(h)))return true;
    }
    return false;
  });
  if(matches.length!==1)throw new ReviewStop('등록된 빌드를 하나로 확인할 수 없습니다. review:preflight로 지원 범위를 확인하세요.');
  return signatureId(matches[0]);
}

async function trial({origin,items:[binding]}){
  const chat=origin===origins.chatgpt;
  const {url,browser:engine,scope}=binding.policy;
  const selector=fixture?'div[role=textbox]':chat?'#prompt-textarea[contenteditable=true]':'.ql-editor[contenteditable=true]';
  const root=await mkdtemp(join(tmpdir(),'sms-review-'));
  const dir=join(root,'extension'),profile=join(root,'profile');
  let close,options,signature;
  try{
    const {archive,version,verify}=await unpackPreview(dir);
    const prior=previous?.get(grant(binding.policy));
    function select(buildSignature,browserVersion){
      const selection=nextTrials(binding,prior,archive,buildSignature,browserVersion);
    if(selection.expired)throw new ReviewStop('기존 측정과 환경이 다릅니다. --resume 없이 새로 측정하세요. '+selection.expired.join(', '));
    if(selection.blocked)throw new ReviewStop('실패한 시험은 이어서 채울 수 없습니다. '+selection.blocked.join(', '));
    if(!selection.runs.length)throw new ReviewStop('이미 세 입력 패턴을 모두 측정했습니다. review:matrix로 확인하세요.');
      return selection.runs;
    }
    // Reject an expired or already complete report before asking for login.
    if(prior){
      const anchor=prior.mixed??prior.normal??prior.rapid;
      select(anchor?.signature,anchor?.browserVersion);
    }
    if(fixture){
      const path=join(dir,'manifest.json');
      const manifest=JSON.parse(await readFile(path,'utf8'));
      await writeFile(path,JSON.stringify({...manifest,host_permissions:[origin+'/*']}));
    }
    const assets=new Set();
    async function visit(p){
      if(!fixture){
        assets.clear();
        await p.goto(url,{waitUntil:'domcontentloaded'});
        await editor(p,url,selector);
        const id=identify(binding.signatures,assets,chat);
        signature??=id;
        assert.equal(signature,id,'Build changed during run');
      }else if(chat)await setupDraftFixture(p,binding.signatures[0]);
      else await p.goto(url+'?hl=ko');
    }
    const action=await openPopup({after:f=>close=f},async(p,ctx,optionsUrl)=>{
      options=await ctx.newPage();
      await options.goto(optionsUrl);
      await p.bringToFront();
      if(fixture){
        await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div>'}));
      }else{
        await p.goto(url,{waitUntil:'domcontentloaded'});
        const prompt=createInterface({input:process.stdin,output:process.stdout});
        try{
          assert.ok((await prompt.question('시험 전용 계정으로 로그인하고 빈 새 채팅만 남긴 뒤 YES 입력 (초안 작성·삭제, 전송 없음) '))==='YES');
        }finally{prompt.close()}
        assert.equal(ctx.pages().length,2);
        await editor(p,url,selector);
        p.on('response',r=>{if(r.ok() && r.request().resourceType()==='script')assets.add(r.url())});
      }
      await visit(p);
    },dir,profile,fixture);
    const {page,ctx,reopen}=action;
    const names=only?[value]:select(signature,ctx.browser().version());
    const cdp=await ctx.browser().newBrowserCDPSession();
    await action.evaluatePopup('');
    assert.equal(await pilot(page),undefined);
    await approve(action,options,origin,fixture);
    await page.addInitScript(installMeter,{origin,chat});
    const runs={normal:[],rapid:[],mixed:[]};
    const count=fixture?1:5;
    let trials=0;
    async function finish(read){
      await options.bringToFront();
      await page.bringToFront();
      await revoke(reopen);
      await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.reason==='manual');
      await page.bringToFront();
      assert.ok((await read()).match,'Draft changed on revoke');
    }
    for(const [name,gaps] of Object.entries({normal:[380,380,380],rapid:[150,150,150],mixed:[380,380,150,150,323]})){
      if(!names.includes(name))continue;
      const interval=fixture?gaps:Array(4).fill(gaps).flat();
      for(let i=0;i<count;i++){
        const pair={};
        for(const active of i%2?[true,false]:[false,true]){
          assert.equal(ctx.pages().length,2);
          assert.equal(await options.evaluate(({origin,paused})=>chrome.runtime.sendMessage({type:'pause',origin,paused}),
            {origin,paused:!active}),true);
          await page.bringToFront();
          await visit(page);
          if(active)await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.targetOnly);
          if(fixture)await page.evaluate(async chat=>{
            const box=document.querySelector('div');
            if(chat){
              window.k=()=>{window.saved=write('async',box.textContent)};
              box.oninput=()=>{clearTimeout(window.timer);window.timer=caller()};
              for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
            }else{
              const save=()=>localStorage.setItem('gemini_chat_drafts_1',box.textContent);
              box.oninput=()=>{clearTimeout(window.timer);window.timer=setTimeout(save,300)};
            }
          },chat);
          const last=name===names.at(-1) && i===count-1 && active?finish:null;
          const row=await sample({page,cdp,profile,selector,url,fixture,active,interval,last});
          if(fixture){
            assert.equal(row.starts.length,row.inputs);
            // Each completed fixture save contains the same 1,700 Korean pairs
            // plus the ASCII marker and at most one character per follow-up edit.
            const minimum=1700*6+'smscheck'.length+13;
            assert.ok(row.promptBytes>=minimum*row.commits &&
              row.promptBytes<=(minimum+interval.length)*row.commits);
            if(!chat && name==='rapid')assert.equal(row.commits,1);
            if(!chat || !active)assert.equal(row.adjusted,0);
            else if(name==='rapid')assert.ok(row.adjusted>0);
          }
          if(active)trials++;
          pair[active?'adaptive':'off']=row;
          console.log(origin,name,i,active?'active':'control',row.commits,row.adjusted);
        }
        runs[name].push(pair);
      }
    }
    await visit(page);
    await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.state==='off');
    await editor(page,url,selector);
    if(!fixture)await verify();
    const runtime=fingerprint(binding);
    const build=fixture?null:buildId(runtime,signature);
    const identity={archive,version,fingerprint:runtime,build,source:fixture?'fixture':'live'};
    const meta={...identity,signature:signature??null,engine,scope,lanes:chat?2:1,execution:'isolated',
      install:fixture?'modified-fixture':'unmodified',idle:{trials,adjusted:0},
      lifecycle:{...identity,consent:true,activation:true,revoke:true,restore:true}};
    const result={approval:grant(binding.policy)};
    for(const key of cadences){
      if(names.includes(key))result[key]=report(runs[key],meta);
      else if(prior?.[key])result[key]=copyRun(prior[key]);
    }
    return result;
  }finally{
    try{await close?.()}finally{await rm(root,{recursive:true,force:true,maxRetries:5})}
  }
}
const results=[];
for(const group of groups){
  try{results.push(await trial(group))}
  catch(e){if(fixture || e instanceof ReviewStop)throw e;throw Error('Live review interrupted. No evidence saved. Check login, build, permission and blank draft.')}
}
await writeFile(destination,JSON.stringify({results,digest:hash(JSON.stringify(results))},null,2)+'\n',resume?{flag:'wx'}:{});
