import { apply } from './action';
import { id, element, setText, cloneRow } from '../../ui/dom';
import { activity } from '../../core/activity';
import { renderQuality } from './quality';
import { readDaily, sessionId } from '../../core/daily';
import { available, cyclePrefix, cycleKey, grant } from '../../core/registry';
import { decision } from '../../core/history-limits';
import { cohort, compare } from '../../core/impact';
import { entry, HistoryIndex, type Entry, type Sort } from '../../core/ranking';
import { consent, dayKeys, dailyPrefix, day, excludePrefix, originPrefix, legacyPrefix, retentionWindow, retentionDays } from '../../core/history-schema';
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
  if (action !== 'allow' && !confirm(host + ' · ' + labelText(action + 'Prompt'))) return;
  try {
    await apply({ type: 'host-history', action, host });
    input('excludeHost').value = '';
    setText('notice', host + ' · ' + labelText('updated'));
  } catch { setText('notice', labelText('hostError')); }
}

function button(host: string, action: 'delete' | 'exclude' | 'allow') {
  const b = element('button');
  b.className = action === 'delete' ? 'danger' : 'secondary';
  b.textContent = action === 'delete' ? labelText('delete-history') : labelText(action);
  b.ariaLabel = host + ' ' + b.textContent;
  b.onclick = () => manage(host, action);
  return b;
}

function renderExcluded() {
  id('excluded').replaceChildren(...Array.from(exclusions).sort().map(host => {
    const div = element('div');
    div.className = 'rank';
    const name = element('strong');
    name.textContent = host;
    div.append(name, button(host, 'allow'));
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
    if (!old.delete(key)) (el as HTMLElement).dataset.key = key;
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] ?? null);
  });
  for (const el of old.values()) el.remove();
}

function tableRow(cells: string[]) {
  const tr = element('tr');
  for (const text of cells) tr.insertCell().textContent = text;
  return tr;
}

