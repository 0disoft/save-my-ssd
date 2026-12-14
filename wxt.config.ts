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
    description: 'AI 채팅 탭의 저장 요청량과 반복 패턴을 분석하고 가상 병합 효과를 추정합니다.',
    permissions: ['activeTab', 'scripting'],
    action: { default_title: 'Save My SSD · 현재 탭 확인' },
  }),
});
