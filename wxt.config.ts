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
    description: '선택한 AI 채팅 탭에서 IndexedDB와 웹 저장소의 호출 및 처리 결과를 집계합니다.',
    permissions: ['activeTab', 'scripting'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
