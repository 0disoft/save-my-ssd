import { activity } from '../../core/activity';
import { readDaily, sessionId } from '../../core/daily';
import { policies, grant } from '../../core/registry';
import { compare } from '../../core/impact';
import { entry, HistoryIndex, type Entry, type Sort } from '../../core/ranking';
import { consent, dailyPrefix, day, excludePrefix, originPrefix, legacyPrefix, recent } from '../../core/history';
import { size } from '../../core/classifier';
import { language, labelText, t } from '../../ui/i18n';

const id = (name: string) => document.getElementById(name)!;
const input = (name: string) => id(name) as HTMLInputElement;
let number: (n: number) => string;
const enabled = input('enabled'), filter = input('filter'), until = input('until');
const period = id('period') as HTMLSelectElement, sort = id('sort') as HTMLSelectElement;
const pages = { rank: 0, daily: 0 };
let index = new HistoryIndex();
const entries = new Map<string, Entry>();
const origins = new Map<string, string>();
const exclusions = new Set<string>();
let active = false;
const reports = new WeakMap<Entry[], Map<string, ReturnType<typeof compare>>>();

function slice<T>(type: keyof typeof pages, list: T[], limit: number) {
  const length = Math.ceil(list.length / limit);
  const page = pages[type] = Math.min(pages[type], Math.max(0, length - 1));
  const label = id(type + 'Page');
  label.parentElement!.hidden = length <= 1;
  label.textContent = (page + 1) + ' / ' + length;
  for (const dir of ['Prev', 'Next']) {
    const button = id(type + dir) as HTMLButtonElement;
    const delta = dir === 'Prev' ? -1 : 1;
    button.disabled = page + delta < 0 || page + delta >= length;
    button.onclick = () => { pages[type] += delta; renderHistory(); };
  }
  return list.slice(page * limit, (page + 1) * limit);
}

async function manage(host: string, action: 'delete' | 'exclude' | 'allow') {
  const question = action === 'exclude' ? labelText('excludePrompt') :
    labelText('deletePrompt');
  if (action !== 'allow' && !confirm(host + ' · ' + question)) return;
  try {
    if (!await browser.runtime.sendMessage({ type: 'host-history', action, host })) throw Error();
    input('excludeHost').value = '';
    id('notice').textContent = host + ' · ' + labelText('updated');
  } catch { id('notice').textContent = labelText('hostError'); }
}

function button(host: string, action: 'delete' | 'exclude' | 'allow') {
  const b = document.createElement('button');
  b.className = action === 'delete' ? 'danger' : 'secondary';
  b.textContent = action === 'delete' ? labelText('delete-history') :
    action === 'exclude' ? t('기록 제외', 'Exclude') : t('제외 해제', 'Allow');
  b.setAttribute('aria-label', host + ' ' + b.textContent);
  b.onclick = () => manage(host, action);
  return b;
}

function row(host: string) {
  const div = document.createElement('div');
  div.className = 'rank';
  const name = document.createElement('strong');
  name.textContent = host;
  div.append(name);
  return div;
}

function renderExcluded() {
  id('excluded').replaceChildren(...Array.from(exclusions).sort().map(host => {
    const div = row(host);
    div.append(button(host, 'allow'));
    return div;
  }));
}

