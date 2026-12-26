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
  const host = window as Window & { __smsDshReason?: string };
  if (command !== "resume") {
    if (command === "start" || command === "stop") delete host.__smsDshReason;
    if (command === "info" && host.__smsDshReason)
      return renderer(origin, command).then((value) =>
        value === "off" ? host.__smsDshReason : value,
      );
    return renderer(origin, command);
  }
  if (!asset) return;
  const events = new AbortController();
  const cancel = () => {
    events.abort();
    delete host.__smsDshReason;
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
      const result = await renderer(origin, "start", undefined, asset);
      if (
        !events.signal.aborted &&
        (result === "busy" || result === "unavailable")
      )
        host.__smsDshReason = result;
    } else if (--attempts) setTimeout(start, 200);
    else events.abort();
  };
  return start();
}
