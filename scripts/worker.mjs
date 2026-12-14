import { build } from 'rolldown';
import { statSync } from 'node:fs';

// Flatten only for Node's isolated VM. Count original files, including every
// transitive import, before the test harness performs any tree shaking.
export async function worker(engine) {
  const { output } = await build({
    input: './.output/' + engine + '-mv3/background.js',
    tsconfig: false, platform: 'browser', write: false, treeshake: false,
    output: { format: 'iife' },
  });
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
    throw Error('Unexpected worker dependency');
  const bytes = chunk.moduleIds.reduce((sum, file) => sum + statSync(file).size, 0);
  return { source: chunk.code, bytes, modules: chunk.moduleIds };
}
