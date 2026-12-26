import { renderer } from "./dsh-renderer";

// Bundled as a self-contained MAIN-world function. The result is only a state code.
export default function control(
  origin: string,
  command: "read" | "start" | "stop" | "info",
) {
  if (
    window !== top ||
    location.origin !== origin ||
    location.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)
  )
    return;
  return renderer(origin, command);
}
