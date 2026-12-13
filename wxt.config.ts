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
    description: 'AI 채팅 초안을 별도 창에서 작성하고 빈 입력창에 한 번에 넣습니다.',
    permissions: ['activeTab', 'scripting'],
    action: { default_title: 'Save My SSD 열기' },
  }),
});
