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
import {indexEvidence,installedPlan,cadences,copyRun} from '../scripts/evidence.mjs';
import {accountTrial} from './installed-accounts.mjs';
import {report,transitionProof} from '../scripts/trials.mjs';
import {openPopup} from '../tests/chromium.mjs';
import {setupDraftFixture} from '../tests/draft-fixture.mjs';
import {frozen, candidateResult} from '../scripts/candidate.mjs';
import {routeFor} from '../scripts/candidate-build.mjs';
import {unpackExtension,unpackPreview} from './preview-package.mjs';
import {approve,revoke} from './consent.mjs';
import {installMeter} from './installed-meter.mjs';
import {sample,pilot,editor} from './installed-sample.mjs';

const [mode,site,option,value,...extra]=process.argv.slice(2);
const candidate=mode==='--candidate' || mode==='--candidate-fixture';
const live=mode==='--candidate' || mode==='--live';
class ReviewStop extends Error {}
const resume=option==='--resume';
const only=option==='--only';
const accounts=resume && extra.length===1 && extra[0]==='--accounts';
async function confirm(message, token='YES'){
  const prompt=createInterface({input:process.stdin,output:process.stdout});
  try{
    if(await prompt.question(message+' 확인 후 '+token+' 입력: ')!==token)
      throw new ReviewStop('동의하지 않아 중단했습니다. 이번 시험 결과는 저장하지 않았습니다.');
  }finally{prompt.close()}
}
assert.ok((!option && !value) || (live && (resume && value || only && cadences.includes(value))),
  'Use --resume <report> [--accounts] or --only normal|rapid|mixed');
const fixture=mode==='--fixture' || mode==='--candidate-fixture';
const origins={chatgpt:'https://chatgpt.com',gemini:'https://gemini.google.com'};
assert.ok((!extra.length||accounts) && (fixture?(candidate?Object.hasOwn(origins,site):!site):live && Object.hasOwn(origins,site) && process.stdin.isTTY),
  'Use --fixture or --candidate-fixture chatgpt|gemini for local tests. For account tests, run --candidate or --live with chatgpt|gemini in an interactive terminal.');
const groups=candidate ? [{origin:origins[site],items:[routeFor(site)]}] : previewGroups.filter(g=>fixture||g.origin===origins[site]);
assert.equal(groups.length,fixture&&!candidate?2:1);
const output='.output/'+base+'-review-'+(candidate?(fixture?'candidate-fixture-':'candidate-')+site:fixture?'fixture':'live-'+site)+'.json';
if(fixture)await rm(output,{force:true});
const priorFile=resume?JSON.parse(await readFile(value,'utf8')):null;
const previous=!resume?null:candidate
  ? new Map([[grant(routeFor(site).policy),candidateResult(site,priorFile)]])
  : indexEvidence(priorFile,groups.flatMap(g=>g.items));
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