export function updateHistory(data: Record<string, unknown>, keys?: string[]) {
  // A new mapping arrives with its first daily row. Only removals or
  // replacements can invalidate the ownership of already indexed rows.
  if (keys?.some(k => k.startsWith(originPrefix) && (!sessionId(data[k]) ||
      [...origins.values()].includes(k.slice(originPrefix.length))))) keys = undefined;
  if (!keys) {
    index = new HistoryIndex();
    entries.clear(); exclusions.clear(); origins.clear();
  }
  for (const k of keys ?? Object.keys(data)) {
    const id = data[k];
    if (k.startsWith(originPrefix) && sessionId(id)) {
      const origin = k.slice(originPrefix.length);
      if (URL.canParse(origin) && new URL(origin).origin === origin) origins.set(id, origin);
    }
  }
  if (!keys || keys.some(k => k.startsWith(legacyPrefix))) {
    const rows = Object.keys(data).filter(k => k.startsWith(legacyPrefix) && recent(k)).sort().reverse();
    id('legacy').hidden = !rows.length;
    id('oldRows').replaceChildren(...rows.map(k => {
      const item = readDaily(data[k]);
      const line = document.createElement('p');
      line.textContent = k.slice(legacyPrefix.length).replace(':', ' · ') + ' · ' +
        (item ? number(item.calls) + t('회 · ', ' calls · ') + size(item.bytes) : '—');
      return line;
    }));
  }
  let dirty = !keys, changed = !keys;
  active = sessionId(data[consent]);
  for (const key of keys ?? Object.keys(data)) {
    if (key.startsWith(excludePrefix)) {
      changed = true;
      const host = key.slice(excludePrefix.length);
      if (data[key]) exclusions.add(host);
      else exclusions.delete(host);
    } else if (key.startsWith(dailyPrefix)) {
      dirty = true;
      const item = entry(key, data[key], origins);
      const row = item ?? entries.get(key);
      if (row) index.update(row.host, row.date, item ?? undefined);
      if (item) entries.set(key, item);
      else entries.delete(key);
    } else if (key === consent) dirty = true;
  }
  if (changed) renderExcluded();
  if (dirty) renderHistory();
}

// Preserve the focused row when a different host finishes monitoring.
function sync(container: HTMLElement, items: { key: string; build: () => HTMLElement }[]) {
  const old = new Map(Array.from(container.children, e => [(e as HTMLElement).dataset.key, e]));
  items.forEach(({ key, build }, i) => {
    const el = old.get(key) ?? build();
    (el as HTMLElement).dataset.key = key;
    old.delete(key);
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] ?? null);
  });
  for (const el of old.values()) el.remove();
}

