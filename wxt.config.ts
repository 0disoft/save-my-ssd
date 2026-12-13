import { defineConfig } from 'wxt';

export default defineConfig({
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
    description: '현재 탭의 AI 서비스와 저장소 API 지원 여부를 확인합니다.',
    permissions: ['activeTab', 'scripting'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
