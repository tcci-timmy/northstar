import { open, rm } from "node:fs/promises";

export interface FileWatchWriterLease {
  release(): Promise<void>;
}

export async function acquireFileWatchWriter(path: string): Promise<FileWatchWriterLease | undefined> {
  try {
    const handle = await open(path, "wx");
    await handle.writeFile(JSON.stringify({ pid: globalThis.process?.pid ?? 0, acquired_at: new Date().toISOString() }));
    return {
      async release() {
        await handle.close();
        await rm(path, { force: true });
      },
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error as { code?: string }).code === "EEXIST") {
      return undefined;
    }
    throw error;
  }
}
