import { globSync, lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
export const base = pkg.name + '-' + pkg.version;
export const hash = data => createHash('sha256').update(data).digest('hex');

// Explicit source types keep profiles, generated reports and local configuration out.
export function sources() {
  const paths = globSync([
    'package.json', 'package-lock.json', 'tsconfig.json', 'wxt.config.ts', 'sites.ts', 'readiness.ts',
    'LICENSE', 'NOTICE.txt', 'THIRD_PARTY_NOTICES.txt', 'README.md', 'STORAGE.md', 'PRIVACY.md', 'CHANGELOG.md', 'RELEASE.md',
    '{adapters,core,ui,observers,optimizers}/**/*.ts', 'ui/surface.css', 'entrypoints/**/*.{ts,html,css}', 'public/icon/*.png',
    '{scripts,tests,benchmarks}/**/*.mjs', 'benchmarks/*.md', '.github/firefox/dsh-contract.json', '.github/firefox/dsh-matrix.json', 'tools/windows/*.{cmd,mjs,txt}',
  ]);
  return paths.map(p => p.replaceAll('\\', '/')).sort().map(name => {
    if (!lstatSync(name).isFile()) throw Error('Invalid source ' + name);
    return [name, readFileSync(name)];
  });
}
