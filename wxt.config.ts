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
    description: 'AI 채팅 저장 활동을 분석하고 호환되는 ChatGPT 새 채팅에서 초안 저장 간격을 선택적으로 조정합니다.',
    permissions: ['activeTab', 'scripting'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
