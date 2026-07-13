import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { requireManagedPiLiveEnv } from "./env.ts";
import { assertManagedPiLiveMetrics, mergeManagedPiLiveCaseMetrics } from "./metrics.ts";

const testFiles = [
  "parallel-engineering-loop.test.ts",
  "verification-correction-loop.test.ts",
  "restart-recovery-loop.test.ts",
  "cancellation-loop.test.ts",
  "timeout-loop.test.ts",
  "invalid-structured-output-loop.test.ts",
];

export function buildManagedPiLiveGateCommands(nodeCommand = process.execPath): Array<{ command: string; args: string[] }> {
  return testFiles.map((file) => ({
    command: nodeCommand,
    args: ["--import", "tsx", `tests/e2e-full-live-pi-managed-agent/${file}`],
  }));
}

if (process.argv[1]?.endsWith("run-gates.ts")) {
  if (process.env.NORTHSTAR_FULL_LIVE_PI_MANAGED !== "1" || process.env.NORTHSTAR_LIVE_MUTATION_CONFIRMED !== "1") {
    console.log("# SKIP Set NORTHSTAR_FULL_LIVE_PI_MANAGED=1 and NORTHSTAR_LIVE_MUTATION_CONFIRMED=1 after operator confirmation.");
    process.exit(0);
  }
  requireManagedPiLiveEnv();
  const metricsDirectory = await mkdtemp(join(tmpdir(), "northstar-live-gate-"));
  const metricsPath = join(metricsDirectory, "metrics.json");
  await writeFile(metricsPath, "{}\n", { encoding: "utf8", mode: 0o600 });
  try {
    for (const spec of buildManagedPiLiveGateCommands()) {
      const result = spawnSync(spec.command, spec.args, {
        encoding: "utf8",
        shell: false,
        env: { ...process.env, NORTHSTAR_LIVE_METRICS_FILE: metricsPath },
      });
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`Live E2E gate failed with status ${result.status ?? "unknown"}`);
    }
    const cases = JSON.parse(await readFile(metricsPath, "utf8")) as Record<string, Partial<import("./metrics.ts").ManagedPiLiveMetrics>>;
    assertManagedPiLiveMetrics(mergeManagedPiLiveCaseMetrics(cases));
  } finally {
    await rm(metricsDirectory, { recursive: true, force: true });
  }
}
