import { id, element, setText } from '../../ui/dom';
import { consent, dailyPrefix, saveError } from '../../core/history-schema';
import { size } from '../../core/size';
import { blockPrefix, blockKey, grant, policies } from '../../core/registry';
import { grantControls } from '../../ui/grants';
import { initializeLanguage, language, labelText } from '../../ui/i18n';
import { entries, prefix, pausePrefix, keyFor, savedMode, pauseKey } from '../../core/policies';
import { initHistory, updateHistory, renderHistory } from './history';

const enabled = id('enabled') as HTMLInputElement;
const query = id('query') as HTMLInputElement;
const lang = id('language') as HTMLSelectElement;
const notice = (text: string) => { setText('notice', text); };
const error = () => notice(labelText('saveError'));
let data: Record<string, unknown> = {};

function renderSites() {
  async function apply(message: object) {
    if (!await browser.runtime.sendMessage(message)) throw Error();
  }
  const locks = policies.filter(p => p.browser === import.meta.env.BROWSER && data[blockKey(grant(p))]);
  id('locks').hidden = !locks.length;
  id('locked').replaceChildren(...locks.map(p => {
    const b = element('button');
    b.textContent = new URL(p.url).hostname + (data[blockKey(grant(p))] === 'target' ? labelText('targetUnlock') : labelText('unlock'));
    b.onclick = async () => {
      if (!confirm(labelText('unlockPrompt'))) return;
      try {
        await apply({ type: 'unlock', approval: grant(p) });
      } catch { error(); }
    };
    return b;
  }));
  const sites = entries(data).sort((a, b) => a.origin.localeCompare(b.origin));
  setText('count', `${sites.length}`);
  id('siteHint').hidden = query.parentElement!.hidden = !sites.length;
  const empty = element('p');
  empty.textContent = sites.length ? labelText('no-matches') : labelText('addSite');
  function siteRow(site: typeof sites[number] & { row?: HTMLElement | null }) {
    const { origin } = site;
    if (site.row) return site.row;
    const row = element('div');
    row.className = 'site';
    const name = element('strong');
    name.textContent = origin;
    const actions = element('div');
    actions.className = 'actions';
    const select = element('select');
    select.setAttribute('aria-label', origin + labelText('mode'));
    const stored = data[keyFor(site)];
    if ((stored as {review?: boolean})?.review) {
      name.append(labelText('changed'));
    }
    for (const value of ['adaptive', 'diagnose', 'detailed', 'off'])
      select.add(new Option(labelText(value), value));
    select.value = savedMode(site, stored);
    function button(text: string) {
      const button = element('button');
      button.textContent = text;
      button.setAttribute('aria-label', origin + ' ' + text);
      return button;
    }
    const save = button(labelText('apply'));
    const { selected, disableChoices } = grantControls(actions, site, stored, select, save, data);
    save.onclick = async () => {
      const grants = selected();
      if (grants.length && !confirm(labelText('risk'))) return;
      save.disabled = select.disabled = true;
      disableChoices(true);
      try {
        await apply({ type: 'set-mode', origin, mode: select.value, grants });
        notice(origin + ' · ' + labelText(select.value));
        query.focus();
      } catch { error(); }
      finally { select.disabled = save.disabled = false; disableChoices(false); }
    };
    const paused = data[pauseKey(site)] === true;
    const pause = button(paused ? labelText('resume') : labelText('pause'));
    pause.className = 'pause';
    pause.onclick = async () => {
      pause.disabled = true;
      try {
        await apply({ type: 'pause', origin, paused: !paused });
        notice(origin + (paused ? labelText('resumeHint') :
          labelText('pauseHint')));
        query.focus();
      } catch { error(); pause.disabled = false; }
    };
    if (paused) name.append(labelText('paused'));
    actions.append(pause, select, save);
    row.append(name, actions);
    row.onchange = () => { site.row = null; };
    return site.row = row;
  }
  function filter() {
    const term = query.value.toLowerCase().trim();
    const found = sites.filter(site => site.origin.includes(term));
    id('sites').replaceChildren(...(found.length ? found.map(siteRow) : [empty]));
  }
  query.oninput = filter;
  filter();
}

