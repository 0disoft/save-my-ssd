import { draftPolicy } from '../adapters/chatgpt.ts';
import { grant } from '../core/registry.ts';
import { build } from 'rolldown';
import { mkdir, writeFile } from 'node:fs/promises';

// Each MAIN function must survive executeScript serialization without a closure.
async function bundle(input, name) {
  const { output } = await build({
    input, write: false, platform: 'browser', tsconfig: false,
    output: { format: 'iife', name, exports: 'default' },
  });
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
    throw Error('Expected one standalone chunk for ' + input);
  return chunk.code;
}
const common = await bundle('core/engine.ts', 'common');
const adapter = await bundle('core/runtime.ts', 'adapter');
await mkdir('.generated', { recursive: true });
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
await writeFile('.generated/observer.js', `
export function observePage(...args) { ${common}
  return common(...args);
}
export function stagePolicy(token) { ${adapter}
  return adapter(${JSON.stringify(grant(draftPolicy))}, token);
}
export function observe(...args) { ${common}
  ${adapter}
  if ((args[1] === 'start' || args[1] === 'compare') && location.origin === new URL(${JSON.stringify(draftPolicy.url)}).origin)
    adapter(${JSON.stringify(grant(draftPolicy))}, args[7] = crypto.randomUUID());
  return common(...args);
}
`);
await writeFile('.generated/observer.d.ts', `
export { default as observe, default as observePage } from '../core/engine.ts';
export function stagePolicy(token: string): void;
`);