async function trial({origin,items:[binding]},progress){
  const chat=origin===origins.chatgpt;
  const {url,browser:engine,scope}=binding.policy;
  const selector=fixture?'div[role=textbox]':chat?'#prompt-textarea[contenteditable=true]':'.ql-editor[contenteditable=true]';
  const root=await mkdtemp(join(tmpdir(),'sms-review-'));
  const dir=join(root,'extension'),profile=join(root,'profile');
  let close,options,signature;
  try{
    const {archive,version,verify}=candidate ? await unpackExtension(dir,frozen(site).bytes) : await unpackPreview(dir);
    const prior=previous?.get(grant(binding.policy));
    if(accounts && !prior)throw new ReviewStop('세 입력 패턴을 통과한 같은 서비스의 원본 설치 시험이 필요합니다.');
    function select(buildSignature,browserVersion){
      const selection=installedPlan(binding,prior,archive,buildSignature,browserVersion);
      if(selection.expired)throw new ReviewStop('기존 측정과 환경이 다릅니다. 새로 측정하세요. '+selection.expired.join(', '));
      if(selection.blocked)throw new ReviewStop('승격 요건 미달. '+selection.blocked.join(', '));
      if(!selection.runs.length)throw new ReviewStop('이미 계정 시험까지 완료했습니다.');
      const input=selection.runs.filter(name=>name!=='accounts');
      if(accounts && input.length)throw new ReviewStop('먼저 입력 패턴을 완료하세요. '+input.join(', '));
      if(!accounts && !input.length)throw new ReviewStop('입력 시험 완료. 두 시험 계정과 전송 동의가 있으면 --resume <파일> --accounts로 진행하세요.');
      return input;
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
    const sources=new WeakMap();
    function checkBuild(p){
      const id=identify(binding.signatures,sources.get(p),chat);
      signature??=id;
      assert.equal(signature,id,'Build changed during run');
    }
    async function visit(p,expected=''){
      if(!fixture){
        if(!sources.has(p)){
          const assets=new Set();
          sources.set(p,assets);
          p.on('request',r=>{if(r.isNavigationRequest() && r.frame()===p.mainFrame())assets.clear()});
          p.on('response',r=>{if(r.ok() && r.request().resourceType()==='script')assets.add(r.url())});
        }
        await p.goto(url,{waitUntil:'domcontentloaded'});
        if(expected){
          await p.waitForFunction(({selector,expected})=>document.querySelector(selector)?.textContent===expected,{selector,expected});
          await p.locator(selector).focus();
        }
        await editor(p,url,selector,expected);
        checkBuild(p);
      }else if(chat)await setupDraftFixture(p,{...binding.signatures[0],nestedCaller:candidate});
      else await p.goto(url+'?hl=ko');
    }
    progress('시험 계정 로그인과 빈 새 채팅 확인');
    const action=await openPopup({after:f=>close=f},async(p,ctx,optionsUrl)=>{
      options=await ctx.newPage();
      await options.goto(optionsUrl);
      await p.bringToFront();
      if(fixture){
        await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div>'}));
      }else{
        await p.goto(url,{waitUntil:'domcontentloaded'});
        await confirm(accounts
          ? '시험 계정 A에 로그인하세요. 계정 B 전환, 임시 초안 작성·삭제 및 별도 동의 후 한 건 전송을 시험합니다.'
          : '시험 전용 계정으로 로그인하고 빈 새 채팅만 남겨 주세요. 초안 작성·삭제만 하며 전송하지 않습니다.');
        assert.equal(ctx.pages().length,2);
        await editor(p,url,selector);
      }
      await visit(p);
    },dir,profile,fixture);
    const {page,ctx,reopen}=action;
    const names=only?[value]:select(signature,ctx.browser().version());
    const cdp=await ctx.browser().newBrowserCDPSession();
    await action.evaluatePopup('');
    assert.equal(await pilot(page),undefined);
    progress('사이트 접근 허용과 자동 조정 승인');
    await approve(action,options,origin,fixture);
    if(candidate)assert.deepEqual(await options.evaluate(origin=>chrome.storage.local.get('auto:'+origin)
      .then(data=>data['auto:'+origin]?.grants),origin),[grant(binding.policy)],'Fresh stable grant required');
    const meter={origin,chat,callers:!chat?[]:fixture?(candidate?binding.signatures[0].callers:[]):binding.signatures.find(r=>signatureId(r)===signature).callers};
    if(accounts)await ctx.addInitScript(installMeter,meter);
    else await page.addInitScript(installMeter,meter);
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
    let accountResult;
    if(accounts){
      progress('두 계정 전환과 초안 복원');
      accountResult=await accountTrial({page,options,selector,url,chat,candidate,confirm,visit,checkBuild});
      await finish(async()=>({match:await page.locator(selector).evaluate(el=>el.textContent==='')}));
    }
    for(const [name,gaps] of Object.entries({normal:[380,380,380],rapid:[150,150,150],mixed:[380,380,150,150,323]})){
      if(!names.includes(name))continue;
      const interval=fixture?gaps:Array(4).fill(gaps).flat();
      for(let i=0;i<count;i++){
        const pair={};
        for(const active of i%2?[true,false]:[false,true]){
          progress(name+' '+(i+1)+'/'+count+(active?' 조정군':' 대조군'));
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
              box.oninput=()=>{
                clearTimeout(window.timer);
                window.timer=caller();
                if(typeof window.nestedCaller==='function'){
                  clearTimeout(window.otherTimer);
                  window.otherTimer=nestedCaller();
                }
              };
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
            if(chat && candidate){
              assert.equal(row.callers,3);
              assert.equal(row.drained,true);
              assert.ok(row.lateDelayMs>=5000);
              assert.deepEqual(row.firstTimers,[0,0]);
              assert.deepEqual(row.lateTimers,[0,0]);
              assert.equal(row.firstFinal,2);
              assert.equal(row.lateFinal,2);
              assert.equal(row.firstCommits,row.lateCommits);
            }
            if(!chat && name==='rapid'){
              const actual=row.starts.slice(1).map((at,i)=>at-row.starts[i]);
              assert.ok(actual.every(ms=>ms>0 && ms<binding.contract.nativeDelayMs),
                'Gemini rapid fixture missed the native deadline. Actual input gaps (ms): '+actual.join(', '));
              assert.equal(row.commits,1,'Gemini rapid fixture must save once. Actual input gaps (ms): '+actual.join(', '));
              assert.equal(row.adjusted,0);
            }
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
    progress('승인 철회 후 원래 저장 방식 복원');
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
    if(accounts){
      const transitions={...identity,route:url,engine,scope,signature,browserVersion:ctx.browser().version(),
        schema:1,install:'unmodified',accounts:2,sendConsent:true,unsupportedAdjustments:0,
        idle:accountResult.idle,lifecycle:{consent:true,activation:true,revoke:true,restore:true},...accountResult.cases};
      assert.ok(transitionProof(transitions,result.mixed,url,binding.channel));
      result.transitions=transitions;
    }
    return result;
  }finally{
    try{await close?.()}finally{await rm(root,{recursive:true,force:true,maxRetries:5})}
  }
}
const results=[];
for(const group of groups){
  const setup=candidate?'비공개 후보 ZIP 확인':'시험판 ZIP 확인';
  let phase=setup;
  try{results.push(await trial(group,label=>{phase=label}))}
  catch(e){
    if(fixture || e instanceof ReviewStop)throw e;
    if(phase===setup)throw new ReviewStop(site+' · '+setup+' 실패. '+
      (candidate?'npm run freeze:candidate -- '+site:'npm run build:preview')+' 실행 후 같은 ZIP의 측정 파일인지 확인하세요.');
    throw new ReviewStop(site+' · '+phase+' 단계에서 중단했습니다. 새 결과는 저장하지 않았습니다. 시험 탭과 초안 상태를 확인하세요.');
  }
}
const payload=JSON.stringify({results,digest:hash(JSON.stringify(results))},null,2)+'\n';
let file=destination;
try{await writeFile(file,payload,{flag:'wx'})}
catch(e){
  if(fixture || e.code!=='EEXIST')throw e;
  file=destination.replace('.json','-'+Date.now()+'.json');
  await writeFile(file,payload,{flag:'wx'});
}
console.log('Review report',file);
