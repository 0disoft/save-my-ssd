import { dshBuilds } from "../adapters/dsh-builds";
export const composerSelector =
  "[data-composer-input=true][contenteditable=true][data-lexical-editor=true][role=textbox]";
export const isDshLoopback = (url: Pick<URL, "protocol" | "hostname">) =>
  url.protocol === "http:" &&
  ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
const prefix = "dsh:";
export const dshKey = (origin: string) => prefix + origin;
export const isDshKey = (key: string) => key.startsWith(prefix);
export function dshOrigins(keys: string[]) {
  const origins: string[] = [];
  for (const key of keys) {
    if (!isDshKey(key)) continue;
    const origin = key.slice(prefix.length);
    if (URL.canParse(origin)) origins.push(origin);
  }
  return origins;
}
export const localPattern = (url: URL) =>
  isDshLoopback(url) && !url.username && !url.password
    ? "http://" + url.hostname + "/*"
    : undefined;
export const approvedAsset = (asset: unknown): asset is string =>
  Object.values<string>(dshBuilds).some((path) => path === asset);
