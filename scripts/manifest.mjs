import assert from 'node:assert/strict';

export function auditManifest(m, engine, version) {
  const firefox = engine === 'firefox';
  const icons = Object.fromEntries([16, 32, 48, 96, 128].map(n => [n, 'icon/' + n + '.png']));
  assert.ok(typeof m.description === 'string' && m.description.trim());
  // Deliberately reject any undeclared key, including new permissions or injection paths.
  assert.deepEqual(m, {
    manifest_version: 3, name: 'Save My SSD', description: m.description, version, icons,
    permissions: ['activeTab', 'scripting', 'storage'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: { default_title: 'Save My SSD', default_popup: 'popup.html' },
    background: firefox ? { scripts: ['background.js'], type: 'module' } : { service_worker: 'background.js', type: 'module' },
    options_ui: { open_in_tab: true, page: 'options.html' },
    ...(firefox && { browser_specific_settings: { gecko: {
      id: 'save-my-ssd@save-my-ssd.local', data_collection_permissions: { required: ['none'] },
    } } }),
  });
}
