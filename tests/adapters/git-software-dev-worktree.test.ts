import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createIssueWorktreeCommandPlan,
  SoftwareDevWorktreeOperator,
} from "../../src/adapters/git/software-dev-worktree.ts";

test("plans issue worktree outside consumer root and uses argv arrays", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const operator = new SoftwareDevWorktreeOperator({
    projectRoot: "/repo",
    worktreesDir: ".northstar/runtime/worktrees",
    baseBranch: "main",
    runCommand: async (command) => {
      calls.push(command);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });

  const worktree = await operator.prepareIssueWorktree({ issueNumber: 42, slug: "build-report" });

  assert.equal(worktree.path, "/repo/.northstar/runtime/worktrees/issue-42-build-report");
  assert.equal(worktree.branch, "northstar/issue-42-build-report");
  assert.deepEqual(calls[0], {
    command: "git",
    args: ["-C", "/repo", "worktree", "add", "-b", "northstar/issue-42-build-report", "/repo/.northstar/runtime/worktrees/issue-42-build-report", "main"],
  });
});

test("commit and push uses issue worktree and rejects empty changes", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const operator = new SoftwareDevWorktreeOperator({
    projectRoot: "/repo",
    worktreesDir: ".northstar/runtime/worktrees",
    baseBranch: "main",
    runCommand: async (command) => {
      calls.push(command);
      if (command.args.includes("status")) return { exitCode: 0, stdout: "", stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });

  await assert.rejects(() => operator.commitAndPush({
    worktreePath: "/repo/.northstar/runtime/worktrees/issue-42-build-report",
    branch: "northstar/issue-42-build-report",
    message: "northstar issue 42",
  }), /WORKTREE_NO_CHANGES/);
  assert.deepEqual(calls[0], {
    command: "git",
    args: ["-C", "/repo/.northstar/runtime/worktrees/issue-42-build-report", "status", "--porcelain"],
  });
});

test("root worktree never receives checkout or switch main", () => {
  const commands = createIssueWorktreeCommandPlan({
    projectRoot: "/repo",
    worktreePath: "/repo/.northstar/runtime/worktrees/issue-1-a",
    branch: "northstar/issue-1-a",
    baseBranch: "main",
  });

  assert.equal(commands.some((command) => command.args.join(" ").includes("checkout main")), false);
  assert.equal(commands.some((command) => command.args.join(" ").includes("switch main")), false);
});
