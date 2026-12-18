import { id, setText } from '../../ui/dom';
import { checkTab, inspectAPIs } from '../../readiness';
import { names, type Host } from '../../sites';
import { webSite } from '../../adapters/generic';
import { showPolicy } from './policy';
import { control, type Command, type Snapshot } from '../../core/observer';
import { calls, isSnapshot, stores } from '../../core/metrics';
import { increments, plateau } from '../../core/simulation';
import { candidate, classify, nextStep, size } from '../../core/classifier';
import { available, blockKey, grant, policyFor } from '../../core/registry';
import { initializeLanguage, labelText } from '../../ui/i18n';

type Status = 'saved' | 'ready' | 'partial' | 'blocked' | 'unavailable' | 'denied' | 'unsupported' | 'changed' | 'running' | 'limited' | 'safe' | 'stopped';

const retry = id('retry') as HTMLButtonElement;
const toggle = id('toggle') as HTMLButtonElement;
const compare = id('compare') as HTMLInputElement;
const optimize = id('optimize') as HTMLInputElement;
const disable = id('disable') as HTMLButtonElement;
setText('version', 'v' + browser.runtime.getManifest().version);

function status(state: Status) {
  const copy = id('state-' + state);
  setText('message', copy.lastElementChild!.textContent);
  setText('status', copy.firstElementChild!.textContent);
  id('status').dataset.state = state;
}

// A completed timer is not a receipt for the draft it scheduled.
function timingLabel({running, automatic, pilot}: Snapshot) {
  if (!running) return labelText('stopped');
  if (pilot.state === 'off') return labelText('monitor-only');
  if (pilot.state === 'paused') return labelText('timing-disabled');
  if (pilot.pending) return labelText('waitingCount', pilot.pending);
  if (pilot.confirmed) return labelText('confirmed');
  if (pilot.adjusted) return labelText('waiting');
  if (pilot.state === 'waiting') return labelText('checking');
  return automatic && (id('mode') as HTMLSelectElement).value === 'adaptive'
    ? labelText('adaptive') : labelText('verified');
}