function chart(target: HTMLElement, days: string[], values: number[]) {
  const max = Math.max(...values, 1);
  sync(target, values.map((value, i) => ({
    key: [days[i], value, max].join('/'), build: () => {
      const bar = element('span');
      bar.dataset.amount = value < 0 ? '—' : size(value);
      bar.dataset.date = days[i]!.slice(5).replace('-', '/');
      if (value === max) bar.className = 'peak';
      bar.style.setProperty('--height', (value > 0 ? Math.max(2, value / max * 100) : 0) + '%');
      bar.ariaLabel = days[i] + ' · ' + bar.dataset.amount;
      bar.role = 'img';
      bar.tabIndex = 0;
      return bar;
    },
  })));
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
  const length = Number(period.value);
  const days = Array.from({ length }, (_, i) => day(i + 1 - length, end))
    .filter(d => d >= oldest);
  const mode = sort.value as Sort;
  const daily = (id('daily') as HTMLDetailsElement).open;
  const view = index.select(days, filter.value, mode, daily);
  const { ranking, values, calls, bytes, failures } = view;
  const profile = id('profile') as HTMLDialogElement;
  function inspect(host: string) {
    const a = activity(index.peers(host), host, days);
    if (!a.count || !ranking.some(r => r.host === host)) return profile.close();
    setText('address', host);
    for (const p of id('patterns').children)
      p.toggleAttribute('hidden', p.id !== a.pattern && !a.patterns.includes(p.id));
    setText('activeDays', a.measured + ' / ' + a.count);
    for (const key of ['average', 'middle', 'previous'] as const) {
      setText(key, a[key] == null ? '—' : size(a[key]!));
    }
    setText('above', a.above == null ? '—' : a.above + ' / ' + a.measured);
    setText('share', a.share == null ? '—' : number(a.share * 100) + '%');
    chart(id('pairs'), days, days.map(d => {
      const detail = index.buckets.get(host)?.get(d)?.item.detail;
      return detail ? detail.dbCompletedBytes + detail.localCompletedBytes : -1;
    }));
    showImpact(host);
    if (!profile.open) profile.showModal();
  }
  if (profile.open) inspect(id('address').textContent!);
  id('results').hidden = !ranking.length;
  id('empty').hidden = !!ranking.length;
  const expanded = (id('coverage') as HTMLDetailsElement).open;
  const rows = expanded || daily ? view.rows : [];
  if (expanded) renderQuality(rows, calls, failures, number);
  setText('calls', number(calls));
  setText('bytes', size(bytes));
  setText('failures', number(failures));
  chart(id('chart'), days, values);
  setText('from', days[0]!);
  setText('to', days.at(-1)!);

  const top = Math.max(1, ranking[0]?.value ?? 0);
  sync(id('ranking'), slice('rank', ranking, 8).map(({ host, value }) => ({
    key: [host, mode, value, top].join('/'), build: () => {
      const div = cloneRow(id('rankRow'));
      div.querySelector('strong')!.textContent = host;
      const meter = div.querySelector('meter')!;
      meter.max = top;
      meter.value = value ?? 0;
      const amount = div.querySelector('b')!;
      amount.textContent = value === null ? '—' : mode === 'repeat' ? number(value) + '%' :
        mode === 'idle' ? number(value) : size(value) + (mode === 'hour' ? labelText('perHour') : '');
      div.querySelector('summary')!.ariaLabel = host + labelText('actions');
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
    return { key: cells.join('/'), build: () => tableRow(cells) };
  }));
}

function showImpact(host: string) {
  const applicable = available(host, import.meta.env.BROWSER);
  const choice = id('policyChoice') as HTMLSelectElement;
  const last = choice.value;
  choice.hidden = applicable.length < 2;
  choice.replaceChildren(...applicable.map(p => new Option(grant(p), grant(p), false, grant(p) === last)));
  choice.onchange = () => showImpact(host);
  const policy = applicable[choice.selectedIndex];
  id('impact').hidden = !policy;
  setText('decision', '');
  if (!policy) return;
  const selected = index.cache.get(host)!.rows;
  const cache = reports.get(selected) ?? new Map<string, ReturnType<typeof compare>>();
  reports.set(selected, cache);
  const value = settings[cycleKey(grant(policy))];
  const cycle = sessionId(value) ? value : '';
  const mapping = settings[originPrefix + host];
  if (active && sessionId(mapping)) {
    const [limit, reason, span, sample] = decision(dayKeys(mapping), settings, policy, cycle);
    setText('decision', labelText('limit-' + reason, span, sample, limit));
  }
  const mode = id('cohort') as HTMLSelectElement;
  mode.onchange = choice.onchange;
  const key = cohort(policy, cycle) + mode.selectedIndex;
  if (!cache.has(key)) cache.set(key, compare(selected.flatMap(r => r.item.insight ? [r.item.insight] : []), policy, cycle,
    selected.some(({ item }) => item.partial || Object.keys(item.open).length), !!mode.selectedIndex));
  const { matched, result, days: paired, lower, verdict, outcomes, coverage, peak, consistent, daily } = cache.get(key)!;
  id('verdict').className = verdict;
  setText('verdict', labelText(verdict));
  const percent = (ratio: number) => number(100 * ratio) + '%';
  setText('distribution', matched ? labelText('distribution', percent(coverage), percent(peak / matched), percent(consistent / matched),
    percent(Math.min(...daily)), percent(Math.max(...daily))) : '');
  const hasActivity = outcomes.some(o => o?.calls || o?.other || o?.paused || o?.incomplete);
  id('outcomes').replaceChildren(...(hasActivity ? [labelText('diagnosis'), labelText('timing-requested')] : []).map((label, i) => {
    const o = outcomes[i];
    const cells = o ? [number(o.calls), number(o.calls - o.failed - o.pending), o.missing ? '—' : size(o.bytes),
      number(o.failed), number(o.pending), number(o.other), i ? percent(o.paused / o.segments) : '—'] : Array(7).fill('—');
    return tableRow([label, ...cells]);
  }));
  id('rates').hidden = !result;
  setText('sample', labelText('sampleCount', matched) +
    (result ? labelText('disclaimer') : labelText('required')));
  const delta = result ? (result.difference > 0 ? '+' : '') + number(result.difference) + '%' : '';
  setText('delta', delta);
  setText('effect', verdict === 'effective' ? delta : '');
  const unit = input('hundred');
  if (result) {
    const rates = [result.monitor, result.adjusted];
    function displayRates() {
      rates.forEach((n, i) => {
        const bar = i ? id('after') : id('before');
        bar.textContent = unit.checked ? number(n * 100) : n.toFixed(3);
        bar.style.setProperty('--width', n / Math.max(...rates) * 100 + '%');
      });
    }
    unit.onchange = displayRates;
    displayRates();
  } else unit.onchange = null;
  setText('actual', result ? labelText('comparison', lower, paired, number(result.beforeWrites),
    number(result.afterWrites), result.perMinute ? result.perMinute.map(size).join(' / ') : '—') : '');
}

export function initHistory() {
  number = new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format;
  const refresh = () => { pages.rank = pages.daily = 0; renderHistory(); };
  id('refine').onclick = () => {
    id('refine').ariaExpanded = String(!id('filters').toggleAttribute('hidden'));
  };
  function dismiss(event: Event) {
    const menu = document.querySelector<HTMLDetailsElement>('.rank details[open]');
    if (!menu) return;
    if ('key' in event) {
      if (event.key !== 'Escape') return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    } else if (!menu.contains(event.target as Node)) menu.open = false;
  }
  for (const type of ['click','focusin','keydown']) document.addEventListener(type, dismiss);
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
