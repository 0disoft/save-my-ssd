import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function template(id,href,storage){
  if(!/^[a-z][a-z0-9-]{1,39}$/.test(id)||!['indexedDB','localStorage'].includes(storage))
    throw Error('Expected <name> <canonical https URL> indexedDB|localStorage');
  const url=new URL(href);
  if(url.protocol!=='https:'||url.href!==href||url.username||url.password||url.search||url.hash||/[?#*]/.test(href))
    throw Error('Expected an exact public editor URL');
  const web=storage==='localStorage';
  return `import type { Service } from '../core/catalog.ts';
import type { Factory } from '../core/registry.ts';

// Replace only after verifying ${web?'synchronous return, read, removeItem and clear':'single-request transaction completion, abort, delete and clear'}.
// This stub cannot schedule a timer or receive a production grant.
export const createCandidate: Factory = () => { throw Error('Unreviewed adapter') };
export const origin = ${JSON.stringify(url.origin)};
export const service = {
  contract: {
    strategy:'observe-only', storage:'${storage}', completion:'${web?'return':'transaction'}',
    reset:['clear','delete'], dependencies:['adapters/${id}.ts'],
    nativeDelayMs:0, allowedDelaysMs:[0,0], maximumExtraDelayMs:0, minimumWriteBytes:0,
  },
  rules:()=>[],
  resolve:()=>({runtime:'adapters/${id}.ts',factory:'createCandidate'}),
  routes:[{
    id:'${id}', revision:'1', browser:'chrome', scope:'new-chat', url:${JSON.stringify(href)},
    action:'delay-draft', storage:'${storage}', risk:'${web?'synchronous':'observed'}',
    channel:'candidate', enabled:false, reviewed:'', evidence:'benchmarks/${id}.md',
  }],
} as const satisfies Service;
`;
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const args=process.argv.slice(2);
  if(args.length!==3)throw Error('Expected <name> <canonical https URL> indexedDB|localStorage');
  const code=template(...args);
  const path='adapters/'+args[0]+'.ts';
  writeFileSync(path,code,{flag:'wx'});
  console.log(path,'created, disabled and unregistered. See benchmarks/onboarding.md');
}
