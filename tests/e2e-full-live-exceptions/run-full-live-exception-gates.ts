import { spawnSync } from "node:child_process";

export interface CommandSpec {
  command: string;
  args: string[];
}

export function buildFullLiveExceptionGateCommands(npmCommand = process.platform === "win32" ? "npm.cmd" : "npm"): CommandSpec[] {
  return [
    { command: npmCommand, args: ["run", "test:e2e:full-live:exceptions:github"] },
    { command: npmCommand, args: ["run", "test:e2e:full-live:exceptions:codex"] },
    { command: npmCommand, args: ["run", "test:e2e:full-live:exceptions:recovery"] },
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const spec of buildFullLiveExceptionGateCommands()) {
    const result = spawnSync(spec.command, spec.args, { stdio: "inherit", shell: false });
    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  }
}
