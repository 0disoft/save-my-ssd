import { build } from 'rolldown';
import { mkdir, writeFile } from 'node:fs/promises';

// executeScript serializes the function without its closure. Keep all runtime
// imports inside that function, before WXT builds the popup and worker.
const { output } = await build({
  // WXT generates its tsconfig later. The observer uses only relative imports.
  input: 'core/engine.ts', write: false, platform: 'browser', tsconfig: false,
  output: { format: 'iife', name: 'runtime', exports: 'named' },
});
const [chunk] = output;
if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length) {
  throw Error('MAIN observer must be one standalone chunk');
}
await mkdir('.generated', { recursive: true });
await writeFile('.generated/observer.js',
  'export function observe(...args) {\n' + chunk.code + '\nreturn runtime.observe(...args);\n}\n');
await writeFile('.generated/observer.d.ts', "export { observe } from '../core/engine.ts';\n");
