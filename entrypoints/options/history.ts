import { id, element, setText } from '../../ui/dom';
import { activity } from '../../core/activity';
import { readDaily, sessionId, tracked } from '../../core/daily';
import { available, cyclePrefix, cycleKey, grant } from '../../core/registry';
import { cohort, compare } from '../../core/impact';
import { entry, HistoryIndex, type Entry, type Sort } from '../../core/ranking';
import { consent, dailyPrefix, day, excludePrefix, originPrefix, legacyPrefix, retentionWindow, retentionDays } from '../../core/history-schema';
import { size } from '../../core/size';
import { language, labelText } from '../../ui/i18n';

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
let settings: Record<string, unknown>;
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
    setText('notice', host + ' · ' + labelText('updated'));
  } catch { setText('notice', labelText('hostError')); }
}

function button(host: string, action: 'delete' | 'exclude' | 'allow') {
  const b = element('button');
  b.className = action === 'delete' ? 'danger' : 'secondary';
  b.textContent = action === 'delete' ? labelText('delete-history') :
    action === 'exclude' ? labelText('exclude') : labelText('allow');
  b.setAttribute('aria-label', host + ' ' + b.textContent);
  b.onclick = () => manage(host, action);
  return b;
}

function row(host: string) {
  const div = element('div');
  div.className = 'rank';
  const name = element('strong');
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
  const updates = keys ?? Object.keys(data);
  for (const k of updates) {
    const id = data[k];
    if (k.startsWith(originPrefix) && sessionId(id)) {
      const origin = k.slice(originPrefix.length);
      if (URL.canParse(origin) && new URL(origin).origin === origin) origins.set(id, origin);
    }
  }
  // An empty change list refreshes the calendar without rebuilding the daily index.
  let dirty = !keys?.length || keys.some(k => k.startsWith(legacyPrefix)), changed = !keys;
  if (dirty) {
    const keep = retentionWindow();
    const rows = Object.keys(data).filter(k => keep(k, legacyPrefix)).sort().reverse();
    id('legacy').hidden = !rows.length;
    id('oldRows').replaceChildren(...rows.map(k => {
      const item = readDaily(data[k]);
      const line = element('p');
      line.textContent = k.slice(legacyPrefix.length).replace(':', ' · ') + ' · ' +
        (item ? number(item.calls) + labelText('calls') + size(item.bytes) : '—');
      return line;
    }));
  }
  settings = data;
  active = sessionId(data[consent]);
  for (const key of updates) {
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
    } else if (key === consent || key.startsWith(cyclePrefix)) dirty = true;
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

let revision = 0;
async function showSegments(rows: Entry[], sessions: number, unfinished: number) {
  const current = ++revision;
  const counts = [sessions - unfinished, 0, unfinished, 0];
  const cells = id('segments').querySelectorAll('b');
  cells.forEach(el => el.textContent = '…');
  const pending = rows.filter(r => tracked(r.item)?.length);
  if (pending.length) {
    const data = await browser.storage.session.get(pending.map(r => r.key)).catch(() => null);
    if (data) await Promise.all(pending.map(async ({ key, item }) => {
      const tabs = data[key] as Record<string, number>;
      for (const receipt of tracked(item)!) {
        const tab = tabs?.[receipt];
        const live = tab != null && await browser.tabs.sendMessage(tab, receipt, { frameId: 0 }).catch(() => false);
        if (live === true) counts[1]!++;
        else counts[3]!++;
        counts[2]!--;
      }
    }));
  }
  if (revision === current) cells.forEach((el, i) => el.textContent = number(counts[i]!));
}

function quality(rows: Entry[], calls: number, failures: number) {
  let light = 0, sessions = 0, unfinished = 0, limited = 0;
  let requested = 0, completed = 0, unchanged = 0, untested = 0, unknown = 0;
  for (const { item } of rows) {
    const d = item.detail!;
    requested += item.bytes;
    completed += d.completed;
    unchanged += d.unchanged;
    untested += d.equalityUnknown;
    unknown += d.completedUnknown;
    sessions += item.sessions;
    unfinished += item.partial + Object.keys(item.open).length;
    light += item.detail?.lightSessions ?? 0;
    limited += item.detail?.limited ?? 0;
  }
  void showSegments(rows, sessions, unfinished);
  setText('quality', [
    labelText('totals', size(requested), number(completed), number(calls - failures - completed),
      number(unchanged), number(untested), number(unknown), number(sessions)),
    light ? labelText('lightCount', number(light)) : '',
    limited ? labelText('limitedCount', number(limited)) : '',
  ].filter(Boolean).join(' · '));
}

export function renderHistory() {
  enabled.checked = active;
  id('off').hidden = active;
  id('history').hidden = id('tools').hidden = !active && !entries.size;
  id('clear').hidden = !active && !origins.size && id('legacy').hidden;
  if (id('activity').hidden || document.hidden) return;
  const today = day(), oldest = day(1 - retentionDays);
  if (until.max !== today) {
    // The default follows today. Keep a historical end date within retention.
    if (until.value === until.max || until.value > today) until.value = today;
    else if (until.value && until.value < oldest) until.value = oldest;
    until.min = oldest;
    until.max = today;
  }
  id('refine').classList.toggle('filtered', !!filter.value || until.value !== today);
  const end = until.value && until.validity.valid ? new Date(until.value + 'T12:00:00') : new Date();
  const days = Array.from({ length: Number(period.value) }, (_, i) => day(i + 1 - Number(period.value), end))
    .filter(d => d >= oldest);
  const mode = sort.value as Sort;
  const view = index.select(days, filter.value, mode);
  const { ranking, values, calls, bytes, failures } = view;
  const profile = id('profile') as HTMLDialogElement;
  function inspect(host: string) {
    const a = activity(index.peers(host), host, days);
    if (!a.count || !ranking.some(r => r.host === host)) return profile.close();
    setText('address', host);
    for (const p of document.querySelectorAll<HTMLElement>('#patterns p')) p.hidden = p.id !== a.pattern;
    const more = id('morePatterns');
    more.hidden = a.patterns.length < 2;
    if (!profile.open || more.hidden) more.removeAttribute('open');
    more.lastElementChild!.replaceChildren(...a.patterns.slice(1).map(k => Object.assign(element('p'), { textContent: id(k).textContent })));
    setText('activeDays', a.measured + ' / ' + a.count);
    for (const key of ['average', 'middle', 'previous'] as const) {
      setText(key, a[key] == null ? '—' : size(a[key]!));
    }
    setText('above', a.above == null ? '—' : a.above + ' / ' + a.measured);
    setText('share', a.share == null ? '—' : number(a.share * 100) + '%');
    showImpact(host);
    if (!profile.open) profile.showModal();
  }
  if (profile.open) inspect(id('address').textContent!);
  id('results').hidden = !ranking.length;
  id('empty').hidden = !!ranking.length;
  const expanded = (id('coverage') as HTMLDetailsElement).open;
  const daily = (id('daily') as HTMLDetailsElement).open;
  const rows = expanded || daily ? view.rows : [];
  if (expanded) quality(rows, calls, failures);
  setText('calls', number(calls));
  setText('bytes', size(bytes));
  setText('failures', number(failures));
  const max = Math.max(...values, 1);
  sync(id('chart'), values.map((value, i) => ({
    key: [days[i], value, max].join('/'), build: () => {
      const bar = element('span');
      bar.dataset.amount = size(value);
      bar.dataset.date = days[i]!.slice(5).replace('-', '/');
      if (value === max) bar.className = 'peak';
      bar.style.height = (value ? Math.max(2, value / max * 100) : 0) + '%';
      bar.title = days[i] + ' · ' + size(value);
      return bar;
    },
  })));
  id('chart').classList.toggle('week', days.length <= 7);
  setText('from', days[0]!);
  setText('to', days.at(-1)!);

  const top = Math.max(1, ranking[0]?.value ?? 0);
  sync(id('ranking'), slice('rank', ranking, 8).map(({ host, value }) => ({
    key: [host, mode, value, top].join('/'), build: () => {
      const div = (id('rankRow') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement;
      div.querySelector('strong')!.textContent = host;
      const meter = div.querySelector('meter')!;
      meter.max = top;
      meter.value = value ?? 0;
      const amount = div.querySelector('b')!;
      amount.textContent = value === null ? '—' : mode === 'repeat' ? number(value) + '%' :
        mode === 'idle' ? number(value) : size(value) + (mode === 'hour' ? labelText('perHour') : '');
      div.querySelector('summary')!.setAttribute('aria-label', host + labelText('actions'));
      div.querySelector('details div')!.append(button(host, 'delete'), button(host, 'exclude'));
      return div;
    },
  })));
  id('ranking').onclick = event => {
    const view = (event.target as Element).closest('.inspect');
    if (view) inspect(view.textContent!);
  };
  if (!daily) id('rows').replaceChildren();
  else sync(id('rows'), slice('daily', rows, 25).map(({ date, host, item }) => {
    const cells = [date, host, number(item.calls), size(item.detail!.dbCompletedBytes + item.detail!.localCompletedBytes), number(item.detail!.completedUnknown), number(item.failures)];
    return { key: cells.join('/'), build: () => {
      const tr = element('tr');
      for (const value of cells) tr.insertCell().textContent = value;
      return tr;
    } };
  }));
}

function showImpact(host: string) {
  const applicable = available(host, import.meta.env.BROWSER);
  const choice = id('policyChoice') as HTMLSelectElement;
  const last = choice.value;
  choice.hidden = applicable.length < 2;
  choice.replaceChildren(...applicable.map(p => new Option(grant(p), grant(p), false, grant(p) === last)));
  choice.onchange = renderHistory;
  const policy = applicable[choice.selectedIndex];
  id('impact').hidden = !policy;
  if (!policy) return;
  const selected = index.cache.get(host)!.rows;
  const cache = reports.get(selected) ?? new Map<string, ReturnType<typeof compare>>();
  reports.set(selected, cache);
  const value = settings[cycleKey(grant(policy))];
  const cycle = sessionId(value) ? value : '';
  const mode = id('cohort') as HTMLSelectElement;
  mode.onchange = renderHistory;
  const key = cohort(policy, cycle) + mode.selectedIndex;
  if (!cache.has(key)) cache.set(key, compare(selected.flatMap(r => r.item.insight ? [r.item.insight] : []), policy, cycle,
    selected.some(({ item }) => item.partial || Object.keys(item.open).length), !!mode.selectedIndex));
  const { matched, result, days: paired, lower, verdict, outcomes, coverage, peak, consistent, daily } = cache.get(key)!;
  setText('verdict', labelText(verdict));
  const percent = (ratio: number) => number(100 * ratio) + '%';
  setText('distribution', matched ? labelText('distribution', percent(coverage), percent(peak / matched), percent(consistent / matched),
    percent(Math.min(...daily)), percent(Math.max(...daily))) : '');
  id('outcomes').replaceChildren(...[labelText('diagnosis'), labelText('timing-requested')].map((label, i) => {
    const tr = element('tr'), o = outcomes[i];
    const cells = o ? [number(o.calls), number(o.calls - o.failed - o.pending), o.missing ? '—' : size(o.bytes),
      number(o.failed), number(o.pending), number(o.other), i ? percent(o.paused / o.segments) : '—'] : Array(7).fill('—');
    for (const text of [label, ...cells]) tr.insertCell().textContent = text;
    return tr;
  }));
  id('rates').hidden = !result;
  setText('sample', labelText('sampleCount', matched) +
    (result ? labelText('disclaimer') : labelText('required')));
  setText('before', result?.monitor.toFixed(3) ?? '');
  setText('after', result?.adjusted.toFixed(3) ?? '');
  setText('delta', result ? (result.difference > 0 ? '+' : '') + number(result.difference) + '%' : '');
  setText('effect', verdict === 'effective' && result ? number(result.difference) + '%' : '');
  setText('actual', result ? labelText('comparison', lower, paired, number(result.beforeWrites),
    number(result.afterWrites), result.perMinute ? result.perMinute.map(size).join(' / ') : '—') : '');
}

export function initHistory() {
  number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format;
  const refresh = () => { pages.rank = pages.daily = 0; renderHistory(); };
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
  id('daily').ontoggle = id('coverage').ontoggle = renderHistory;
  filter.oninput = refresh;
  until.onchange = period.onchange = sort.onchange = refresh;
  id('reset').onclick = () => { filter.value = ''; until.value = day(); period.value = '7'; refresh(); };
  id('excludeForm').onsubmit = event => {
    event.preventDefault();
    const host = input('excludeHost').value.trim().toLowerCase();
    void manage(host, (event as SubmitEvent).submitter?.id === 'removeScope' ? 'delete' : 'exclude');
  };
}
