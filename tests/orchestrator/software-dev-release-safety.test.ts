import test from "node:test";
import assert from "node:assert/strict";

import {
  gitWorktreePorcelainContainsPath,
  isPathInside,
  validateReleaseCleanupSideEffects,
} from "../../src/orchestrator/software-dev-release-safety.ts";

const completedArtifact = {
  status: "completed",
  release: {
    worktree_cleanup: {
      path: ".northstar/runtime/worktrees/issue-7-template-issue",
      removed: true,
    },
  },
};

test("release safety no-ops for non-completed artifacts", async () => {
  await validateReleaseCleanupSideEffects({
    artifact: {
      status: "failed_retryable",
      release: {
        worktree_cleanup: {
          path: ".northstar/runtime/worktrees/issue-7-template-issue",
          removed: false,
        },
      },
    },
    projectRoot: "/repo",
    releaseCleanupVerifier: {
      pathExists: async () => {
        throw new Error("should not run");
      },
      gitWorktreeListContainsPath: async () => {
        throw new Error("should not run");
      },
    },
  });
});

test("release safety rejects cleanup paths outside managed worktrees", async () => {
  await assert.rejects(
    () => validateReleaseCleanupSideEffects({
      artifact: {
        ...completedArtifact,
        release: {
          worktree_cleanup: {
            path: "../outside",
            removed: true,
          },
        },
      },
      projectRoot: "/repo",
      releaseCleanupVerifier: {
        pathExists: async () => false,
        gitWorktreeListContainsPath: async () => false,
      },
    }),
    /release worktree cleanup path must be inside the managed worktrees directory/,
  );
});

test("release safety rejects completed artifacts when cleanup path still exists", async () => {
  await assert.rejects(
    () => validateReleaseCleanupSideEffects({
      artifact: completedArtifact,
      projectRoot: "/repo",
      releaseCleanupVerifier: {
        pathExists: async () => true,
        gitWorktreeListContainsPath: async () => false,
      },
    }),
    /path still exists/,
  );
});

test("release safety rejects completed artifacts when git worktree list still contains path", async () => {
  await assert.rejects(
    () => validateReleaseCleanupSideEffects({
      artifact: completedArtifact,
      projectRoot: "/repo",
      releaseCleanupVerifier: {
        pathExists: async () => false,
        gitWorktreeListContainsPath: async () => true,
      },
    }),
    /git worktree metadata still contains the path/,
  );
});

test("gitWorktreePorcelainContainsPath matches normalized worktree entries", () => {
  const output = [
    "worktree /repo/.northstar/runtime/worktrees/issue-7-template-issue",
    "HEAD abc123",
    "branch refs/heads/northstar/7",
    "",
  ].join("\n");
  assert.equal(
    gitWorktreePorcelainContainsPath(output, "/repo/.northstar/runtime/worktrees/issue-7-template-issue"),
    true,
  );
  assert.equal(gitWorktreePorcelainContainsPath(output, "/repo/.northstar/runtime/worktrees/issue-8"), false);
});

test("isPathInside blocks sibling traversal and accepts nested paths", () => {
  assert.equal(isPathInside("/repo/.northstar/runtime/worktrees", "/repo/.northstar/runtime/worktrees/issue-1"), true);
  assert.equal(isPathInside("/repo/.northstar/runtime/worktrees", "/repo/.northstar/runtime/worktrees"), false);
  assert.equal(isPathInside("/repo/.northstar/runtime/worktrees", "/repo/.northstar/runtime/worktrees2/issue-1"), false);
});
