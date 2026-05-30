import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const platformLib = "../../skills/northstar/scripts/lib/platform.mjs";

test("northstar skill platform helpers resolve global skill dir by platform", async () => {
  const { globalSkillDirForHome } = await import(platformLib);

  assert.equal(globalSkillDirForHome({ platform: "linux", home: "/home/alice" }), "/home/alice/.codex/skills/northstar");
  assert.equal(globalSkillDirForHome({ platform: "darwin", home: "/Users/alice" }), "/Users/alice/.codex/skills/northstar");
  assert.equal(globalSkillDirForHome({ platform: "win32", home: "C:\\Users\\Alice" }), "C:\\Users\\Alice\\.codex\\skills\\northstar");
});

test("northstar skill platform helpers reject shell-chain command specs", async () => {
  const { commandSpec } = await import(platformLib);

  assert.deepEqual(commandSpec("git", ["status"]), { command: "git", args: ["status"] });
  assert.throws(() => commandSpec("git", ["status", "&&", "echo bad"]), /NORTHSTAR_SKILL_SHELL_CHAIN/);
  assert.throws(() => commandSpec("cmd && bad", []), /NORTHSTAR_SKILL_SHELL_CHAIN/);
});

test("northstar skill platform helpers copy directories by overwrite", async () => {
  const { copyDirectoryOverwrite } = await import(platformLib);
  const dir = await mkdtemp(join(tmpdir(), "northstar-skill-platform-"));
  const source = join(dir, "source");
  const target = join(dir, "target");

  try {
    await writeFile(join(source, "missing-parent.txt"), "fails");
  } catch {
    await import("node:fs/promises").then(({ mkdir }) => mkdir(source, { recursive: true }));
    await writeFile(join(source, "a.txt"), "source");
  }
  await import("node:fs/promises").then(({ mkdir }) => mkdir(target, { recursive: true }));
  await writeFile(join(target, "old.txt"), "old");

  await copyDirectoryOverwrite(source, target);
  const { readFile, access } = await import("node:fs/promises");
  assert.equal(await readFile(join(target, "a.txt"), "utf8"), "source");
  await assert.rejects(() => access(join(target, "old.txt")));
  await rm(dir, { recursive: true, force: true });
});
