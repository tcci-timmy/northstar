import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface IdCandidate {
  path: string;
  value: string;
}

const idKeyPattern = /(^id$|_id$|Id$|thread|session|agent|subagent|child|parent|run)/;
const noisyPathPattern = /(?:^|\.)(?:_extensionRunner\.)?_?modelRegistry\.models\[\d+\]/;

export function collectIdCandidates(value: unknown, path: string, output: IdCandidate[]): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectIdCandidates(entry, `${path}[${index}]`, output));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = `${path}.${key}`;
    if (noisyPathPattern.test(nextPath)) continue;
    if (typeof entry === "string" && idKeyPattern.test(key)) {
      output.push({ path: nextPath, value: entry });
    }
    collectIdCandidates(entry, nextPath, output);
  }
}

export function uniqueIdCandidates(candidates: IdCandidate[]): IdCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.path}\u0000${candidate.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return parsed;
}

export async function writeReport(path: string | undefined, report: unknown): Promise<void> {
  if (!path) return;
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function importProbePackage<T>(packageName: string): Promise<T> {
  try {
    return await import(packageName) as T;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
    if (code !== "ERR_MODULE_NOT_FOUND") {
      throw error;
    }
    const packageRoot = process.env.NORTHSTAR_PROBE_PACKAGE_ROOT;
    if (!packageRoot) throw error;
    const require = createRequire(`${packageRoot.replace(/\/$/, "")}/package.json`);
    try {
      return await import(require.resolve(packageName)) as T;
    } catch {
      return await import(await packageEntryUrl(packageRoot, packageName)) as T;
    }
  }
}

async function packageEntryUrl(packageRoot: string, packageName: string): Promise<string> {
  const packageDir = join(packageRoot, "node_modules", ...packageName.split("/"));
  const packageJson = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8")) as {
    exports?: { "."?: { import?: string } | string };
    module?: string;
    main?: string;
  };
  const dotExport = packageJson.exports?.["."];
  const entry = typeof dotExport === "string"
    ? dotExport
    : dotExport?.import ?? packageJson.module ?? packageJson.main;
  if (!entry) {
    throw new Error(`Cannot resolve probe package entry for ${packageName}`);
  }
  return pathToFileURL(join(packageDir, entry)).href;
}
