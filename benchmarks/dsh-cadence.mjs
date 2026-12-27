import { setTimeout as sleep } from "node:timers/promises";

export const cadence = {
  normal: [115],
  rapid: [15],
  mixed: [20, 40, 340, 85, 450, 15, 180, 60, 620, 30, 120],
};

// A slow key consumes the next interval. Never drop or reorder keys.
export async function typeAtDeadlines(text, gaps, send, now = performance.now.bind(performance), wait = sleep) {
  let due = now(), index = 0;
  for (const value of text) {
    const remaining = due - now();
    if (remaining > 0) await wait(remaining);
    await send(value);
    due += gaps[index++ % gaps.length];
  }
}
