import { join } from "node:path";
import { base, pkg } from "../scripts/sources.mjs";

// Order is part of the candidate ID shared with .github/firefox/dsh.py.
export const archives = Object.freeze({
  web: base + "-chrome.zip",
  firefox: base + "-firefox.zip",
  desktop: "0disoft-dsh-save-my-ssd-" + pkg.version + ".tgz",
});
export const archiveKinds = Object.freeze(Object.keys(archives));
export const releaseDir = join(".output", "dsh-release", base);
export const releaseReport = join(releaseDir, base + "-dsh.json");
