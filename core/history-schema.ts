export const consent = 'v1:consent';
export const excludePrefix = 'exclude:';
export const originPrefix = 'v1:origin:';
export const dailyPrefix = 'v1:daily:';
export const legacyPrefix = 'daily:';
export const saveError = 'v1:saveError';

export const retentionDays = 30;

export function day(offset = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

export function retentionWindow(now = new Date()) {
  const oldest = day(1 - retentionDays, now), today = day(0, now);
  return (key: string, prefix = '') => {
    const start = prefix.length;
    const date = key.slice(start, start + 10);
    return key.startsWith(prefix) && date >= oldest && date <= today;
  };
}

export function recent(key: string, now = new Date()) {
  const prefix = key.startsWith(dailyPrefix) ? dailyPrefix : legacyPrefix;
  return retentionWindow(now)(key, prefix);
}

export const dayKeys = (id: string) => Array.from({ length: retentionDays }, (_, i) => dailyPrefix + day(-i) + ':' + id);