function renderMetrics(stats: Snapshot, eligible: boolean) {
  if (stats.automatic && stats.running) {
    setText('source', stats.pilot.targetOnly ? labelText('db-only') : labelText('automatic'));
    id('source').hidden = false;
  }
  const { pilot } = stats;
  if (pilot.state !== 'off' || pilot.writes) {
    setText('pilot-status', timingLabel(stats));
    setText('writes', String(pilot.writes));
    setText('adjusted', String(pilot.adjusted));
    setText('merges', pilot.merges ? String(pilot.merges) : '');
    id('pilot-counts').hidden = false;
    id('pilot-status').hidden = false;
  }
  disable.hidden = !stats.running || (pilot.state !== 'active' && pilot.state !== 'waiting');
  if (pilot.reason) {
    setText('safety', id('reason-' + pilot.reason).textContent);
    id('safety').hidden = false;
  }
  const info = classify(stats);
  setText('pattern', labelText(info.pattern));
  setText('volume', info.exact + info.sampled ? size(info.bytes) : labelText('no-estimate'));
  setText('coverage', labelText('measurements', info.exact, info.sampled, info.unknown));
  setText('simulation', labelText('candidateCount', info.candidates) + ' · ' + size(info.candidateBytes));
  const v = stats.simulation;
  id('intervals').hidden = !v;
  if (v) increments(v).forEach(({ count, bytes, extra }, i) => {
    const row = id('bins').children[i]!;
    row.children[1]!.textContent = String(count);
    row.children[2]!.textContent = size(bytes);
    row.children[3]!.textContent = extra == null ? '—' : '+' + size(extra);
  });
  setText('also', info.patterns.slice(1).map(k => labelText(k)).join(' · '));
  setText('pace', Math.floor(stats.elapsedMs / 1000) + labelText('s-monitored') +
    (info.hourlyBytes === null ? labelText('minute') : labelText('hourly-estimate') + size(info.hourlyBytes)));
  setText('activity', labelText('repetitions', info.idle, info.repeats) +
    (info.meanGap === null ? '' : labelText('mean-interval') + info.meanGap + 'ms'));
  const bg = stats.background;
  setText('background', labelText('backgroundTotals', bg.writes, size(bg.bytes), bg.idle));
  id('background').classList.toggle('frequent', bg.idle >= 10);
  if (bg.idle >= 10) id('background').append(labelText('repeated'));
  const done = stats.traffic.indexedDB.completedBytes + stats.traffic.localStorage.completedBytes;
  setText('done', !done && (stats.traffic.localStorage.unknown || stats.traffic.indexedDB.unknown) ? '—' : size(done));
  setText('breakdown', stores.map(key => {
    const row = stats.traffic[key];
    return key + ' ' + (row.exact + row.sampled ? size(row.bytes) : '—');
  }).join(' · '));
  if (stats.light) {
    setText('pattern', labelText('light-mode'));
    setText('simulation', labelText('detailedHint'));
    setText('activity', labelText('idleCount', info.idle));
  }
  const db = stats.indexedDB;
  const pending = calls(db) - db.succeeded - db.failed;
  const coverage = info.coverage === null ? labelText('noValues') :
    labelText('size-coverage') + info.coverage + '%';
  setText('quality', [
    stats.intact ? labelText('main-document') : labelText('incomplete'),
    coverage, pending ? labelText('pendingCount', pending) : '',
  ].filter(Boolean).join(' · '));
  const { localStorage: local, sessionStorage: session } = stats;
  setText('transactions', labelText('transactionCount', stats.committed, stats.aborted, pending));
  setText('duplicates', stats.compare ? labelText('comparison', local.duplicates + session.duplicates,
    local.compared + session.compared) : labelText('unchecked'));
  let total = 0, failed = 0;
  for (const [i, key] of stores.entries()) {
    const row = stats[key];
    total += calls(row);
    failed += row.failed;
    (id('shares').children[i] as HTMLElement).style.flexGrow = String(stats.traffic[key].bytes);
    const tr = id('results').children[i]!;
    [calls(row), row.succeeded, row.failed].forEach((n, j) => tr.children[j + 1]!.textContent = String(n));
    const methods = id('methods').children[i]!.children;
    [row.sets, row.adds, row.deletes, row.clears].forEach((n, j) => methods[j + 1]!.textContent = String(n));
  }
  const complete = stats.intact && !pending && !info.unknown && !failed && !stats.aborted && !pilot.pending;
  if (!complete && info.pattern !== 'errors') {
    setText('pattern', labelText('incomplete'));
    setText('also', '');
  }
  const source = !eligible && candidate(stats, complete);
  if (source) setText('pattern', labelText('costly', source, size(stats.traffic[source].candidateBytes)));
  const step = nextStep(stats, info.pattern, eligible, complete, total, !id('automation').hidden);
  const action = labelText(step ? 'action-' + step : 'details');
  if (id('action').textContent !== action) id('analysis').scrollTop = 0;
  setText('action', action);
  setText('why', step ? labelText('why-' + step) : '');
  const limit = v && plateau(v, complete);
  setText('limit', limit ? labelText('plateau', limit) : '');
  setText('calls', total.toLocaleString());
  setText('errors', String(failed));
  id('metrics').hidden = !!pilot.targetOnly;
  id('apis').hidden = true;
  compare.checked = stats.compare;
  status(!stats.running ? 'stopped' : !stats.intact ? 'limited' :
    pilot.state === 'paused' ? 'safe' : 'running');
  if (stats.running && stats.intact && pilot.state === 'active')
    setText('status', pilot.pending ? labelText('timing') : pilot.adjusted ? labelText('adjusted') : labelText('native'));
}

const activeTab = async () => (await browser.tabs.query({ active: true, currentWindow: true }))[0];
let selected: { id: number; url: string } | undefined;
let running = false;

