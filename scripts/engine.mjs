import { grant, passiveRoutes } from '../core/catalog.ts';
import { entry, measurementEntry } from './policies.mjs';
import {buildData} from './build-selection.mjs';
import {compact} from './compact.mjs';
import { build } from 'rolldown';
import { mkdir, writeFile } from 'node:fs/promises';

// Only private implementation keys. Leave the stage, hooks, snapshots,
// storage records, platform APIs and wire messages intact.
const privateKeys=/^(?:matchTimer|nativeMs|delayMs|database|validRecord|resets|links|invoke|observe|held|release|assetBase|scheduler|callers|callback|lightTime|stringSet|quiet|measure|record|fingerprint|parts|point|left)$/;

// Each MAIN function must survive executeScript serialization without a closure.
async function bundle(input, name, {items=all, minify=false, staged=false}={}) {
  const strategies=new Set(items.map(i=>i.contract.strategy));
  const adapter=name==='adapter';
  const modern=items.some(i=>i.contract.benefit);
  const pressurePlugin={name:'draft-pressure',resolveId(source,importer){
    if(source==='./adaptive.ts' && importer?.replaceAll('\\','/').endsWith('/core/engine.ts'))
      return this.resolve('./draft-pressure.ts',importer);
  }};
  const { output } = await build({
    transform: { define: {
      __HAS_SINGLE__: String(strategies.has('single-throttle')),
      __STAGED_JOURNAL__: String(staged),
      __OMIT_LEGACY__: String(adapter && !strategies.has('single-throttle')),
      __HAS_PAIRS__: String(strategies.has('paired-throttle')),
      __HAS_DEBOUNCE__: String(strategies.has('debounce')),
      __NO_POLICY__: String(!items.length),
      __IDB_ONLY__: String((staged || adapter) && items.every(i=>i.contract.storage==='indexedDB')),
    } },
    plugins:adapter?[{name:'selected-builds',load(id){
      if(id.replaceAll('\\','/').endsWith('/adapters/build-data.ts'))return buildData(items);
    }}]:modern?[pressurePlugin]:[],
    input, write: false, platform: 'browser', tsconfig: false,
    output: { format:'iife', comments:false, minify:minify || staged ? {mangleProps:{include:privateKeys}} : false, name, exports: 'default' },
  });
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
    throw Error('Expected one standalone chunk for ' + input);
  return chunk.code;
}

await mkdir('.generated', { recursive: true });
const trialBuild=process.env.SMS_DRAFT_PREVIEW==='1';
const prefix=trialBuild?'preview-':'';
const {previewGroups,packageGroups}=await import('./preview-catalog.mjs');
const privateSite = process.argv[2] === '--private-candidate' ? process.argv[3] : undefined;
const measuring = privateSite && (await import('./candidate-build.mjs')).privateRoute(privateSite);
const groups = trialBuild ? previewGroups : packageGroups();
if (measuring) {
  if (trialBuild) throw Error('Incompatible build channels');
  const origin = new URL(measuring.policy.url).origin;
  const {browser} = measuring.policy;
  const index = groups.findIndex(g => g.browser === browser && g.origin === origin);
  const group = {browser, origin, items:[measuring]};
  if (index < 0) groups.push(group);
  else groups[index] = group;
}
if(trialBuild&&!groups.length)throw Error('No eligible preview builds. Run review:policies.');
const all=groups.flatMap(g=>g.items);
const common = await bundle('core/engine.ts', 'common');
const stages = [], dispatch = [], fixtures = [];
const journal=await bundle('core/stage-journal.ts','prepare',{minify:true});
const assets=['chrome','firefox'].map(browser=>({browser,relativeDest:'journal.js',
  contents:'(()=>{'+compact(journal)+'\nreturn prepare()})()'}));
