import { dshBuilds } from "../adapters/dsh-builds";
export const composerSelector =
  "[data-composer-input=true][contenteditable=true][data-lexical-editor=true][role=textbox]";
export const isDshLoopback = (url: Pick<URL, "protocol" | "hostname">) =>
  url.protocol === "http:" &&
  ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
export const dshKey = (origin: string) => "dsh:" + origin;
export const localPattern = (url: URL) =>
  isDshLoopback(url) && !url.username && !url.password
    ? "http://" + url.hostname + "/*"
    : undefined;
export const approvedAsset = (asset: unknown): asset is string =>
  Object.values<string>(dshBuilds).some((path) => path === asset);