async function refresh(command: Command = 'read') {
  if (toggle.disabled) return;
  retry.disabled = toggle.disabled = true;
  id('source').hidden = id('automation').hidden = true;
  disable.hidden = id('safety').hidden = true;
  id('pilot-counts').hidden = id('pilot-status').hidden = id('experiment').hidden = true;
  toggle.hidden = id('options').hidden = id('metrics').hidden = id('apis').hidden = true;
  setText('site', labelText('current-tab'));
  setText('status', '…');
  id('status').dataset.state = 'checking';
  setText('message', labelText('checkingSite'));
  try {
    const tab = await activeTab();
    if (command !== 'read' && (!selected || selected.id !== tab?.id ||
        ((command === 'start' || command === 'compare') && selected.url !== tab.url))) {
      return status('changed');
    }
    if (!tab) return status('unavailable');
    const engine = import.meta.env.BROWSER;
    const result = await checkTab(
      activeTab,
      async (tabId, host, protocol) => {
        const [frame] = await browser.scripting.executeScript({
          target: { tabId }, func: inspectAPIs, args: [host, protocol],
        });
        return frame?.result;
      },
      engine, tab,
    );
    const site = tab.url && webSite(tab.url);
    const known = site && site.protocol === 'https:' && site.host as Host;
    if ('host' in result) setText('site', known && Object.hasOwn(names,known) ? names[known] : result.host);
    if (site && result.state === 'denied' && !tab.incognito) await showPolicy(site, () => refresh(), true);
    if (!('apis' in result) || tab.id == null || !tab.url || !site) return status(result.state);
    const policy = policyFor(tab.url, engine);
    const key = policy && blockKey(grant(policy));
    const locked = key && (await browser.storage.local.get(key))[key];
    const eligible = !!policy && !locked && result.apis[policy.storage??'indexedDB'];
    setText('review', policy ? labelText('policy') + policy.revision +
      labelText('reviewed') + policy.reviewed : '');
    const enable = eligible && optimize.checked && (command === 'start' || command === 'compare');
    const stats = command === 'start' || command === 'compare'
      ? await browser.runtime.sendMessage({ type: 'manual-start', tabId: tab.id, origin: site.origin, command, approval: enable && policy ? grant(policy) : null })
      : (await browser.scripting.executeScript({
          target: { tabId: tab.id }, world: 'MAIN', func: control, args: [result.host, command, site.protocol],
        }))[0]?.result;
    const saved = !tab.incognito && await showPolicy(site, () => refresh(), false, eligible);
    const current = await activeTab();
    if (current?.id !== tab.id || current.url !== tab.url) {
      id('automation').hidden = true;
      return status('changed');
    }
    // Off-route monitoring uses the first runtime for this origin, without timing approval.
    if (stats !== null && !isSnapshot(stats, (policy ?? available(site.origin, engine)[0])?.storage === 'localStorage'))
      return status('denied');
    if (command !== 'read' && (!stats || stats.running !== (command !== 'stop'))) return status('denied');
    selected = { id: tab.id, url: tab.url };
    running = stats?.running ?? false;
    if (stats) renderMetrics(stats, eligible);
    else {
      for (const [api, ok] of Object.entries(result.apis)) {
        setText(api, ok ? labelText('detected') : labelText('unavailable'));
        id(api).dataset.ok = String(ok);
      }
      id('apis').hidden = false;
      status(saved ? 'saved' : result.state);
    }
    if (!eligible) {
      id('pilot-status').hidden = false;
      setText('pilot-status', locked ? id('reason-locked').textContent :
        known === 'chatgpt.com' && !policy ? labelText('draft-scope') : labelText('unsupported'));
    }
    toggle.hidden = !running && result.state === 'blocked';
    id('options').hidden = toggle.hidden || running;
    id('experiment').hidden = !eligible || running;
    optimize.checked = false;
    toggle.textContent = running ? labelText('stop-monitoring') : labelText('start-monitoring');
    retry.textContent = running ? labelText('refresh-results') : labelText('retry');
  } catch {
    status('denied');
  } finally {
    retry.disabled = toggle.disabled = false;
  }
}

retry.addEventListener('click', () => refresh());
disable.addEventListener('click', () => refresh('disable'));
toggle.addEventListener('click', () => refresh(running ? 'stop' : compare.checked ? 'compare' : 'start'));
id('settings').addEventListener('click', () => browser.runtime.openOptionsPage());
void initializeLanguage().then(() => refresh());
