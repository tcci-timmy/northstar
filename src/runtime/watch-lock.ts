import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";

export interface WatchLockRecord {
  pid: number;
  started_at: string;
  heartbeat_at: string;
  project_root: string;
  config_path: string;
  host: string;
  lease_id: string;
}

export type WatchLockAcquireReason =
  | "new_lock"
  | "pid_not_running"
  | "heartbeat_stale"
  | "fresh_writer_exists"
  | "project_mismatch"
  | "invalid_lock_reclaimed";

export interface FileWatchWriterLease {
  heartbeat(now?: string): Promise<void>;
  release(): Promise<void>;
}

export interface WatchLockAcquireResult {
  acquired: boolean;
  reclaimed: boolean;
  reason: WatchLockAcquireReason;
  previous?: WatchLockRecord;
  lease?: FileWatchWriterLease;
}

export interface WatchLockAcquireInput {
  path: string;
  projectRoot: string;
  configPath: string;
  staleAfterSeconds: number;
  now?: () => string;
  isPidAlive?: (pid: number) => boolean;
  host?: string;
}

export async function acquireFileWatchWriter(input: WatchLockAcquireInput): Promise<WatchLockAcquireResult> {
  const createRecord = (now: string): WatchLockRecord => ({
    pid: globalThis.process?.pid ?? 0,
    started_at: now,
    heartbeat_at: now,
    project_root: input.projectRoot,
    config_path: input.configPath,
    host: input.host ?? hostname(),
    lease_id: randomUUID(),
  });

  const now = input.now ?? (() => new Date().toISOString());
  const record = createRecord(now());
  const created = await tryCreateLock(input.path, record);
  if (created) {
    return {
      acquired: true,
      reclaimed: false,
      reason: "new_lock",
      lease: leaseFor(input.path, record),
    };
  }

  const previous = await readLock(input.path);
  if (!previous) {
    const reclaimedRecord = createRecord(now());
    await writeLock(input.path, reclaimedRecord);
    return {
      acquired: true,
      reclaimed: true,
      reason: "invalid_lock_reclaimed",
      lease: leaseFor(input.path, reclaimedRecord),
    };
  }

  if (previous.project_root !== input.projectRoot || previous.config_path !== input.configPath) {
    return {
      acquired: false,
      reclaimed: false,
      reason: "project_mismatch",
      previous,
    };
  }

  const isPidAlive = input.isPidAlive ?? defaultIsPidAlive;
  const heartbeatAgeMs = Date.parse(now()) - Date.parse(previous.heartbeat_at);
  const staleAfterMs = input.staleAfterSeconds * 1000;
  const reclaimReason: WatchLockAcquireReason | undefined = !isPidAlive(previous.pid)
    ? "pid_not_running"
    : heartbeatAgeMs > staleAfterMs
      ? "heartbeat_stale"
      : undefined;

  if (!reclaimReason) {
    return {
      acquired: false,
      reclaimed: false,
      reason: "fresh_writer_exists",
      previous,
    };
  }

  const reclaimedRecord = createRecord(now());
  await writeLock(input.path, reclaimedRecord);
  return {
    acquired: true,
    reclaimed: true,
    reason: reclaimReason,
    previous,
    lease: leaseFor(input.path, reclaimedRecord),
  };
}

async function tryCreateLock(path: string, record: WatchLockRecord): Promise<boolean> {
  try {
    const handle = await open(path, "wx");
    try {
      await handle.writeFile(JSON.stringify(record));
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

async function readLock(path: string): Promise<WatchLockRecord | undefined> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<WatchLockRecord>;
    if (
      typeof value.pid === "number"
      && typeof value.started_at === "string"
      && typeof value.heartbeat_at === "string"
      && typeof value.project_root === "string"
      && typeof value.config_path === "string"
      && typeof value.host === "string"
      && (value.lease_id === undefined || typeof value.lease_id === "string")
    ) {
      return {
        ...value,
        lease_id: value.lease_id ?? "",
      } as WatchLockRecord;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function leaseFor(path: string, record: WatchLockRecord): FileWatchWriterLease {
  let current = record;
  let released = false;
  return {
    async heartbeat(now = new Date().toISOString()) {
      if (released) return;
      await assertCurrentOwner(path, current.lease_id);
      current = { ...current, heartbeat_at: now };
      await writeLock(path, current);
    },
    async release() {
      released = true;
      if (!await isCurrentOwner(path, current.lease_id)) return;
      await rm(path, { force: true });
    },
  };
}

async function writeLock(path: string, record: WatchLockRecord): Promise<void> {
  const ownerPart = record.lease_id || String(globalThis.process?.pid ?? 0);
  const tmpPath = `${path}.${ownerPart}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(record));
  await rename(tmpPath, path);
}

async function assertCurrentOwner(path: string, leaseId: string): Promise<void> {
  if (!await isCurrentOwner(path, leaseId)) {
    throw new Error("stale watch lock owner");
  }
}

async function isCurrentOwner(path: string, leaseId: string): Promise<boolean> {
  const current = await readLock(path);
  return current?.lease_id === leaseId;
}

function defaultIsPidAlive(pid: number): boolean {
  if (!pid || !globalThis.process?.kill) return false;
  try {
    globalThis.process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
