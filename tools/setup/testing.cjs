// Only run on the dedicated Chrome for Testing profile, while it is closed.
const path = require('node:path');
const [library, executablePath, userData, folder, expected] = process.argv.slice(2);
const {chromium} = require(library);

async function activate() {
  if (path.basename(userData) !== 'TestingProfile' || path.basename(folder) !== 'TestingExtension') {
    throw Error('Expected dedicated testing paths');
  }
  const context = await chromium.launchPersistentContext(userData, {
    executablePath, headless: true, channel: 'chromium',
    args: ['--load-extension=' + folder],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  try {
    const page = context.pages()[0];
    await page.goto('chrome://extensions/');
    const dev = page.locator('#devMode');
    await dev.waitFor({state: 'attached'});
    if (!await dev.evaluate(el => el.checked)) await dev.click();
    const item = page.locator('extensions-item').filter({hasText: 'Save My SSD'});
    const id = await item.getAttribute('id');
    if (!/^[a-p]{32}$/.test(id)) throw Error('Unknown Chrome extension');
    const worker = context.waitForEvent('serviceworker', {
      predicate: w => w.url() === 'chrome-extension://' + id + '/background.js',
    });
    const [active] = await Promise.all([worker, item.locator('#dev-reload-button').click()]);
    const version = await active.evaluate(() => chrome.runtime.getManifest().version);
    if (version !== expected) throw Error('Unexpected Chrome version: ' + version);
    console.log('Chrome for Testing worker active', version);
  } finally {
    await context.close();
  }
}
activate().catch(error => { console.error(error.message); process.exitCode = 1; });
