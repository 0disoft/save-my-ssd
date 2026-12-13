import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { sites, fingerprint, siteFor } from '../sites.ts';
import { insertDraft } from '../insert.ts';

const fixtures = {
  'chatgpt.com': '<div id="prompt-textarea" contenteditable="true"><p><br></p></div>',
  'gemini.google.com': '<rich-textarea><div contenteditable="true"></div></rich-textarea>',
  'claude.ai': '<div class="ProseMirror" contenteditable="true"></div>',
  'grok.com': '<textarea></textarea>',
  'chat.deepseek.com': '<textarea id="chat-input"></textarea>',
};
const draft = '한글 테스트 👋\n<code> & more';
for (const engine of [chromium, firefox]) {
  test(engine.name(), async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({
      contentType: 'text/html',
      body: fixtures[new URL(route.request().url()).host] +
        '<script>window.events=0; document.addEventListener("input",()=>events++)</script>'
    }));
    for (const [host, [, selector]] of Object.entries(sites)) {
      await t.test(host, async () => {
        const url = 'https://' + host + '/chat/1';
        assert.equal(siteFor(url), host);
        await page.goto(url);
        const hash = await fingerprint(url);
        const run = () => page.evaluate(
          '(' + insertDraft.toString() + ')' + '(...' +
          JSON.stringify([host, hash, selector, draft]) + ')');
        assert.equal(await run(), 'ok');
        assert.equal(await run(), 'busy');
        assert.equal(await page.evaluate(() => window.events), 1);
        await page.evaluate(() => history.pushState({}, '', '/chat/2'));
        assert.equal(await run(), 'changed');
      });
    }
  });
}
test('unsupported origins', () => {
  for (const url of ['https://chatgpt.com.example.org/', 'http://claude.ai/', 'https://constructor/'])
    assert.equal(siteFor(url), undefined);
});
