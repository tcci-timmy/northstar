import { readFileSync } from "node:fs";

const skillBodyCache = new Map<string, string>();

export interface LoadedRoleSkills {
  prompt: string;
  loaded: string[];
  missing: string[];
}

export function applyRoleSkillsToPrompt(prompt: string, loadSkills: string[] | undefined): LoadedRoleSkills {
  const requested = normalizeSkillNames(loadSkills);
  if (requested.length === 0) {
    return { prompt, loaded: [], missing: [] };
  }

  const loaded: string[] = [];
  const missing: string[] = [];
  const sections: string[] = [];

  for (const name of requested) {
    const body = readSkillBody(name);
    if (!body) {
      missing.push(name);
      continue;
    }
    loaded.push(name);
    sections.push(`### ${name}\n${body}`);
  }

  if (sections.length === 0) {
    return { prompt, loaded, missing };
  }

  return {
    prompt: [
      "Host-loaded role skills (must follow before final response):",
      ...sections,
      "",
      "Task prompt:",
      prompt,
    ].join("\n\n"),
    loaded,
    missing,
  };
}

function normalizeSkillNames(loadSkills: string[] | undefined): string[] {
  const unique = new Set<string>();
  for (const name of loadSkills ?? []) {
    if (typeof name !== "string") continue;
    const value = name.trim();
    if (!value) continue;
    if (!unique.has(value)) unique.add(value);
  }
  return [...unique];
}

function readSkillBody(name: string): string | undefined {
  const cached = skillBodyCache.get(name);
  if (cached !== undefined) {
    return cached;
  }

  const path = new URL(`../../../skills/${name}/SKILL.md`, import.meta.url);
  try {
    const file = readFileSync(path, "utf8");
    const body = stripFrontmatter(file);
    skillBodyCache.set(name, body);
    return body;
  } catch {
    return undefined;
  }
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  if (!normalized.startsWith("---\n")) return normalized;
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) return normalized;
  return normalized.slice(end + 5).trim();
}
