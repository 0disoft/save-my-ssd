import { checkTab, inspectAPIs } from '../../readiness';
import { sites, siteFor } from '../../sites';
import { webSite } from '../../adapters/generic';
import { showPolicy } from './policy';
import { control, type Command, type Snapshot } from '../../core/observer';
import { calls, isSnapshot, stores } from '../../core/metrics';
import { classify, size } from '../../core/classifier';
import { policyFor } from '../../core/registry';
import { reasons } from '../../core/safety';
import { initializeLanguage, language, t } from '../../ui/i18n';
import { englishReasons, englishPatterns } from '../../ui/english';

const messages = {
  ready: ['API 확인됨', '관측을 시작하면 이 페이지에서 발생하는 저장 호출을 집계합니다.'],
  partial: ['일부 제한', '브라우저 설정에 따라 일부 API가 보이지 않을 수 있습니다.'],
  blocked: ['확인 제한', '저장소 API가 보이지 않습니다. 사이트 권한을 확인하세요.'],
  unavailable: ['접근 불가', '일반 웹페이지에서 팝업을 다시 열어 주세요.'],
  denied: ['확인 실패', '사이트 권한을 확인하세요. 관측을 강제로 끝내려면 페이지를 새로고침하세요.'],
  unsupported: ['대상 외', '일반 HTTP·HTTPS 웹페이지에서 사용할 수 있습니다. 브라우저 내부 페이지와 확장 스토어는 제외됩니다.'],
  changed: ['탭 변경', '페이지가 바뀌었습니다. 현재 탭을 다시 확인하세요.'],
  running: ['관측 중', '팝업을 닫아도 집계합니다. 다시 열면 최신 결과가 표시됩니다.'],
  limited: ['관측 제한', '일부 관측이 누락될 수 있습니다. 페이지를 새로고침한 뒤 다시 시작하세요.'],
  safe: ['안전 모드', '저장 간격은 사이트가 정합니다. 관측만 계속합니다.'],
  stopped: ['관측 종료', '마지막 집계입니다. 다시 시작하면 0부터 집계합니다.'],
} as const;
const english: Record<keyof typeof messages, [string, string]> = {
  ready: ['APIs detected', 'Start monitoring to count storage calls on this page.'],
  partial: ['Limited', 'Browser settings may restrict some storage APIs.'],
  blocked: ['Unavailable', 'No storage APIs detected. Check site permissions.'],
  unavailable: ['Unavailable', 'Reopen this popup on a regular web page.'],
  denied: ['Access denied', 'Check site permissions. Reload the page to end monitoring.'],
  unsupported: ['Unsupported', 'Open an HTTP or HTTPS site outside browser pages and extension stores.'],
  changed: ['Tab changed', 'The page changed. Check this tab again.'],
  running: ['Monitoring', 'Monitoring continues after closing this popup. Reopen it for updated results.'],
  limited: ['Limited', 'Some calls may be missing. Reload the page and start again.'],
  safe: ['Safe mode', 'The site controls draft timing. Monitoring continues.'],
  stopped: ['Stopped', 'Final counts. A new session starts at zero.'],
};

const byId = (id: string) => document.getElementById(id)!;
const retry = document.querySelector<HTMLButtonElement>('#retry')!;
const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
const compare = document.querySelector<HTMLInputElement>('#compare')!;
const optimize = document.querySelector<HTMLInputElement>('#optimize')!;
const disable = document.querySelector<HTMLButtonElement>('#disable')!;
byId('version').textContent = 'v' + browser.runtime.getManifest().version;

function status(state: keyof typeof messages) {
  const [label, message] = (language === 'en' ? english : messages)[state];
  byId('message').textContent = message;
  byId('status').textContent = label;
  byId('status').dataset.state = state;
}

