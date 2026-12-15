import { readFileSync } from 'node:fs';
import { compact } from './scripts/compact.mjs';
import { build } from 'rolldown';
import { defineConfig } from 'wxt';

export default defineConfig({
  hooks: {
    async 'build:publicAssets'(_, files) {
      const { output } = await build({ input: 'core/auto.ts', platform: 'browser', write: false,
        tsconfig: false, output: { format: 'iife', minify: true } });
      const [chunk] = output;
      if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length) throw Error('Invalid bootstrap');
      files.push({ relativeDest: 'content-scripts/auto.js', contents: chunk.code });
    },
  },
  zip: { zipSources: false },
  vite: ({ browser }) => ({
    build: { modulePreload: { polyfill: false } },
    plugins: [{
      name: 'static-labels',
      apply: 'build',
      enforce: 'pre',
      transform(code, id) {
        const page = id.replaceAll('\\','/').match(/\/entrypoints\/(popup|options)\/[^/]+\.ts$/)?.[1];
        if (!page) return;
        const html = readFileSync('entrypoints/' + page + '/index.html', 'utf8');
        const labels = html.split('<template id="labels">')[1]!.split('</template>')[0]!;
        const keys = [...labels.matchAll(/<span id="text-([^"]+)"/g)].map(m => m[1]);
        return code.replace(/\blabelText\('([^']+)'(?=[,)])/g, (_, key) => {
          const index = keys.indexOf(key);
          if (index < 0) throw Error('Unknown label ' + key);
          return 'labelText(' + index;
        });
      },
    }, {
      name: 'target-policy-catalog',
      enforce: 'pre',
      load(id) {
        if (id.replaceAll('\\','/').endsWith('/core/catalog.ts'))
          return readFileSync('.generated/' + browser + '-catalog.js', 'utf8');
      },
    }, {
      name: 'share-property-strings',
      apply: 'build',
      enforce: 'post',
      renderChunk: { order: 'post', handler(code) { return compact(code); } },
    }],
  }),
  manifest: ({ browser }) => ({
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          id: 'save-my-ssd@save-my-ssd.local',
          data_collection_permissions: { required: ['none'] },
        },
      },
    }),
    name: 'Save My SSD',
    description: '웹사이트별 저장 요청과 유휴 활동을 분석합니다. 선택한 사이트에서만 자동 진단을 실행합니다.',
    permissions: ['activeTab', 'scripting', 'storage'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
