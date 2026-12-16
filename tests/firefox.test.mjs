import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { openFirefox } from './firefox.mjs';

const rounds = Number(process.env.SMS_NAVIGATIONS || 4);

// WebDriver BiDi installs the packaged extension in a disposable Firefox profile.
test('Firefox MV3 installs and runs automatic monitoring on loopback', { timeout: 45000 + rounds * 4000 }, async t => {
  const { send, page, evaluate, navigate, origin, options, setMode, run } = await openFirefox(t);
  const forged={type:'set-mode',origin,mode:'adaptive',grants:['draft-pilot/2/new-chat/delay-draft']};
  assert.equal(await run('browser.runtime.sendMessage('+JSON.stringify(forged)+')'),false);
  assert.equal(await setMode('adaptive'),true);
  await navigate(page,origin+'/unapproved');
  const snapshot='window[Symbol.for("save-my-ssd.observer.v7")]?.(false)';
  for(let n=0;n<80 && !await run('!!'+snapshot);n++)await delay(25);
  assert.equal(await run(snapshot+'.pilot.state'),'off');
  assert.equal(await run(snapshot+'.pilot.adjusted'),0);
  await navigate(page,options);
  assert.equal(await setMode('diagnose'), true);
  assert.equal(await run('browser.runtime.sendMessage({type:"history",action:"enable"})'), true);

  await navigate(page, origin);
  const active = 'typeof window[Symbol.for("save-my-ssd.observer.v7")] === "function"';
  for (let i = 0; i < 50 && !await evaluate(page, active); i++) await delay(50);
  assert.equal(await evaluate(page, active), true);
  assert.equal(await evaluate(page, 'localStorage.setItem("test","abc"); window[Symbol.for("save-my-ssd.observer.v7")](true).localStorage.sets'), 1);
  for (let i = 0; i < rounds; i++) {
    if (i % 2) await send('browsingContext.reload', { context: page, wait: 'complete' });
    else await navigate(page, origin + '/doc-' + i);
    for (let n = 0; n < 80 && !await run(active); n++) await delay(25);
    assert.equal(await run(active), true);
    await run('localStorage.setItem("test","abc")');
  }
  await navigate(page, options);
  await run('browser.tabs.create({url:"' + origin + '/close"}).then(tab => tab.id)');
  const child = (await send('browsingContext.getTree')).contexts.find(c => c.context !== page).context;
  for (let i = 0; i < 80 && !await evaluate(child, active); i++) await delay(25);
  assert.equal(await evaluate(child, active), true);
  await evaluate(child, 'localStorage.setItem("test","abc")');
  await send('browsingContext.close', { context: child, promptUnload: true });
  const expected = rounds + 2;
  assert.equal(await setMode('off'), true);
  const calls = 'browser.storage.local.get(null).then(data => Object.entries(data).find(([k]) => k.startsWith("v1:daily:"))?.[1].calls)';
  // A checkpoint includes the final call count before the port's final
  // report is committed. Check both conditions on the same stored row.
  let daily;
  for (let i = 0; i < 60; i++) {
    const row = await run('browser.storage.local.get(null).then(d => JSON.stringify(Object.entries(d).find(([k]) => k.startsWith("v1:daily:"))?.[1]))');
    daily = row && JSON.parse(row);
    if (daily?.calls === expected && !Object.keys(daily.open).length && !daily.partial) break;
    await delay(50);
  }
  t.diagnostic(JSON.stringify({ rounds, sessions: daily.sessions, calls: daily.calls, unfinished: Object.keys(daily.open).length }));
  assert.equal(daily.sessions, expected);
  assert.equal(Object.keys(daily.open).length + daily.partial, 0);
  // Opening the breakdown probes only tracked checkpoint receipts.
  await run("location.hash='activity'; document.querySelector('#coverage').open=true");
  for (let i = 0; i < 40 && await run("document.querySelector('#segments b').textContent") !== String(expected - Object.keys(daily.open).length - daily.partial); i++) await delay(50);
  const states = JSON.parse(await run("JSON.stringify(Array.from(document.querySelectorAll('#segments b'), el => el.textContent))"));
  assert.deepEqual(states.map(Number), [expected - Object.keys(daily.open).length - daily.partial, 0, daily.partial, Object.keys(daily.open).length]);
  assert.equal(daily.calls, expected);
  assert.equal(daily.detail.localStorage, expected);
  assert.equal(daily.detail.lightSessions, expected);
  assert.equal(await run('browser.runtime.sendMessage({type:"host-history",host:"127.0.0.1",action:"exclude"})'), true);
  assert.equal(await run(calls), undefined);
  assert.equal(await run('browser.permissions.contains({origins:["http://127.0.0.1/*"]})'), false);
  await navigate(page, origin + '/off');
  assert.equal(await evaluate(page, active), false);
  await send('session.end');
});
