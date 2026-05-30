import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "../..");
const platformLib = "../../skills/northstar/scripts/lib/platform.mjs";
const skillRoot = join(repoRoot, "skills/northstar");

async function listFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const entryPath = join(root, entry.name);
    if (entry.isDirectory()) {
      return listFiles(entryPath);
    }
    return [entryPath];
  }));

  return files.flat();
}

test("northstar global skill dir fixtures are portable across supported platforms", async () => {
  const { globalSkillDirForHome } = await import(platformLib);

  assert.equal(globalSkillDirForHome({ platform: "linux", home: "/home/alice" }), "/home/alice/.codex/skills/northstar");
  assert.equal(globalSkillDirForHome({ platform: "darwin", home: "/Users/alice" }), "/Users/alice/.codex/skills/northstar");
  assert.equal(
    globalSkillDirForHome({ platform: "win32", home: "C:\\Users\\Alice" }),
    "C:\\Users\\Alice\\.codex\\skills\\northstar",
  );
  assert.equal(
    globalSkillDirForHome({ platform: "linux", home: "/home/alice/Dev Projects" }),
    "/home/alice/Dev Projects/.codex/skills/northstar",
  );
  assert.equal(
    globalSkillDirForHome({ platform: "win32", home: "\\\\server\\share\\Alice" }),
    "\\\\server\\share\\Alice\\.codex\\skills\\northstar",
  );
});

test("northstar skill sources avoid host-specific paths and shell script references", async () => {
  const forbidden = [
    "/home/timmypai/apps/northstar",
    "/tmp/northstar",
    "/bin/sh",
    ".sh",
  ];

  const files = await listFiles(skillRoot);
  const violations: string[] = [];

  for (const file of files) {
    const content = await readFile(file, "utf8");
    for (const pattern of forbidden) {
      if (content.includes(pattern)) {
        violations.push(`${file.replace(`${repoRoot}/`, "")}: ${pattern}`);
      }
    }
  }

  assert.deepEqual(violations, []);
});
