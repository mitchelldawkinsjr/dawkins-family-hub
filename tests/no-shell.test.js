import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const SERVER_DIR = fileURLToPath(new URL("../server/", import.meta.url));

async function listJavaScriptFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listJavaScriptFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(fullPath);
    }
  }
  return files;
}

test("server code has no shell or dynamic code execution path", async () => {
  const files = await listJavaScriptFiles(SERVER_DIR);
  assert.ok(files.length >= 8);

  const forbidden = [
    { name: "child_process import", pattern: /node:child_process/ },
    { name: "child_process reference", pattern: /\bchild_process\b/ },
    { name: "execSync", pattern: /\bexecSync\b/ },
    { name: "spawnSync", pattern: /\bspawnSync\b/ },
    { name: "execFile", pattern: /\bexecFile\b/ },
    { name: "eval()", pattern: /\beval\s*\(/ },
    { name: "new Function", pattern: /\bnew\s+Function\b/ },
  ];

  for (const file of files) {
    const source = await readFile(file, "utf8");
    for (const rule of forbidden) {
      assert.doesNotMatch(source, rule.pattern, `${file}: ${rule.name}`);
    }
  }
});