function renderMetrics(stats: Snapshot) {
  if (stats.automatic && stats.running) {
    byId('source').textContent = t('사이트 설정으로 시작했습니다. 관측 중지는 현재 문서에만 적용됩니다.', 'Started automatically. Stopping only affects this page.');
    byId('source').hidden = false;
  }
  const { pilot } = stats;
  if (pilot.state !== 'off' || pilot.writes) {
    const label = !stats.running ? t('종료','Stopped') : pilot.state === 'off' ? t('관측만','Monitor only') :
      pilot.state === 'paused' ? t('조정 중단','Timing disabled') : pilot.confirmed ?
        t('조정 후 저장 확인','Write confirmed after adjustment') : pilot.adjusted ?
        t('조정 후 저장 확인 중','Waiting for adjusted write') : pilot.state === 'active' ?
        t('대상 저장 확인 · 예약 경로 검증 대기','Write verified · Waiting for scheduler') :
        t('대상 저장 확인 중','Checking target writes');
    byId('pilot-status').textContent = label + t(' · 대상 저장 ' + pilot.writes + '회 · 예약 조정 ' + pilot.adjusted + '회',
      ' · Target writes ' + pilot.writes + ' · Adjusted ' + pilot.adjusted);
    if (pilot.pending) byId('pilot-status').append(t(' · 대기 ' + pilot.pending + '건', ' · Pending ' + pilot.pending));
    byId('pilot-status').hidden = false;
  }
  disable.hidden = !stats.running || (pilot.state !== 'active' && pilot.state !== 'waiting');
  if (pilot.reason) {
    byId('safety').textContent = t(reasons[pilot.reason], englishReasons[pilot.reason]) +
      (stats.running ? t(' 다시 적용하려면 관측을 중지한 뒤 실험을 선택하세요.', ' Stop monitoring and select the experiment to retry.') : '');
    byId('safety').hidden = false;
  }
  const info = classify(stats);
  byId('pattern').textContent = t(info.pattern, englishPatterns[info.pattern] ?? 'Unknown');
  byId('volume').textContent = info.exact + info.sampled ? size(info.bytes) : t('산출 전', 'No estimate');
  byId('coverage').textContent = t('직접 계산 ' + info.exact + ' · 추정 ' + info.sampled + ' · 미산출 ' + info.unknown,
    'Exact ' + info.exact + ' · Estimated ' + info.sampled + ' · Unknown ' + info.unknown);
  byId('simulation').textContent = t('가상 병합 시 감소 후보 ' + info.candidates + '건', 'Simulated reduction · ' + info.candidates + ' calls') + ' · ' + size(info.candidateBytes);
  byId('pace').textContent = Math.floor(stats.elapsedMs / 1000) + t('초 관측 · ', 's monitored · ') +
    (info.hourlyBytes === null ? t('1분 이상 표본이 필요합니다.', 'At least one minute needed.') : t('시간당 환산 ', 'Hourly estimate ') + size(info.hourlyBytes));
  byId('activity').textContent = t('30초 이상 유휴 중 ' + info.idle + '건 · 반복 ' + info.repeats + '건',
    'Idle ≥30s ' + info.idle + ' · Repeats ' + info.repeats) +
    (info.meanGap === null ? '' : t(' · 평균 간격 ', ' · Mean interval ') + info.meanGap + 'ms');
  const bg = stats.background;
  byId('background').textContent = t('숨긴 탭 요청 ' + bg.writes + '건 · 추정 ' + size(bg.bytes) + ' · 이 중 유휴 ' + bg.idle + '건',
    'Hidden tab ' + bg.writes + ' calls · Est. ' + size(bg.bytes) + ' · Idle ' + bg.idle);
  byId('background').classList.toggle('frequent', bg.idle >= 10);
  if (bg.idle >= 10) byId('background').append(t(' · 백그라운드 유휴 저장 반복', ' · Repeated background activity'));
  byId('breakdown').textContent = stores.map(key => {
    const row = stats.traffic[key];
    return key + ' ' + (row.exact + row.sampled ? size(row.bytes) : '—');
  }).join(' · ');
  if (stats.light) {
    byId('pattern').textContent = t('경량 진단', 'Light mode');
    byId('simulation').textContent = t('반복 분석은 상세 진단에서 사용할 수 있습니다.', 'Switch to detailed monitoring for repeat analysis.');
    byId('activity').textContent = t('30초 이상 유휴 중 ' + info.idle + '건', 'Idle ≥30s ' + info.idle + ' calls');
  }
  const db = stats.indexedDB;
  const pending = calls(db) - db.succeeded - db.failed;
  const coverage = info.coverage === null ? t('산출 대상 없음', 'No values submitted') :
    t('크기 산출률 ', 'Size coverage ') + info.coverage + '%';
  byId('quality').textContent = [
    stats.intact ? t('최상위 문서', 'Main document') : t('관측 일부 누락 가능', 'Monitoring incomplete'),
    coverage, pending ? t('미확정 ' + pending + '건', pending + ' pending') : '',
  ].filter(Boolean).join(' · ');
  const { localStorage: local, sessionStorage: session } = stats;
  byId('transactions').textContent = t('트랜잭션 완료 ' + stats.committed + ' · 중단 ' + stats.aborted + ' · 미확정 요청 ' + pending,
    'Transactions committed ' + stats.committed + ' · Aborted ' + stats.aborted + ' · Pending requests ' + pending);
  byId('duplicates').textContent = stats.compare
    ? t('Web Storage 동일 값 ', 'Web Storage duplicates ') + (local.duplicates + session.duplicates) +
      t(' / 비교 ', ' / checked ') + (local.compared + session.compared) + t('회','')
    : t('동일 값 비교 꺼짐','Duplicate check off');
  byId('shares').replaceChildren();
  byId('results').replaceChildren();
  byId('methods').replaceChildren();
  for (const key of stores) {
    const row = stats[key];
    const name = key === 'indexedDB' ? 'IndexedDB' : key;
    const segment = document.createElement('span');
    segment.style.flexGrow = String(stats.traffic[key].bytes);
    byId('shares').append(segment);
    const tr = document.createElement('tr');
    for (const value of [name, calls(row), row.succeeded, row.failed]) {
      const cell = document.createElement(typeof value === 'string' ? 'th' : 'td');
      cell.textContent = String(value);
      tr.append(cell);
    }
    byId('results').append(tr);
    const line = document.createElement('p');
    line.textContent = name + ' · ' + (key === 'indexedDB'
      ? 'put ' + row.sets + ' / add ' + row.adds + ' / delete '
      : 'setItem ' + row.sets + ' / removeItem ') + row.deletes + ' / clear ' + row.clears;
    byId('methods').append(line);
  }
  byId('metrics').hidden = false;
  byId('apis').hidden = true;
  compare.checked = stats.compare;
  status(!stats.running ? 'stopped' : !stats.intact ? 'limited' :
    pilot.state === 'paused' ? 'safe' : 'running');
}

