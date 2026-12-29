import { tracked } from '../../core/daily';
import type { Entry } from '../../core/ranking';
import { size } from '../../core/size';
import { id, setText } from '../../ui/dom';
import { labelText } from '../../ui/i18n';

type FormatNumber = (value: number) => string;

let revision = 0;

export function renderQuality(rows: Entry[], calls: number, failures: number, number: FormatNumber) {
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
    light += d.lightSessions;
    limited += d.limited;
  }

  async function showSegments() {
    const current = ++revision;
    const counts = [sessions - unfinished, 0, unfinished, 0];
    const cells = id('segments').querySelectorAll('b');
    cells.forEach(el => el.textContent = '…');
    const pending = rows.filter(r => tracked(r.item)?.length);
    const data = pending.length && await browser.storage.session.get(pending.map(r => r.key)).catch(() => null);
    if (data) await Promise.all(pending.map(async ({ key, item }) => {
      const tabs = data[key] as Record<string, number>;
      for (const receipt of tracked(item)!) {
        if (current !== revision) return;
        const tab = tabs?.[receipt];
        const live = tab != null && await browser.tabs.sendMessage(tab, receipt, { frameId: 0 }).catch(() => false);
        counts[live === true ? 1 : 3]!++;
        counts[2]!--;
      }
    }));
    if (revision === current) cells.forEach((el, i) => el.textContent = number(counts[i]!));
  }
  void showSegments();
  setText('quality', [
    labelText('totals', size(requested), number(completed), number(calls - failures - completed),
      number(unchanged), number(untested), number(unknown), number(sessions)),
    light ? labelText('lightCount', number(light)) : '',
    limited ? labelText('limitedCount', number(limited)) : '',
  ].filter(Boolean).join(' · '));
}
