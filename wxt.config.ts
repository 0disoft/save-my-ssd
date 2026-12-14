import { defineConfig } from 'wxt';

export default defineConfig({
  zip: { zipSources: false },
  vite: () => ({ build: { modulePreload: { polyfill: false } } }),
  manifest: ({ browser }) => ({
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          id: 'save-my-ssd@save-my-ssd.local',
          data_collection_permissions: { required: ['none'] },
        },
      },
    }),
    name: 'Save My SSD',
    description: '웹사이트별 저장 요청과 유휴 활동을 분석합니다. 선택한 사이트에서만 자동 진단을 실행합니다.',
    permissions: ['activeTab', 'scripting', 'storage'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
