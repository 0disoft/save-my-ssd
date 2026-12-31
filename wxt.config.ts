import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { labels, compileLabels } from './scripts/labels.mjs';
import { compact } from './scripts/compact.mjs';
import { build } from 'rolldown';
import { minifySync, parseSync, Visitor } from 'rolldown/utils';
import { defineConfig } from 'wxt';
import { dshStates } from './ui/dsh-state';

// Draft Preview only. Keep this list restricted to in-memory objects, never
// browser APIs, storage records, page hooks or runtime messages. Rendered
// chunks are minified independently, so shared fields need identical aliases.
const internal = [
  'reliable','coverage','peak','consistent','matched','lower','verdict','warnings',
  'beforeWrites','afterWrites','perMinute','difference','meanGap','hourlyBytes',
  'patterns','measured','above','share','buckets','peers','ranking','choices',
  'disableChoices','ceiling','benefit','reviewed','experimental','scope','cache',
  'rows','item','accepted','reports','invalidate','limitFor','selected','pattern',
  'update','select','cycle','done','build','limit','days','basis',
];
const aliases = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
if (internal.length > aliases.length || new Set(internal).size !== internal.length)
  throw Error('Invalid preview property aliases');
const previewProps = {
  quoted: true,
  include: new RegExp('^(' + internal.join('|') + ')$'),
  cache: Object.fromEntries(internal.map((key,i) => [key, aliases[i]!])),
};

// Fold constants before collecting repeated property strings. Minification can
// join a quoted key to 'in'. Keep a token boundary if compact replaces the key
// with an identifier. Preserve the names of functions used by executeScript.
function compactChunk(code: string) {
  const result = minifySync('chunk.js', code, {module: true, mangle: false, mangleProps: preview ? previewProps : undefined});
  if (result.errors.length) throw result.errors[0];
  let source = result.code;
  const boundaries: number[] = [];
  new Visitor({
    BinaryExpression({ operator, left }) {
      if ((operator === 'in' || operator === 'instanceof') && source.startsWith(operator, left.end))
        boundaries.push(left.end);
    },
  }).visit(parseSync('chunk.js', source).program);
  for (const i of boundaries.sort((a, b) => b - a))
    source = source.slice(0, i) + ' ' + source.slice(i);
  return compact(source);
}

