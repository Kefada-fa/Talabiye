import "server-only";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/*
 * The DEV INBOX: while developing (NODE_ENV = development) with no RESEND_API_KEY, every email
 * the app "sends" is saved as a small JSON file in .dev-mail/ (git-ignored) and shown at
 * http://localhost:3000/dev/inbox. Never used in production.
 */
export type DevMail = { id: string; at: string; to: string; subject: string; text: string; html: string; files?: { name: string; filename?: string; size: number }[] };

const DIR = path.join(process.cwd(), ".dev-mail");
const KEEP = 50;

export const devInboxOn = () => process.env.NODE_ENV === "development";

export async function saveDevMail(mail: {
  to: string; subject: string; text: string; html: string; attachments?: { filename: string; content: Uint8Array }[];
}): Promise<void> {
  if (!devInboxOn()) return;
  await mkdir(DIR, { recursive: true });
  const at = new Date().toISOString();
  const id = `${at.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
  // Attachments next to the email: <id>--<n>.<ext> (opened from the inbox page).
  const files: { name: string; filename: string; size: number }[] = [];
  for (const [i, a] of (mail.attachments ?? []).entries()) {
    const ext = (/\.([a-z0-9]{1,5})$/i.exec(a.filename)?.[1] ?? "bin").toLowerCase();
    const name = `${id}--${i}.${ext}`;
    await writeFile(path.join(DIR, name), a.content);
    files.push({ name, filename: a.filename.slice(0, 120), size: a.content.byteLength });
  }
  const { attachments: _skip, ...rest } = mail;
  void _skip;
  await writeFile(path.join(DIR, `${id}.json`), JSON.stringify({ id, at, ...rest, files }), "utf8");
}

/** One attachment's bytes (dev only; names from the inbox list only). */
export async function readDevFile(name: string): Promise<Uint8Array | null> {
  if (!devInboxOn() || !/^[0-9A-Za-z-]+--\d+\.[a-z0-9]{1,5}$/.test(name)) return null;
  return readFile(path.join(DIR, name)).catch(() => null);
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