async function usage() {
  if (id('settings').hidden || document.hidden) return;
  const local = browser.storage.local;
  const limit = local.QUOTA_BYTES;
  try {
    const bytes = await local.getBytesInUse(null);
    setText('usage', size(bytes) + (limit ? ' / ' + size(limit) : ''));
    id('nearLimit').hidden = !limit || bytes < limit * .9;
  } catch { setText('usage', '—'); }
}

let deferred = false;
let reading: Set<string> | undefined;
let errorRevision = 0;
async function load(all = false) {
  const local = browser.storage.local;
  const changes = reading = new Set<string>();
  try {
    const keys = !all && location.hash !== '#activity' && local.getKeys ? await local.getKeys() : null;
    const partial = !!keys && (location.hash === '#settings' || (!location.hash && !keys.includes(consent)));
    const snapshot = await local.get(partial ? keys.filter(k => !k.startsWith(dailyPrefix)) : null);
    if (reading !== changes) return;
    for (const key of changes) {
      if (Object.hasOwn(data, key)) snapshot[key] = data[key];
      else delete snapshot[key];
    }
    data = snapshot;
    deferred = partial;
  } finally {
    if (reading === changes) reading = undefined;
  }
  renderSites();
  updateHistory(data);
  if (browser.storage.session) {
    const revision = ++errorRevision;
    const saved = await browser.storage.session.get(saveError).catch(() => null);
    if (saved && revision === errorRevision) id('saveFailure').hidden = !saved[saveError];
  }
  void usage();
}

let nextNotice = '';
async function changeHistory(action: 'enable' | 'disable' | 'clear') {
  if (action !== 'enable' && !confirm(labelText('clearPrompt'))) {
    renderHistory();
    return;
  }
  enabled.disabled = true;
  try {
    if (!await browser.runtime.sendMessage({ type: 'history', action })) throw Error();
    await load();
    const message = labelText(action === 'enable' ? 'enabled' : 'history-deleted');
    if (action === 'enable' && location.hash !== '#activity') {
      nextNotice = message;
      location.hash = 'activity';
    } else notice(message);
  } catch { renderHistory(); error(); }
  finally { enabled.disabled = false; }
}

async function init() {
  await initializeLanguage();
  setText('version', 'v' + browser.runtime.getManifest().version);
  lang.value = language;
  lang.onchange = async () => {
    try { await browser.storage.local.set({ language: lang.value }); location.reload(); }
    catch { lang.value = language; error(); }
  };
  enabled.onchange = () => changeHistory(enabled.checked ? 'enable' : 'disable');
  id('clear').onclick = () => changeHistory('clear');
  id('recover').onclick = async () => {
    if (!confirm(labelText('recoverPrompt'))) return;
    try {
      if (!await browser.runtime.sendMessage({ type: 'recover' })) throw Error();
      await load();
      notice(labelText('monitoring-only'));
    } catch { error(); }
  };
  initHistory();
  await browser.runtime.sendMessage({ type: 'history', action: 'prune' });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[saveError]) {
      errorRevision++;
      id('saveFailure').hidden = !changes[saveError].newValue;
    }
    if (area !== 'local') return;
    void usage();
    for (const [key, change] of Object.entries(changes)) {
      reading?.add(key);
      if (change.newValue === undefined) delete data[key];
      else data[key] = change.newValue;
    }
    if (Object.keys(changes).some(key => key.startsWith(prefix) || key.startsWith(pausePrefix) || key.startsWith(blockPrefix))) renderSites();
    updateHistory(data, Object.keys(changes));
  });
  await load();
  function navigate() {
    const stats = location.hash === '#activity' || (!location.hash && enabled.checked);
    id('settings').hidden = stats;
    id('activity').hidden = !stats;
    if (!stats) (id('profile') as HTMLDialogElement).close();
    if (stats && deferred) void load(true).catch(error);
    else if (stats) renderHistory();
    else void usage();
    for (const link of document.querySelectorAll<HTMLAnchorElement>('nav a')) {
      if (link.hash === (stats ? '#activity' : '#settings')) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    notice(stats ? nextNotice : '');
    nextNotice = '';
    window.scrollTo(0, 0);
  }
  navigate();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    updateHistory(data, []);
    void usage();
  });
  window.addEventListener('hashchange', navigate);
}
void init().catch(error);