export function renderHistory() {
  enabled.checked = active;
  id('off').hidden = active;
  id('history').hidden = id('tools').hidden = !active && !entries.size;
  id('clear').hidden = !active && !entries.size && id('legacy').hidden;
  if (id('activity').hidden || document.hidden) return;
  id('refine').classList.toggle('filtered', !!filter.value || until.value !== day());
  const end = until.value && until.validity.valid ? new Date(until.value + 'T12:00:00') : new Date();
  const oldest = day(-29);
  const days = Array.from({ length: Number(period.value) }, (_, i) => day(i + 1 - Number(period.value), end))
    .filter(d => d >= oldest);
  const values = days.map(() => 0);
  const mode = sort.value as Sort;
  const { rows, ranking } = index.select(days, filter.value, mode);
  const profile = id('profile') as HTMLDialogElement;
  function inspect(host: string) {
    const a = activity(index.peers(host), host, days);
    if (!a.count || !ranking.some(r => r.host === host)) return profile.close();
    id('address').textContent = host;
    for (const p of document.querySelectorAll<HTMLElement>('#patterns p')) p.hidden = p.id !== a.pattern;
    id('activeDays').textContent = a.measured + ' / ' + a.count;
    for (const key of ['average', 'middle', 'previous'] as const) {
      id(key).textContent = a[key] == null ? '—' : size(a[key]!);
    }
    id('above').textContent = a.above == null ? '—' : a.above + ' / ' + a.measured;
    id('share').textContent = a.share == null ? '—' : number(a.share * 100) + '%';
    if (!profile.open) profile.showModal();
  }
  if (profile.open) inspect(id('address').textContent!);
  let calls = 0, bytes = 0, failures = 0, light = 0, sessions = 0, unfinished = 0, limited = 0;
  let requested = 0, completed = 0, unchanged = 0, untested = 0, unknown = 0;
  for (const { date, item } of rows) {
    const d = item.detail!;
    const amount = d.dbCompletedBytes + d.localCompletedBytes;
    requested += item.bytes;
    completed += d.completed;
    unchanged += d.unchanged;
    untested += d.equalityUnknown;
    unknown += d.completedUnknown;
    const index = days.indexOf(date);
    values[index] = values[index]! + amount;
    calls += item.calls;
    bytes += amount;
    failures += item.failures;
    sessions += item.sessions;
    unfinished += item.partial + Object.keys(item.open).length;
    light += item.detail?.lightSessions ?? 0;
    limited += item.detail?.limited ?? 0;
  }
  id('results').hidden = !rows.length;
  id('empty').hidden = Boolean(rows.length);
  id('quality').textContent = [
    t('요청량 ', 'Requested ') + size(requested), t('완료 ', 'Completed ') + number(completed),
    t('미확정 ', 'Pending ') + number(calls - failures - completed),
    labelText('unchanged') + number(unchanged), labelText('not-compared') + number(untested),
    labelText('unknown') + number(unknown),
    labelText('segments') + number(sessions),
    light ? t('경량 ' + number(light) + '회', number(light) + ' light sessions') : '',
    unfinished ? t('종료 미확인 ' + number(unfinished) + '회 (중간 집계 포함)', number(unfinished) + ' not confirmed closed (partial totals included)') : '',
    limited ? t('관측 제한 ' + number(limited) + '회', number(limited) + ' limited') : '',
  ].filter(Boolean).join(' · ');
  id('calls').textContent = number(calls);
  id('bytes').textContent = size(bytes);
  id('failures').textContent = number(failures);
  const max = Math.max(...values, 1);
  sync(id('chart'), values.map((value, i) => ({
    key: [days[i], value, max].join('/'), build: () => {
      const bar = document.createElement('span');
      bar.dataset.amount = size(value);
      bar.dataset.date = days[i]!.slice(5).replace('-', '/');
      if (value === max) bar.className = 'peak';
      bar.style.height = (value ? Math.max(2, value / max * 100) : 0) + '%';
      bar.title = days[i] + ' · ' + size(value);
      return bar;
    },
  })));
  id('chart').classList.toggle('week', days.length <= 7);
  id('from').textContent = days[0]!;
  id('to').textContent = days.at(-1)!;

  const top = Math.max(1, ranking[0]?.value ?? 0);
  sync(id('ranking'), slice('rank', ranking, 8).map(({ host, value }) => ({
    key: [host, mode, value, top].join('/'), build: () => {
      const div = row(host);
      const view = document.createElement('button');
      view.className = 'inspect';
      view.setAttribute('aria-haspopup', 'dialog');
      view.append(div.firstChild!);
      div.append(view);
      const meter = document.createElement('meter');
      meter.max = top;
      meter.value = value ?? 0;
      meter.setAttribute('aria-hidden', 'true');
      const amount = document.createElement('b');
      amount.textContent = value === null ? '—' : mode === 'repeat' ? number(value) + '%' :
        mode === 'idle' ? number(value) : size(value) + (mode === 'hour' ? t('/시간', '/h') : '');
      const more = document.createElement('details');
      more.name = 'actions';
      const summary = document.createElement('summary');
      summary.textContent = '•••';
      summary.setAttribute('aria-label', host + t(' 관리', ' actions'));
      const actions = document.createElement('div');
      actions.append(button(host, 'delete'), button(host, 'exclude'));
      more.append(summary, actions);
      div.append(meter, amount, more);
      return div;
    },
  })));
  id('ranking').onclick = event => {
    const view = (event.target as Element).closest('.inspect');
    if (view) inspect(view.textContent!);
  };
  sync(id('rows'), slice('daily', rows, 25).map(({ date, host, item }) => {
    const cells = [date, host, number(item.calls), size(item.detail!.dbCompletedBytes + item.detail!.localCompletedBytes), number(item.detail!.completedUnknown), number(item.failures)];
    return { key: cells.join('/'), build: () => {
      const tr = document.createElement('tr');
      for (const value of cells) tr.insertCell().textContent = value;
      return tr;
    } };
  }));
  const applicable = policies.filter(p => p.enabled && p.browser === import.meta.env.BROWSER &&
    ranking.some(r => r.host === new URL(p.url).origin));
  const choice = id('policyChoice') as HTMLSelectElement;
  const last = choice.value;
  choice.hidden = applicable.length < 2;
  choice.replaceChildren(...applicable.map(p => new Option(grant(p), grant(p), false, grant(p) === last)));
  choice.onchange = renderHistory;
  const policy = applicable[choice.selectedIndex];
  id('impact').hidden = !policy;
  if (!policy) {
    id('impactHost').textContent = '';
    id('outcomes').replaceChildren();
    return;
  }
  const host = new URL(policy.url).origin;
  id('impactHost').textContent = host;
  const selected = index.cache.get(host)!.rows;
  const cache = reports.get(selected) ?? new Map<string, ReturnType<typeof compare>>();
  reports.set(selected, cache);
  const key = grant(policy);
  if (!cache.has(key)) cache.set(key, compare(selected.flatMap(r => r.item.insight ? [r.item.insight] : []), policy));
  const { matched, result, days: paired, lower, verdict, outcomes } = cache.get(key)!;
  id('verdict').textContent = labelText(verdict);
  id('outcomes').replaceChildren(...[labelText('detailed'), labelText('timing-requested')].map((label, i) => {
    const tr = document.createElement('tr'), o = outcomes[i];
    const rate = (n: number, d: number) => number(100 * n / d) + '%';
    const cells = o ? [number(o.calls), rate(o.failed, o.calls), rate(o.pending, o.calls),
      i ? rate(o.paused, o.segments) : '—'] : ['—','—','—','—'];
    for (const text of [label, ...cells]) tr.insertCell().textContent = text;
    return tr;
  }));
  id('rates').hidden = !result;
  id('sample').textContent = t('모드별 비교 표본 ' + matched + '회', matched + ' matched sessions per mode') +
    (result ? labelText('disclaimer') : labelText('required'));
  id('before').textContent = result?.monitor.toFixed(3) ?? '';
  id('after').textContent = result?.adjusted.toFixed(3) ?? '';
  id('delta').textContent = result ? (result.difference > 0 ? '+' : '') + number(result.difference) + '%' : '';
  id('actual').textContent = result ? labelText('lower') + lower + ' / ' + paired + ' · ' + labelText('writes') +
    number(result.beforeWrites) + ' / ' + number(result.afterWrites) +
    labelText('perMinute') +
    (result.perMinute ? result.perMinute.map(size).join(' / ') : '—') : '';
}

