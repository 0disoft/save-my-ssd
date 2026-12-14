import type { PauseReason } from '../core/safety';

export const englishReasons: Record<PauseReason, string> = {
  manual: 'You disabled draft timing.',
  conflict: 'Another monitored tab was detected. Use one tab at a time.',
  coordination: 'Could not check for other tabs.',
  navigation: 'The page or conversation changed.',
  offline: 'You are offline. Check your connection.',
  lifecycle: 'The tab was frozen or restored.',
  schema: 'The storage format changed.',
  reset: 'A storage reset or deletion was detected.',
  assets: 'Script version differs from the reviewed build.',
  scheduler: 'The draft scheduler changed.',
  changed: 'Monitoring changed or became unreliable.',
  quota: 'Storage is full. Keep a separate copy of your draft.',
  denied: 'Check site storage permissions.',
  aborted: 'Storage transaction aborted. Check your draft.',
  storage: 'Storage error. Check your draft.',
  timeout: 'Could not confirm a completed save. Check your draft.',
  callback: 'Could not run the site’s draft save. Check your draft.',
};
export const englishPatterns: Record<string, string> = {
  '대용량 연속 저장': 'Large burst', '연속 저장': 'Burst', '유휴 중 저장': 'Idle activity',
  '반복 저장': 'Repeat writes', '패턴 미검출': 'No pattern',
};
