import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { z } from "zod";
import { briefingFailure } from "../shared/briefing";

type Failure = z.infer<typeof briefingFailure>;

export function runnerFailure(
  error: { killed?: boolean; code?: string | number | null },
  text: string,
): Failure["reason"] {
  if (error.killed) return "timeout";
  if (error.code === "ENOENT") return "unavailable";
  if (/rate.limit|usage.limit|quota|too many requests|hit your .*limit/i.test(text)) return "limit";
  if (
    /not logged in|sign in|auth login|authentication failed|failed to authenticate|unauthorized/i.test(
      text,
    )
  )
    return "login";
  return "runner";
}

function location() {
  return join(
    process.env.PASEO_HOME || join(homedir(), ".paseo"),
    "plugins",
    "action-inbox-last-failure.json",
  );
}

// Never persist provider output, exception text, prompts, or inbox identifiers.
export async function recordFailure(
  reason: Failure["reason"],
  model: string | null,
  path = location(),
) {
  const temp = path + "." + randomUUID();
  try {
    const failure = briefingFailure.parse({
      at: new Date().toISOString(),
      model: model?.slice(0, 160) ?? null,
      reason,
    });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temp, JSON.stringify(failure), { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } catch {
    await unlink(temp).catch(() => {});
  }
}

export async function lastFailure(path = location()) {
  try {
    return briefingFailure.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}
