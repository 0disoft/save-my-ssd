import { renderer } from "./dsh-renderer";

// Bundled as a self-contained MAIN-world function. The result is only a state code.
export default function control(
  origin: string,
  command: "read" | "start" | "stop" | "info" | "build" | "resume",
  asset?: string,
) {
  if (
    window !== top ||
    location.origin !== origin ||
    location.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
  )
    return;
  if (command !== "resume") return renderer(origin, command);
  if (!asset) return;
  const events = new AbortController();
  const cancel = () => {
    events.abort();
    void renderer(origin, "stop");
  };
  window.addEventListener("sms:dsh-revoke", cancel, { signal: events.signal });
  window.addEventListener("pagehide", () => events.abort(), {
    signal: events.signal,
  });
  let attempts = 60;
  const start = async () => {
    if (events.signal.aborted) return;
    if ((await renderer(origin, "build")) === asset && !events.signal.aborted) {
      await renderer(origin, "start", undefined, asset);
    } else if (--attempts) setTimeout(start, 200);
    else events.abort();
  };
  return start();
}
