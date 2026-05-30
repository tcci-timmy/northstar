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

test("prepare issue worktree reuses existing worktree instead of failing", async () => {
  const operator = new SoftwareDevWorktreeOperator({
    projectRoot: "/repo",
    worktreesDir: ".northstar/runtime/worktrees",
    baseBranch: "main",
    runCommand: async () => ({ exitCode: 128, stdout: "", stderr: "fatal: already exists" }),
  });

  const worktree = await operator.prepareIssueWorktree({ issueNumber: 7, slug: "Existing Branch!" });

  assert.equal(worktree.reused, true);
  assert.equal(worktree.branch, "northstar/issue-7-existing-branch");
});

test("worktree command failures are redacted and surfaced with stable codes", async () => {
  const createFailure = new SoftwareDevWorktreeOperator({
    projectRoot: "/repo",
    worktreesDir: ".northstar/runtime/worktrees",
    baseBranch: "main",
    runCommand: async () => ({ exitCode: 1, stdout: "", stderr: "fatal ghp_abcdefghijklmnop1234" }),
  });

  await assert.rejects(
    () => createFailure.prepareIssueWorktree({ issueNumber: 8, slug: "" }),
    (error) => error instanceof Error && "code" in error && error.code === "WORKTREE_CREATE_FAILED" && !/ghp_/.test(error.message),
  );

  const statusFailure = new SoftwareDevWorktreeOperator({
    projectRoot: "/repo",
    worktreesDir: ".northstar/runtime/worktrees",
    baseBranch: "main",
    runCommand: async () => ({ exitCode: 1, stdout: "", stderr: "fatal github_pat_abcdefghijklmnop1234" }),
  });

  await assert.rejects(
    () => statusFailure.commitAndPush({ worktreePath: "/repo/.northstar/runtime/worktrees/issue-8-issue", branch: "northstar/issue-8-issue", message: "msg" }),
    (error) => error instanceof Error && "code" in error && error.code === "WORKTREE_STATUS_FAILED" && !/github_pat_/.test(error.message),
  );
});

test("commit and push runs add commit push and redacts git failure", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const operator = new SoftwareDevWorktreeOperator({
    projectRoot: "/repo",
    worktreesDir: ".northstar/runtime/worktrees",
    baseBranch: "main",
    runCommand: async (command) => {
      calls.push(command);
      if (command.args.includes("status")) return { exitCode: 0, stdout: " M file.txt\n", stderr: "" };
      if (command.args.includes("commit")) return { exitCode: 1, stdout: "", stderr: "remote xoxb_abcdefghijklmnop1234" };
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });

  await assert.rejects(
    () => operator.commitAndPush({ worktreePath: "/repo/wt", branch: "northstar/issue-9-change", message: "northstar issue 9" }),
    (error) => error instanceof Error && "code" in error && error.code === "WORKTREE_GIT_FAILED" && !/xoxb_/.test(error.message),
  );
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], { command: "git", args: ["-C", "/repo/wt", "add", "-A"] });
  assert.deepEqual(calls[2], { command: "git", args: ["-C", "/repo/wt", "commit", "-m", "northstar issue 9"] });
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
