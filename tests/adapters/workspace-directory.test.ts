import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWorkspaceDirectory } from "../../src/adapters/host/workspace-directory.ts";

test("workspace directory resolves explicit paths and agent-owned stage roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "northstar-workspace-directory-"));
  try {
    assert.equal(await resolveWorkspaceDirectory(undefined, root), root);
    assert.equal(await resolveWorkspaceDirectory("/existing/worktree", root), "/existing/worktree");

    const urlPath = await resolveWorkspaceDirectory("agent-owned://issue/123", root);
    assert.equal(urlPath, join(root, ".northstar", "runtime", "stage-roots", "123"));
    assert.equal((await stat(urlPath)).isDirectory(), true);

    const malformedPath = await resolveWorkspaceDirectory("agent-owned://[", root);
    assert.equal(malformedPath, join(root, ".northstar", "runtime", "stage-roots", "agent-owned"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