export function initHistory() {
  number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format;
  const refresh = () => { pages.rank = pages.daily = 0; renderHistory(); };
  document.addEventListener('visibilitychange', renderHistory);
  until.max = day();
  until.min = day(-29);
  until.value = day();
  id('refine').onclick = () => {
    const filters = id('filters');
    filters.hidden = !filters.hidden;
    id('refine').setAttribute('aria-expanded', String(!filters.hidden));
  };
  function dismiss(event: Event) {
    const menu = document.querySelector<HTMLDetailsElement>('.rank details[open]');
    if (menu && !menu.contains(event.target as Node)) menu.open = false;
  }
  document.addEventListener('click', dismiss);
  document.addEventListener('focusin', dismiss);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const menu = document.querySelector<HTMLDetailsElement>('.rank details[open]');
    if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
  });
  filter.oninput = refresh;
  until.onchange = period.onchange = sort.onchange = refresh;
  id('reset').onclick = () => { filter.value = ''; until.value = day(); period.value = '7'; refresh(); };
  id('excludeForm').onsubmit = event => {
    event.preventDefault();
    const host = input('excludeHost').value.trim().toLowerCase();
    void manage(host, (event as SubmitEvent).submitter?.id === 'removeScope' ? 'delete' : 'exclude');
  };
}
