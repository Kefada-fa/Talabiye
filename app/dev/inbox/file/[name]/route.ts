import { readDevFile } from "@/lib/notifications/dev-inbox";

/** DEV INBOX attachment (development only; 404 elsewhere). */
export async function GET(_request: Request, { params }: RouteContext<"/dev/inbox/file/[name]">) {
  const { name } = await params;
  const bytes = await readDevFile(name);
  if (!bytes) return new Response("Not found", { status: 404 });
  const pdf = name.endsWith(".pdf");
  return new Response(Buffer.from(bytes), {
    headers: { "content-type": pdf ? "application/pdf" : "application/octet-stream", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}
