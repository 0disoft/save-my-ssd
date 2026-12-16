import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, firefox } from 'playwright';
import { observe, control } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';

const realtime = process.argv.includes('--realtime');
const hours = process.argv.includes('--day') ? 24 : 8;
const tabs = Number(process.env.SMS_SOAK_TABS ?? 3);
assert.ok([1,3,10].includes(tabs));
assert.ok(!realtime || hours===8,'24h is accelerated only');
const interval = realtime ? 10 : 600;
const started = Date.now();
const until = async ms => { if (realtime) await delay(Math.max(0, ms - Date.now())); };

async function soak(engine) {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<textarea></textarea>' }));
    const workers = await Promise.all(Array.from({ length: tabs }, async (_, i) => {
      const page = await context.newPage();
      const host = 'tab' + i + '.example';
      await page.goto('https://' + host);
      const command = action => {
        const start = action === 'start';
        const args = JSON.stringify(start ? [host, action] : [host, action, 'https:']);
        return page.evaluate('(' + (start ? observe : control).toString() + ')(...' + args + ')');
      };
      await page.evaluate(simulate => {
        window.clock = 0;
        if (simulate) Object.defineProperty(performance, 'now', { value: () => window.clock });
        window.nativeSet = Storage.prototype.setItem;
        window.write = (offset, count) => {
          for (let i = offset; i < offset + count; i++) {
            window.clock += 1000;
            if (i % 120 === 0) document.querySelector('textarea').dispatchEvent(new Event('input'));
            localStorage.setItem('draft', '한글'.repeat(160) + i);
            sessionStorage.setItem('counter', String(i));
          }
        };
      }, !realtime);
      const cdp = engine === chromium ? await context.newCDPSession(page) : null;
      const heap = [];
      async function sample() {
        if (!cdp) return;
        await cdp.send('HeapProfiler.collectGarbage');
        heap.push((await cdp.send('Runtime.getHeapUsage')).usedSize);
      }
      await sample();
      await command('start');
      return { page, command, sample, heap };
    }));
    const epoch = Date.now();
    for (let offset = 0; offset < hours * 3600; offset += interval) {
      await until(epoch + (offset + interval) * 1000);
      await Promise.all(workers.map(async ({ page, command, sample }) => {
        await page.evaluate(([start, count]) => window.write(start, count), [offset, interval]);
        const end = offset + interval;
        if (end % 3600) return;
        const snap = await command('start'); // a duplicate start must keep the current session
        assert.ok(isSnapshot(snap) && snap.running && snap.intact);
        assert.equal(snap.localStorage.sets, end);
        assert.equal(snap.sessionStorage.sets, end);
        assert.equal(snap.traffic.localStorage.repeats, end - 1);
        if (!realtime) assert.equal(snap.elapsedMs, end * 1000);
        await sample();
      }));
    }
    for (const { page, command, heap } of workers) {
      assert.equal((await command('stop')).running, false);
      assert.equal(await command('read'), null);
      assert.ok(await page.evaluate(() => Storage.prototype.setItem === window.nativeSet));
      if (heap.length) {
        const growth = heap.slice(1).map(n => n - heap[0]);
        console.log('Chromium post-GC JS heap delta (B)', growth.join(', '));
        assert.ok(Math.max(...growth) <= 2_000_000);
      }
    }
    console.log(engine.name(), realtime ? 'wall clock' : 'simulated', hours, 'hours,', tabs, 'tabs,',
      hours * 3600 * 2 * tabs, 'writes passed');
  } finally { await browser.close(); }
}
await Promise.all([chromium, firefox].map(soak));
console.log('Wall time (s)', (Date.now() - started) / 1000);
