import { dshBuilds } from "../adapters/dsh-builds.ts";
import { build } from "rolldown";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { pkg } from "./sources.mjs";

const name = "@0disoft/dsh-save-my-ssd";
export async function buildClient() {
  const { output } = await build({
    input: "adapters/dsh-desktop.ts",
    external: ["react"],
    write: false,
    platform: "browser",
    tsconfig: false,
    output: { format: "cjs", exports: "named" },
  });
  const [chunk] = output;
  if (
    output.length !== 1 ||
    chunk.type !== "chunk" ||
    chunk.dynamicImports.length ||
    chunk.imports.some((id) => id !== "react")
  )
    throw Error("Unexpected DSH dependency");
  return (
    "window.__ModuleLoader__.load({id:" +
    JSON.stringify(name) +
    ",factory:require=>{var module={exports:{}};var exports=module.exports;\n" +
    chunk.code +
    "\nreturn module.exports}});"
  );
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const dir = resolve(".output/dsh-plugin");
  mkdirSync(dir, { recursive: true });
  const save = (file, data) => writeFileSync(resolve(dir, file), data);
  for (const file of ["LICENSE", "NOTICE.txt"]) save(file,readFileSync(file));
  save("client.js", await buildClient());
  save("index.js", `import z from "@deepseek-ai/schemastery";
export const Config = z.object({ resumeBuild: z.string().default("").volatile() });
export function apply(ctx) {
  ctx.inject(["settings"], scope => scope.effect(() => scope.settings.configure({auto:false}, ctx.fiber)));
}
`);
  save(
    "cordis.patch.yml",
    "- insert:\n    - id: save-my-ssd\n      name: '" + name + "'\n",
  );
  save(
    "package.json",
    JSON.stringify(
      {
        name,
        version: pkg.version,
        private: true,
        type: "module",
        license: pkg.license,
        repository: pkg.repository,
        description: "Opt-in draft coalescing for DeepSeek Harness Desktop",
        engines: { dsh: Object.keys(dshBuilds).join(" || ") },
        dependencies: { "@deepseek-ai/schemastery": "3.20.1" },
        main: "./index.js",
        exports: {
          ".": "./index.js",
          "./client": "./client.js",
          "./package.json": "./package.json",
        },
        files: ["LICENSE", "NOTICE.txt", "index.js", "client.js", "cordis.patch.yml"],
        dsh: {
          bundle: { patch: "./cordis.patch.yml" },
          client: {
            platform: "web",
            inject: ["@deepseek-ai/dsh-client-ui-conversation", "@deepseek-ai/dsh-client-ui-settings"],
          },
        },
      },
      null,
      2,
    ),
  );
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      resolve(".output"),
    ],
    { cwd: dir, stdio: "inherit" },
  );
}
