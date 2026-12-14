import { blockKey, grant, policies } from '../../core/registry';
import { grantControls } from '../../ui/grants';
import { initializeLanguage, language, labelText, t } from '../../ui/i18n';
import { entries, keyFor, savedMode, pauseKey, type Mode } from '../../core/policies';
import { initHistory, updateHistory, renderHistory } from './history';

const id = (name: string) => document.getElementById(name)!;
const enabled = id('enabled') as HTMLInputElement;
const query = id('query') as HTMLInputElement;
const lang = id('language') as HTMLSelectElement;
const notice = (text: string) => { id('notice').textContent = text; };
const error = () => notice(labelText('saveError'));
let data: Record<string, unknown> = {};

function renderSites() {
  const locks = policies.filter(p => p.browser === import.meta.env.BROWSER && data[blockKey(grant(p))]);
  id('locks').hidden = !locks.length;
  id('locked').replaceChildren(...locks.map(p => {
    const b = document.createElement('button');
    b.textContent = new URL(p.url).hostname + labelText('unlock');
    b.onclick = async () => {
      if (!confirm(labelText('unlockPrompt'))) return;
      try {
        if (!await browser.runtime.sendMessage({ type: 'unlock', approval: grant(p) })) throw Error();
      } catch { error(); }
    };
    return b;
  }));
  const container = id('sites');
  const sites = entries(data).sort((a, b) => a.origin.localeCompare(b.origin));
  id('count').textContent = String(sites.length);
  id('siteHint').hidden = query.parentElement!.hidden = !sites.length;
  const found = sites.filter(site => site.origin.includes(query.value.toLowerCase().trim()));
  container.replaceChildren();
  if (!found.length) {
    const p = document.createElement('p');
    p.textContent = sites.length ? labelText('no-matches') :
      labelText('addSite');
    container.append(p);
  }
  for (const site of found) {
    const row = document.createElement('div');
    row.className = 'site';
    const name = document.createElement('strong');
    name.textContent = site.origin;
    const actions = document.createElement('div');
    actions.className = 'actions';
    const select = document.createElement('select');
    select.setAttribute('aria-label', site.origin + t(' 실행 모드', ' mode'));
    const current = savedMode(site, data[keyFor(site)]);
    if ((data[keyFor(site)] as {review?: boolean})?.review) {
      name.append(labelText('changed'));
    }
    const labels: Record<Mode, string> = {
      diagnose: labelText('monitor-light'), detailed: labelText('monitor-detailed'),
      off: labelText('release'),
    };
    for (const value of ['diagnose', 'detailed', 'off'] as const) {
      select.add(new Option(labels[value], value));
    }
    select.value = current;
    const save = document.createElement('button');
    save.textContent = t('적용', 'Apply');
    save.setAttribute('aria-label', site.origin + ' ' + save.textContent);
    save.disabled = true;
    const selected = grantControls(actions, site, data[keyFor(site)], select, save, data);
    save.onclick = async () => {
      const grants = selected();
      if (grants.length && !confirm(labelText('risk'))) return;
      save.disabled = select.disabled = true;
      try {
        const ok = await browser.runtime.sendMessage({ type: 'set-mode', origin: site.origin, mode: select.value, grants });
        if (!ok) throw Error();
        notice(site.origin + ' · ' + labels[select.value as Mode]);
        await load();
        query.focus();
      } catch { error(); }
      finally { select.disabled = save.disabled = false; }
    };
    const paused = data[pauseKey(site)] === true;
    const pause = document.createElement('button');
    pause.className = 'pause';
    pause.textContent = paused ? t('재개', 'Resume') : t('일시 중지', 'Pause');
    pause.setAttribute('aria-label', site.origin + ' ' + pause.textContent);
    pause.onclick = async () => {
      pause.disabled = true;
      try {
        const ok = await browser.runtime.sendMessage({ type: 'pause', origin: site.origin, paused: !paused });
        if (!ok) throw Error();
        notice(site.origin + (paused ? labelText('resumeHint') :
          labelText('pauseHint')));
        await load();
        query.focus();
      } catch { error(); pause.disabled = false; }
    };
    if (paused) name.append(labelText('paused'));
    actions.append(pause, select, save);
    row.append(name, actions);
    container.append(row);
  }
}

async function load() {
  data = await browser.storage.local.get(null);
  renderSites();
  updateHistory(data);
}

async function changeHistory(action: 'enable' | 'disable' | 'clear') {
  if (action !== 'enable' && !confirm(labelText('clearPrompt'))) {
    renderHistory();
    return;
  }
  enabled.disabled = true;
  try {
    if (!await browser.runtime.sendMessage({ type: 'history', action })) throw Error();
    await load();
    if (action === 'enable') location.hash = 'activity';
    notice(action === 'enable' ? labelText('enabled') :
      labelText('history-deleted'));
  } catch { renderHistory(); error(); }
  finally { enabled.disabled = false; }
}

async function init() {
  await initializeLanguage();
  id('version').textContent = 'v' + browser.runtime.getManifest().version;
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
  query.oninput = renderSites;
  initHistory();
  await browser.runtime.sendMessage({ type: 'history', action: 'prune' });
  await load();
  function navigate() {
    const stats = location.hash === '#activity' || (!location.hash && enabled.checked);
    id('settings').hidden = stats;
    id('activity').hidden = !stats;
    if (stats) renderHistory();
    for (const link of document.querySelectorAll<HTMLAnchorElement>('nav a')) {
      if (link.hash === (stats ? '#activity' : '#settings')) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    notice('');
    window.scrollTo(0, 0);
  }
  navigate();
  window.addEventListener('hashchange', navigate);
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) delete data[key];
      else data[key] = change.newValue;
    }
    if (Object.keys(changes).some(key => key.startsWith('auto:') || key.startsWith('paused:') || key.startsWith('v1:block:'))) renderSites();
    updateHistory(data, Object.keys(changes));
  });
}
void init().catch(error);