const preview=process.env.SMS_DRAFT_PREVIEW==='1';
const generated=preview?'.generated/preview-':'.generated/';
export default defineConfig({
  ...(preview?{outDir:'.output/preview'}:{}),
  hooks: {
    'prepare:publicPaths'(_, paths) {
      paths.push('journal.js', 'receiver.js', 'chunks/dsh-web.js');
    },
    async 'build:publicAssets'(wxt, files) {
      for (const {browser,relativeDest,contents} of JSON.parse(readFileSync(generated+'assets.json','utf8'))) {
        if (browser !== wxt.config.browser) continue;
        // Preview combines both adapters. Shorten local names added by compact()
        // without compressing away the executeScript completion value.
        if (preview) {
          const result = minifySync(relativeDest, contents, { module: false, compress: false });
          if (result.errors.length) throw result.errors[0];
          files.push({ relativeDest, contents: result.code });
        } else files.push({ relativeDest, contents });
      }
      for (const file of ['LICENSE', 'NOTICE.txt']) {
        files.push({relativeDest: file === 'LICENSE' ? 'LICENSE.txt' : file, contents:readFileSync(file,'utf8')});
      }
      if (!preview) {
        async function standalone(input: string, name: string) {
          const { output } = await build({
            input, platform:'browser', write:false, tsconfig:false,
            output:{format:'iife', name, exports:'default', minify:true},
          });
          const [chunk] = output;
          if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length)
            throw Error('Invalid DSH bundle');
          return chunk.code;
        }
        const web = await standalone('adapters/dsh-web.ts','control');
        const popup = await standalone('ui/dsh-web.ts','init');
        files.push({relativeDest:'chunks/dsh-web.js',
          contents:'(()=>{function dshControl(origin,command,asset){'+web+'\nreturn control(origin,command,asset)}\nglobalThis.__smsDshInit=dshControl;setTimeout(()=>{if(globalThis.__smsDshInit===dshControl)delete globalThis.__smsDshInit},15000)})();'});
        files.push({relativeDest:'chunks/dsh-panel.js',contents:'const dshControl=globalThis.__smsDshInit;'+popup+'\nvoid init();'});
      }
      const receiver = await build({
        input: 'core/history-receiver.ts',
        transform: { define: { 'import.meta.env.BROWSER': JSON.stringify(wxt.config.browser) } },
        platform: 'browser', write: false, tsconfig: false,
        output: { format: 'iife', name: 'smsReceiver', exports: 'default', minify: true },
      });
      const [installer] = receiver.output;
      if (receiver.output.length !== 1 || installer.type !== 'chunk' || installer.imports.length)
        throw Error('Invalid history receiver');
      // Injected files may execute twice in the same isolated world.
      const isolated = '(()=>{' + compact(installer.code) + '\nglobalThis.smsReceiver=smsReceiver})()';
      files.push({ relativeDest: 'receiver.js', contents: minifySync('receiver.js', isolated).code });
      const { output } = await build({ input: 'core/auto.ts', transform:{define:{__NAV_ORIGINS__:readFileSync(generated+wxt.config.browser+'-origins.json','utf8')}}, platform: 'browser', write: false,
        tsconfig: false, output: { format: 'iife', minify: true } });
      const [chunk] = output;
      if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length) throw Error('Invalid bootstrap');
      files.push({ relativeDest: 'content-scripts/auto.js', contents: chunk.code });
    },
  },
  zip: { zipSources: false },
  vite: ({ browser }) => ({
    // Skip timing grant controls when the package has no site adapters.
    define: {
      __DRAFT_PREVIEW__: JSON.stringify(preview),
      __DSH__: JSON.stringify(!preview),
      __HAS_SITE_ADAPTERS__: JSON.stringify(JSON.parse(readFileSync(generated+'assets.json','utf8'))
        .some((file: {browser: string; relativeDest: string}) =>
          file.browser === browser && file.relativeDest.startsWith('policies/'))),
    },
    build: { modulePreload: { polyfill: false }, rolldownOptions: preview ? {} : {output:{
      codeSplitting:{groups:[{name:'dsh-worker',test:/[\\/](?:dsh-resume|dsh-access|dsh-builds)\.ts$/,includeDependenciesRecursively:false}]}
    }} },
    plugins: [{
      name: 'dsh-popup',
      transformIndexHtml: { order:'post', handler(html) {
        if (!preview && html.includes('id="dsh-web"')) {
          const escape = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
          const messages = Object.entries(dshStates).map(([code,[mode,ko,en]]) =>
            `<span hidden data-code="${code}" data-mode="${mode}" data-en="${escape(en)}">${escape(ko)}</span>`
          ).join('');
          const marker = '<small class="dsh-detail"></small>';
          if (!html.includes(marker)) throw Error('Missing DSH status element');
          return html.replace(marker, match => match + messages)
            .replace('</body>', '<script type="module" src="/chunks/dsh-web.js"></script><script type="module" src="/chunks/dsh-panel.js"></script></body>');
        }
      } },
    }, {
      name: 'draft-timing-notice',
      async transformIndexHtml(html) {
        if (!html.includes('__DRAFT_LIMIT_KO__')) return html;
        const { policies } = await import(pathToFileURL(generated + browser + '-catalog.js').href);
        const limits = new Map<string, number>();
        for (const policy of policies) {
          if (policy.scope !== 'new-chat' || policy.action !== 'delay-draft') continue;
          const site = policy.url === 'https://chatgpt.com/' ? 'ChatGPT' :
            policy.url === 'https://gemini.google.com/app' ? 'Gemini' : null;
          if (!site) throw Error('Missing timing notice for ' + policy.url);
          limits.set(site, policy.ceiling ?? 1000);
        }
        const format = (ms: number, ko: boolean) => ms < 1000 ? ms + (ko ? 'ms' : ' ms') :
          ms / 1000 + (ko ? '초' : ' s');
        const notice = (ko: boolean) => [...limits].map(([site, ms]) =>
          site + (ko ? ' 최대 ' : ' up to ') + format(ms, ko)).join(' · ');
        for (const [site, token] of [['ChatGPT','CHAT'],['Gemini','GEMINI']] as const) {
          const ms = limits.get(site);
          html = html.replaceAll('__' + token + '_MS_KO__', ms ? format(ms, true) : '')
            .replaceAll('__' + token + '_MS_EN__', ms ? format(ms, false) : '');
        }
        return html.replaceAll('__DRAFT_LIMIT_KO__', notice(true) || '진단 전용')
          .replaceAll('__DRAFT_LIMIT_EN__', notice(false) || 'Monitoring only');
      },
    }, {
      name: 'static-labels',
      apply: 'build',
      enforce: 'pre',
      transform(code, id) {
        const page = id.replaceAll('\\','/').match(/\/entrypoints\/(popup|options)\/[^/]+\.ts$/)?.[1];
        if (!page) return;
        return compileLabels(code, labels(readFileSync('entrypoints/' + page + '/index.html', 'utf8')));
      },
    }, {
      // Production has a synchronous entry. Keep plugin initialization and
      // let worker startup errors propagate without WXT's development logger.
      name: 'production-worker',
      apply: 'build',
      enforce: 'pre',
      transform(code,id) {
        if (!id.startsWith('\0virtual:wxt-background-entrypoint?')) return;
        const imports=code.match(/^import definition from [^\n]+\nimport \{ initPlugins \} from [^\n]+/);
        if (imports) return imports[0]+'\ninitPlugins();definition.main();';
      },
    }, {
      name: 'target-policy-catalog',
      enforce: 'pre',
      load(id) {
        if (id.replaceAll('\\','/').endsWith('/.generated/observer.js'))
          return readFileSync(generated+browser+'-worker.js','utf8');
        if (id.replaceAll('\\','/').endsWith('/core/catalog.ts'))
          return readFileSync(generated + browser + '-catalog.js', 'utf8');
      },
    }, {
      name: 'share-property-strings',
      apply: 'build',
      enforce: 'post',
      outputOptions(options) {
        if (preview) return { ...options, chunkFileNames: 'chunks/[hash].js' };
      },
      renderChunk: { order: 'post', handler: compactChunk },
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
    name: preview?'Save My SSD · Draft Preview':'Save My SSD',
    description: '웹사이트별 저장 요청과 유휴 활동을 분석합니다. 선택한 사이트에서만 자동 진단을 실행합니다.',
    permissions: ['activeTab', 'scripting', 'storage'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
