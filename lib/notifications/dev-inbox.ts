import "server-only";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/*
 * The DEV INBOX: while developing (NODE_ENV = development) with no RESEND_API_KEY, every email
 * the app "sends" is saved as a small JSON file in .dev-mail/ (git-ignored) and shown at
 * http://localhost:3000/dev/inbox. Never used in production.
 */
export type DevMail = { id: string; at: string; to: string; subject: string; text: string; html: string };

const DIR = path.join(process.cwd(), ".dev-mail");
const KEEP = 50;

export const devInboxOn = () => process.env.NODE_ENV === "development";

export async function saveDevMail(mail: { to: string; subject: string; text: string; html: string }): Promise<void> {
  if (!devInboxOn()) return;
  await mkdir(DIR, { recursive: true });
  const at = new Date().toISOString();
  const id = `${at.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
  await writeFile(path.join(DIR, `${id}.json`), JSON.stringify({ id, at, ...mail }), "utf8");
}

/** Newest first (the last 50). */
export async function readDevMail(): Promise<DevMail[]> {
  if (!devInboxOn()) return [];
  const names = await readdir(DIR).catch(() => [] as string[]);
  const files = names.filter((n) => /^[0-9A-Za-z-]+\.json$/.test(n)).sort().reverse().slice(0, KEEP);
  const out: DevMail[] = [];
  for (const n of files) {
    try {
      out.push(JSON.parse(await readFile(path.join(DIR, n), "utf8")) as DevMail);
    } catch {
      // a half-written file: skip it
    }
  }
  return out;
}