const activeTab = async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0];
let selected: { id: number; url: string } | undefined;
let running = false;

async function refresh(command: Command = 'read') {
  if (toggle.disabled) return;
  retry.disabled = toggle.disabled = true;
  byId('source').hidden = byId('automation').hidden = true;
  disable.hidden = byId('safety').hidden = true;
  byId('pilot-status').hidden = byId('experiment').hidden = true;
  toggle.hidden = byId('options').hidden = byId('metrics').hidden = byId('apis').hidden = true;
  retry.textContent = t('다시 확인','Retry');
  byId('site').textContent = t('현재 탭','Current tab');
  byId('status').textContent = t('확인 중','Checking');
  byId('status').dataset.state = 'checking';
  byId('message').textContent = t('사이트를 확인하고 있습니다.','Checking this site.');
  try {
    const tab = await activeTab();
    if (command !== 'read' && (!selected || selected.id !== tab?.id ||
        ((command === 'start' || command === 'compare') && selected.url !== tab.url))) {
      return status('changed');
    }
    if (!tab) return status('unavailable');
    const result = await checkTab(
      activeTab,
      async (tabId, host, protocol) => {
        const [frame] = await browser.scripting.executeScript({
          target: { tabId }, func: inspectAPIs, args: [host, protocol],
        });
        return frame?.result;
      },
      import.meta.env.BROWSER, tab,
    );
    const site = tab.url && webSite(tab.url);
    const known = tab.url && siteFor(tab.url);
    if ('host' in result) byId('site').textContent = known ? sites[known].name : result.host;
    if (site && result.state === 'denied' && !tab.incognito) await showPolicy(site, () => refresh(), true);
    if (!('apis' in result) || tab.id == null || !tab.url || !site) return status(result.state);
    const policy = policyFor(tab.url, import.meta.env.BROWSER);
    const eligible = !!policy && result.apis.indexedDB;
    byId('review').textContent = policy ? t('정책 ', 'Policy ') + policy.revision +
      t(' · 검증일 ', ' · Reviewed ') + policy.reviewed : '';
    const enable = eligible && optimize.checked && (command === 'start' || command === 'compare');
    const stats = command === 'start' || command === 'compare'
      ? await browser.runtime.sendMessage({ type: 'manual-start', tabId: tab.id, origin: site.origin, command, enable })
      : (await browser.scripting.executeScript({
          target: { tabId: tab.id }, world: 'MAIN', func: control, args: [result.host, command, site.protocol],
        }))[0]?.result;
    const current = await activeTab();
    if (current?.id !== tab.id || current.url !== tab.url) return status('changed');
    if (stats !== null && !isSnapshot(stats)) return status('denied');
    if (command !== 'read' && (!stats || stats.running !== (command !== 'stop'))) return status('denied');
    selected = { id: tab.id, url: tab.url };
    running = stats?.running ?? false;
    if (known && !eligible) {
      byId('pilot-status').hidden = false;
      byId('pilot-status').textContent = t('진단 전용 · 이 환경은 조정 미지원', 'Monitor only · Timing unavailable here');
    }
    if (stats) renderMetrics(stats);
    else {
      for (const [api, ok] of Object.entries(result.apis)) {
        byId(api).textContent = ok ? t('확인됨','Detected') : t('확인 불가','Unavailable');
        byId(api).dataset.ok = String(ok);
      }
      byId('apis').hidden = false;
      status(result.state);
    }
    toggle.hidden = !running && result.state === 'blocked';
    byId('options').hidden = toggle.hidden || running;
    byId('experiment').hidden = !eligible || running;
    optimize.checked = false;
    toggle.textContent = running ? t('관측 중지','Stop monitoring') : t('관측 시작','Start monitoring');
    retry.textContent = running ? t('결과 갱신','Refresh results') : t('다시 확인','Retry');
    if (!tab.incognito) await showPolicy(site, () => refresh());
  } catch {
    status('denied');
  } finally {
    retry.disabled = toggle.disabled = false;
  }
}

retry.addEventListener('click', () => refresh());
disable.addEventListener('click', () => refresh('disable'));
toggle.addEventListener('click', () => refresh(running ? 'stop' : compare.checked ? 'compare' : 'start'));
byId('settings').addEventListener('click', () => browser.runtime.openOptionsPage());
void initializeLanguage().then(() => refresh());
