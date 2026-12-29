import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
export interface Documents {
  read(file: string): Promise<unknown | null>;
  write(file: string, value: unknown): Promise<void>;
}
import { randomUUID } from "node:crypto";
export async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
}

export async function privateWrite(file: string, value: unknown): Promise<void> {
  await privateDirectory(path.dirname(file));
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
    const folder = await open(path.dirname(file), "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readJson(file: string): Promise<unknown | null> {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    if (value === null) throw new Error("Invalid document");
    return value;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    // Parser errors can include stored secret values. Never attach them to an RPC error.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error("Cannot read project environment storage");
  }
}

export const plainDocuments: Documents = { read: readJson, write: privateWrite };
