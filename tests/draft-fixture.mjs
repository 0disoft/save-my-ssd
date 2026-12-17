import { draftRule as originalRule } from '../adapters/chatgpt.ts';

// Synthetic scripts with call sites at the reviewed positions. No site code or account data.
function script(frames) {
  const lines = [];
  // A minified build can put the caller earlier on the same line.
  for (const [frame, prefix, call] of frames.sort(([a],[b])=>Number(a.split(':').at(-1))-Number(b.split(':').at(-1)))) {
    const [, line, column] = frame.match(/:(\d+):(\d+)$/);
    const before = (lines[line - 1] || '') + prefix;
    lines[line - 1] = before.padEnd(Number(column) - 1) + call + '}';
  }
  return lines.join('\n');
}

export async function setupDraftFixture(page, patch = {}, path = '/') {
  const draftRule = { ...originalRule, ...patch };
  const scripts = new Map();
  const url = frame => frame.replace(/:\d+:\d+$/, '');
  scripts.set(url(draftRule.scheduler), script([
    [draftRule.scheduler, 'function schedule(e,o){return ', 'setTimeout(' + draftRule.callback + ',250)'],
    [draftRule.update, 'function update(){return ', 'schedule(1,2)'],
    ...(patch.writer ? [[patch.writer,'function dispatchWrite(store,value,key){return store.','put(value,key)']] : []),
  ]));
  scripts.set(url(draftRule.draft), script([
    [draftRule.callers[0], 'function caller(){return ', 'setDraft()'],
    [draftRule.draft, 'function setDraft(){return ', 'update()'],
  ]));
  if (patch.nestedCaller) {
    const second=draftRule.callers[1];
    scripts.set(url(second),script([[second,'function nestedCaller(){return ','setDraft()']]));
  }
  await page.route('**/*', route => {
    const body = scripts.get(route.request().url());
    return route.fulfill(body ? { contentType: 'application/javascript', body } :
      { contentType: 'text/html', body: '<div role="textbox" contenteditable="true"></div>' });
  });
  await page.goto('https://chatgpt.com' + path);
  for (const src of scripts.keys()) await page.addScriptTag({ url: src });
  await page.evaluate(async () => {
    window.original = [setTimeout, clearTimeout];
    window.saves = [];
    window.P = () => saves.push(document.querySelector('div').textContent);
    document.querySelector('div').oninput = () => { window.timer = caller(); };
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('codex-browser-host', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('records');
      open.onsuccess = () => resolve(open.result);
      open.onerror = reject;
    });
    window.readDraft = () => new Promise((resolve, reject) => {
      const get = db.transaction('records').objectStore('records').get('codex.browser.persistedAtomState');
      get.onsuccess = () => resolve(get.result?.['composer-prompt-drafts-v2']?.text ?? null);
      get.onerror = () => reject(get.error);
    });
    window.write = (mode, text) => new Promise(resolve => {
      const tx = db.transaction('records', 'readwrite');
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => resolve(false);
      const value = mode === 'unknown' ? {} : mode === 'wrongType' ?
        { 'composer-prompt-drafts-v2': new Date(), 'chatgpt-conversation-prompt-drafts-v2': {} } :
        { 'composer-prompt-drafts-v2': { text }, 'chatgpt-conversation-prompt-drafts-v2': { text } };
      const store = tx.objectStore('records');
      if (mode === 'mixed') store.put('other', 'unrelated');
      if (mode === 'range') store.delete(IDBKeyRange.bound('a','z'));
      else if (mode === 'reset') store.delete('codex.browser.persistedAtomState');
      else if(mode==='async'){
        const key='codex.browser.persistedAtomState';
        store.get(key).onsuccess=()=>dispatchWrite(store,value,key);
      } else store.put(value, 'codex.browser.persistedAtomState');
      if (mode === 'mixedAfter') store.put('other', 'unrelated');
      if (mode === 'abort') tx.abort();
    });
  });
}
