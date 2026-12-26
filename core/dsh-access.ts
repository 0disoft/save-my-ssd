import { dshBuilds } from "../adapters/dsh-builds";
export const dshKey = (origin: string) => "dsh:" + origin;
export const localPattern = (url: URL) =>
  url.protocol === "http:" &&
  !url.username &&
  !url.password &&
  ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    ? "http://" + url.hostname + "/*"
    : undefined;
export const approvedAsset = (asset: unknown): asset is string =>
  Object.values<string>(dshBuilds).some((path) => path === asset);