for (const browser of ['chrome','firefox']) {
  const routes=groups.filter(g=>g.browser===browser);
  const catalog=routes.flatMap(g=>g.items.map(({policy,contract})=>({
    ...policy,benefit:contract.benefit,ceiling:contract.allowedDelaysMs[1]===1000?undefined:contract.allowedDelaysMs[1],
  })));
  // Preview v3 grants already contain the reviewed route fields. Decode only
  // these build-time constants, never grants from user storage.
  const compactCatalog = trialBuild && catalog.length && catalog.every(p =>
    p.enabled && !p.experimental && grant(p).startsWith('v3:'));
  const origins=new Set(routes.map(g=>g.origin));
  for(const route of passiveRoutes) if(route.browser===browser)origins.add(route.origin);
  await writeFile('.generated/'+prefix+browser+'-origins.json',JSON.stringify([...origins]));
  await writeFile('.generated/' + prefix + browser + '-catalog.js', 'export const hasExperiment = '+catalog.some(p=>p.experimental)+';export const serviceEffects = '+catalog.some(p=>p.benefit)+';export const grant = p => p.approval;export const policies = ' +
    (compactCatalog ? JSON.stringify(catalog.map(p=>[grant(p),p.reviewed,p.benefit,p.ceiling])) +
      '.map(([approval,reviewed,benefit,ceiling])=>{const [,browser,url,,revision,scope,action,storage,risk]=JSON.parse(approval.slice(3));' +
      'return {scope,action,browser,url,enabled:true,revision,reviewed,benefit,ceiling,storage,risk,approval}})' :
    JSON.stringify(catalog.map(p => ({scope:p.scope,action:p.action,browser:p.browser,url:p.url,enabled:p.enabled,revision:p.revision,
      reviewed:p.reviewed,benefit:p.benefit,ceiling:p.ceiling,storage:p.storage,risk:p.risk,experimental:p.experimental,approval:grant(p)})))) +
    (routes.some(g=>g.items.some(i=>i.contract.route==='gemini-locale')) ?
      (catalog.some(p=>p.scope==='conversation') ? ";export {routeKey} from '../adapters/routes.ts'" :
        ";export {geminiRoute as routeKey} from '../adapters/preview-route.ts'") : catalog.some(p => p.scope === 'conversation')
      ? ";export {routeKey} from '../adapters/conversation.ts'" : ';export const routeKey = href => href'));
}
// One opt-in asset shares the scheduler. Filter route tuples before staging.
const bundles=trialBuild ? [{browser:'chrome',items:all,
  origins:groups.map(g=>g.origin)}] : groups.map(g=>({...g,origins:[g.origin]}));
for (const [i, group] of bundles.entries()) {
  const src = './.generated/'+prefix+'policy-' + i + '.ts';
  await writeFile(src, measuring && group.items[0] === measuring ? measurementEntry(measuring)
    : entry(group.items,trialBuild || group.items.every(i=>i.policy.experimental)));
  const adapter = await bundle(src, 'adapter',{items:group.items});
  const name = 'stage' + i;
  const origins = JSON.stringify(group.origins);
  const matches = group.origins.length===1 ? 'origin==='+JSON.stringify(group.origins[0]) : origins+'.includes(origin)';
  stages.push('export function ' + name + '(token) {' + adapter + ' return adapter(token); }');
  const filename='policies/'+i+'.js';
  const packed=await bundle(src,'adapter',{items:group.items,minify:true});
  const contents='(()=>{'+compact(packed)+'\nconst key=crypto.randomUUID();adapter(key);return key})()';
  assets.push({browser:group.browser,relativeDest:filename,contents});
  dispatch.push('if(import.meta.env.BROWSER==='+JSON.stringify(group.browser)+' && '+matches+
    ')return (await scripting.executeScript({target:{tabId},world:"MAIN",files:['+JSON.stringify(filename)+']}))[0]?.result??null;');
  if (group.browser === 'chrome')
    fixtures.push('if (' + origins + '.includes(location.origin)) {' + adapter + ' adapter(args[7] = crypto.randomUUID()); }');
}
for (const browser of ['chrome','firefox']) {
  const items=all.filter(i=>i.policy.browser===browser);
  const engine=await bundle('core/engine.ts','common',{items,staged:true});
  await writeFile('.generated/'+prefix+browser+'-worker.js',`
export {observePage as observe};export function observePage(...args){${engine} return common(...args)}
export async function stage(scripting,tabId,origin){${!items.length?'':dispatch.join('\n')} return null}
`);
}
await writeFile('.generated/'+prefix+'assets.json',JSON.stringify(assets));
// The review entry is deliberately outside the module graph of both packages.
const trial = await bundle('core/review.ts', 'trial');
await writeFile('.generated/review.js', `
export function review(browser, ...args) { ${common}
  ${trial}
  trial(browser, args[7] = crypto.randomUUID());
  return common(...args);
}
`);
// The composed entry is for standalone fixtures only. WXT removes it from both workers.
await writeFile('.generated/'+prefix+'observer.js', `
export function observePage(...args) { ${common}
  return common(...args);
}
${stages.join('\n')}
export async function stage(scripting, tabId, origin) {
  ${dispatch.join('\n')}
  return null;
}
export function observe(...args) { ${common}
  if (args[1] === 'start' || args[1] === 'compare') {
    ${fixtures.join('\n')}
  }
  return common(...args);
}
`);
if(!trialBuild) await writeFile('.generated/observer.d.ts', `
${groups.map((_,i) => "import './policy-" + i + ".ts';").join('\n')}
export { default as observe, default as observePage } from '../core/engine.ts';
export function stage(api: typeof browser.scripting, tabId: number, origin: string): Promise<string | null>;
`);
