import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { copyDirectoryOverwrite, globalSkillDirForHome } from "./lib/platform.mjs";

export function resolveSyncTarget({ platform = process.platform, home = homedir(), targetDir } = {}) {
  return targetDir ?? globalSkillDirForHome({ platform, home });
}

export function defaultSourceDir() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export async function syncGlobalSkill({ sourceDir = defaultSourceDir(), targetDir = resolveSyncTarget() } = {}) {
  await copyDirectoryOverwrite(sourceDir, targetDir);
  return {
    sourceDir,
    targetDir,
    skill_global_sync_overwrites_target: 1,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const targetFlag = process.argv.indexOf("--target");
  const targetDir = targetFlag === -1 ? undefined : process.argv[targetFlag + 1];
  const result = await syncGlobalSkill({ targetDir });
  console.log(JSON.stringify(result, null, 2));
}
