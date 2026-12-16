import { bindings, grant } from '../core/catalog.ts';
import { entry, plan } from './policies.mjs';
import {compact} from './compact.mjs';
import { build } from 'rolldown';
import { mkdir, writeFile } from 'node:fs/promises';

// Each MAIN function must survive executeScript serialization without a closure.
async function bundle(input, name, passive = false, minify = false) {
  const { output } = await build({
    transform: { define: { __DRAFT_TRIAL__:String(trialBuild), __NO_POLICY__: String(passive), __IDB_ONLY__: String(input.includes('/policy-') && !trialBuild && groups.every(g=>g.items.every(i=>i.contract.storage==='indexedDB'))) } },
    input, write: false, platform: 'browser', tsconfig: false,
    output: { format: 'iife', minify, name, exports: 'default' },
  });
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
    throw Error('Expected one standalone chunk for ' + input);
  return chunk.code;
}

await mkdir('.generated', { recursive: true });
const trialBuild=process.env.SMS_DRAFT_PREVIEW==='1';
const prefix=trialBuild?'preview-':'';
const groups = trialBuild?(await import('./preview-catalog.mjs')).previewGroups:plan(bindings);
const common = await bundle('core/engine.ts', 'common');
const stages = [], dispatch = [], fixtures = [], assets = [];
for (const browser of ['chrome','firefox']) {
  const catalog = groups.filter(g => g.browser === browser).flatMap(g => g.items.map(i => i.policy));
  if (!catalog.length) {
    const engine = await bundle('core/engine.ts', 'common', true);
    await writeFile('.generated/'+prefix+browser+'-passive.js',
      'export function observePage(...args){'+engine+' return common(...args)} export {observePage as observe};export async function stage(){return null}');
  }
  await writeFile('.generated/' + prefix + browser + '-catalog.js', 'export const grant = p => p.approval;export const policies = ' +
    JSON.stringify(catalog.map(p => ({scope:p.scope,action:p.action,browser:p.browser,url:p.url,enabled:p.enabled,revision:p.revision,
      reviewed:p.reviewed,storage:p.storage,risk:p.risk,approval:grant(p)}))) +
    (trialBuild ? ";export {previewRoute as routeKey} from '../adapters/preview-route.ts'" : catalog.some(p => p.scope === 'conversation')
      ? ";export {routeKey} from '../adapters/conversation.ts'" : ';export const routeKey = href => href'));
}
// One opt-in asset shares the scheduler. Filter route tuples before staging.
const bundles=trialBuild ? [{browser:'chrome',items:groups.flatMap(g=>g.items),
  origins:groups.map(g=>g.origin)}] : groups.map(g=>({...g,origins:[g.origin]}));
for (const [i, group] of bundles.entries()) {
  const src = './.generated/'+prefix+'policy-' + i + '.ts';
  await writeFile(src,entry(group.items,trialBuild));
  const adapter = await bundle(src, 'adapter');
  const name = 'stage' + i;
  const origins = JSON.stringify(group.origins);
  stages.push('export function ' + name + '(token) {' + adapter + ' return adapter(token); }');
  const filename='policies/'+i+'.js';
  const packed=await bundle(src,'adapter',false,true);
  const contents='(()=>{'+compact(packed)+'\nconst key=crypto.randomUUID();adapter(key);return key})()';
  assets.push({browser:group.browser,relativeDest:filename,contents});
  dispatch.push('if(import.meta.env.BROWSER==='+JSON.stringify(group.browser)+' && '+origins+'.includes(origin)'+
    ')return (await scripting.executeScript({target:{tabId},world:"MAIN",files:['+JSON.stringify(filename)+']}))[0]?.result??null;');
  if (group.browser === 'chrome')
    fixtures.push('if (' + origins + '.includes(location.origin)) {' + adapter + ' adapter(args[7] = crypto.randomUUID()); }');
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
