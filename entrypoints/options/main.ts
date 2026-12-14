import { initializeLanguage, language, t } from '../../ui/i18n';
import { entries, keyFor, modeFor, savedMode, pauseKey, type Mode } from '../../core/policies';
import { readDaily } from '../../core/daily';
import { consent, dailyPrefix, day, recent } from '../../core/history';
import { size } from '../../core/classifier';

const id = (name: string) => document.getElementById(name)!;
const enabled = id('enabled') as HTMLInputElement;
const period = id('period') as HTMLSelectElement;
const query = id('query') as HTMLInputElement;
const lang = id('language') as HTMLSelectElement;
const engine = import.meta.env.BROWSER;
const number = (n: number) => n.toLocaleString(language);
const notice = (text: string) => { id('notice').textContent = text; };
const error = () => notice(t('저장하지 못했습니다. 권한과 저장 공간을 확인하세요.', 'Could not save. Check permissions and available space.'));
let data: Record<string, unknown> = {};

function renderSites() {
  const container = id('sites');
  const sites = entries(data, engine).sort((a, b) => a.origin.localeCompare(b.origin));
  id('count').textContent = String(sites.length);
  const found = sites.filter(site => site.origin.includes(query.value.toLowerCase().trim()));
  container.replaceChildren();
  if (!found.length) {
    const p = document.createElement('p');
    p.textContent = sites.length ? t('일치하는 사이트가 없습니다.', 'No matches.') :
      t('자동 실행을 설정한 사이트가 없습니다.', 'No sites have automatic monitoring enabled.');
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
    const current = savedMode(site, data[keyFor(site)], engine);
    if (current === 'diagnose' && data[keyFor(site)] !== 'diagnose') {
      name.append(t(' · 정책 변경으로 진단만 실행', ' · Policy changed, monitoring only'));
    }
    const labels: Record<Mode, string> = {
      diagnose: t('자동 진단 · 경량', 'Monitor · Light'), detailed: t('자동 진단 · 상세', 'Monitor · Detailed'),
      optimize: t('진단 + 초안 간격 조정', 'Monitor + draft timing'),
      off: t('끄고 권한 반납', 'Disable and release access'),
    };
    for (const value of ['diagnose', 'detailed', 'optimize', 'off'] as const) {
      if (modeFor(site, value, engine) === value) select.add(new Option(labels[value], value));
    }
    select.value = current;
    const save = document.createElement('button');
    save.textContent = t('적용', 'Apply');
    save.setAttribute('aria-label', site.origin + ' ' + save.textContent);
    save.disabled = true;
    select.onchange = () => { save.disabled = select.value === current; };
    save.onclick = async () => {
      if (select.value === 'optimize' && !confirm(t('새 채팅에서 초안 저장 간격이 1초로 늘어납니다. 강제 종료 시 최근 입력을 잃을 수 있습니다. 적용할까요?',
        'Draft saves may be delayed to one second in new chats. A crash could lose recent edits. Apply?'))) return;
      save.disabled = select.disabled = true;
      try {
        const ok = await browser.runtime.sendMessage({ type: 'set-mode', origin: site.origin, mode: select.value });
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

function renderHistory() {
  enabled.checked = Boolean(data[consent]);
  id('history').hidden = !enabled.checked;
  const rows = id('rows');
  rows.replaceChildren();
  const days = Array.from({ length: Number(period.value) }, (_, i) => day(i + 1 - Number(period.value)));
  const values = days.map(() => 0);
  let calls = 0, bytes = 0, failures = 0;
  let light = 0, sessions = 0, legacy = 0, unfinished = 0, limited = 0;
  for (const key of Object.keys(data).sort().reverse()) {
    if (!enabled.checked || !recent(key)) continue;
    const date = key.slice(dailyPrefix.length, dailyPrefix.length + 10);
    const host = key.slice(dailyPrefix.length + 11);
    const index = days.indexOf(date);
    const item = readDaily(data[key]);
    if (index < 0 || !item) continue;
    values[index] = values[index]! + item.bytes;
    calls += item.calls;
    bytes += item.bytes;
    failures += item.failures;
    sessions += item.sessions;
    legacy += item.legacySessions;
    unfinished += item.partial + Object.keys(item.open).length;
    light += item.detail?.lightSessions ?? 0;
    limited += item.detail?.limited ?? 0;
    const row = document.createElement('tr');
    for (const text of [date, host, number(item.calls), size(item.bytes), number(item.unknown), number(item.failures)]) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.append(cell);
    }
    rows.append(row);
  }
  id('empty').hidden = Boolean(rows.childElementCount);
  id('quality').textContent = [
    t('관측 ' + number(sessions) + '회', number(sessions) + ' sessions'),
    light ? t('경량 ' + number(light) + '회', number(light) + ' light sessions') : '',
    unfinished ? t('종료 미확인 ' + number(unfinished) + '회 (중간 집계 포함)', number(unfinished) + ' not confirmed closed (partial totals included)') : '',
    limited ? t('관측 제한 ' + number(limited) + '회', number(limited) + ' limited') : '',
    legacy ? t('이전 기록 ' + number(legacy) + '회는 세부 항목 미측정', number(legacy) + ' legacy sessions without detail') : '',
  ].filter(Boolean).join(' · ');
  id('calls').textContent = number(calls);
  id('bytes').textContent = size(bytes);
  id('failures').textContent = number(failures);
  const max = Math.max(...values, 1);
  id('chart').replaceChildren(...values.map((value, i) => {
    const bar = document.createElement('span');
    bar.style.height = (value ? Math.max(2, value / max * 100) : 0) + '%';
    bar.title = days[i] + ' · ' + size(value);
    return bar;
  }));
  id('from').textContent = days[0]!;
  id('to').textContent = days.at(-1)!;
}

async function load() {
  data = await browser.storage.local.get(null);
  renderSites();
  renderHistory();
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
  query.oninput = renderSites;
  period.onchange = renderHistory;
  await browser.runtime.sendMessage({ type: 'history', action: 'prune' });
  await load();
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) delete data[key];
      else data[key] = change.newValue;
    }
    if (Object.keys(changes).some(key => key.startsWith('auto:') || key.startsWith('paused:'))) renderSites();
    if (changes[consent] || Object.keys(changes).some(key => key.startsWith(dailyPrefix))) renderHistory();
  });
}
void init().catch(error);
