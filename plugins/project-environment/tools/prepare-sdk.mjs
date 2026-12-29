// Paseo evaluates a single server bundle without a module-relative filesystem.
// Inline the locked SDK's WASM sidecar in its disposable npm ci tree.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
const core = createRequire(import.meta.url).resolve("@1password/sdk-core");
const glue = readFileSync(core, "utf8");
const loader =
  "const path = require('path').join(__dirname, 'core_bg.wasm');\nconst bytes = require('fs').readFileSync(path);";
if (!glue.includes(loader))
  throw new Error("Unexpected SDK loader. Run npm ci and check the pinned version.");
const bytes = gzipSync(readFileSync(join(dirname(core), "core_bg.wasm")));
writeFileSync(
  core,
  glue.replace(
    loader,
    "const bytes = require('node:zlib').gunzipSync(Buffer.from('" +
      bytes.toString("base64") +
      "','base64'));",
  ),
);
