import { grantControls } from '../../ui/grants';
import { initializeLanguage, language, t } from '../../ui/i18n';
import { entries, keyFor, savedMode, pauseKey, type Mode } from '../../core/policies';
import { initHistory, updateHistory, renderHistory } from './history';

const id = (name: string) => document.getElementById(name)!;
const enabled = id('enabled') as HTMLInputElement;
const query = id('query') as HTMLInputElement;
const lang = id('language') as HTMLSelectElement;
const notice = (text: string) => { id('notice').textContent = text; };
const error = () => notice(t('저장하지 못했습니다. 권한과 저장 공간을 확인하세요.', 'Could not save. Check permissions and available space.'));
let data: Record<string, unknown> = {};

function renderSites() {
  const container = id('sites');
  const sites = entries(data).sort((a, b) => a.origin.localeCompare(b.origin));
  id('count').textContent = String(sites.length);
  id('siteHint').hidden = query.parentElement!.hidden = !sites.length;
  const found = sites.filter(site => site.origin.includes(query.value.toLowerCase().trim()));
  container.replaceChildren();
  if (!found.length) {
    const p = document.createElement('p');
    p.textContent = sites.length ? t('일치하는 사이트가 없습니다.', 'No matches.') :
      t('원하는 사이트에서 확장 팝업을 열어 자동 실행을 켜세요.', 'Open the extension popup on a site to enable automatic monitoring.');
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
      name.append(t(' · 정책 변경으로 진단만 실행', ' · Policy changed, monitoring only'));
    }
    const labels: Record<Mode, string> = {
      diagnose: t('자동 진단 · 경량', 'Monitor · Light'), detailed: t('자동 진단 · 상세', 'Monitor · Detailed'),
      off: t('끄고 권한 반납', 'Disable and release access'),
    };
    for (const value of ['diagnose', 'detailed', 'off'] as const) {
      select.add(new Option(labels[value], value));
    }
    select.value = current;
    const save = document.createElement('button');
    save.textContent = t('적용', 'Apply');
    save.setAttribute('aria-label', site.origin + ' ' + save.textContent);
    save.disabled = true;
    const selected = grantControls(actions, site, data[keyFor(site)], select, save);
    save.onclick = async () => {
      const grants = selected();
      if (grants.length && !confirm(t('새 채팅에서 초안 저장 간격이 1초로 늘어납니다. 강제 종료 시 최근 입력을 잃을 수 있습니다. 적용할까요?',
        'Draft saves may be delayed to one second in new chats. A crash could lose recent edits. Apply?'))) return;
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
        notice(site.origin + (paused ? t(' · 다음 방문부터 재개합니다.', ' · Resumes on next visit.') :
          t(' · 권한을 유지하고 자동 실행을 일시 중지했습니다.', ' · Paused. Permission retained.')));
        await load();
        query.focus();
      } catch { error(); pause.disabled = false; }
    };
    if (paused) name.append(t(' · 일시 중지됨', ' · Paused'));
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
  if (action !== 'enable' && !confirm(t('이 기기의 통계 기록을 모두 삭제할까요?', 'Delete all local history?'))) {
    renderHistory();
    return;
  }
  enabled.disabled = true;
  try {
    if (!await browser.runtime.sendMessage({ type: 'history', action })) throw Error();
    await load();
    if (action === 'enable') location.hash = 'activity';
    notice(action === 'enable' ? t('새 관측부터 기록합니다.', 'New sessions will be recorded.') :
      t('통계를 삭제했습니다.', 'History deleted.'));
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
    if (!confirm(t('자동 조정 승인을 해제하고 기록 보관을 중단할까요? 기존 기록은 유지합니다. 열린 탭은 새로고침하세요.',
      'Revoke timing approvals and freeze history? Existing records stay. Reload open tabs.'))) return;
    try {
      if (!await browser.runtime.sendMessage({ type: 'recover' })) throw Error();
      await load();
      notice(t('진단 전용으로 복구했습니다.', 'Monitoring only.'));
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
    if (Object.keys(changes).some(key => key.startsWith('auto:') || key.startsWith('paused:'))) renderSites();
    updateHistory(data, Object.keys(changes));
  });
}
void init().catch(error);
