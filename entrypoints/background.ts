import { siteFor, fingerprint } from '../sites';

export default defineBackground(() => {
  browser.action.onClicked.addListener(async tab => {
    const site = tab.url && siteFor(tab.url);
    const params = new URLSearchParams();
    if (site && tab.id != null && tab.url) {
      params.set('site', site);
      params.set('tab', String(tab.id));
      params.set('page', await fingerprint(tab.url));
    }
    await browser.windows.create({
      url: browser.runtime.getURL('/editor.html') + '#' + params,
      type: 'popup', width: 520, height: 490,
      incognito: tab.incognito,
    });
  });
});
