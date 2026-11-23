import { cookies } from "next/headers";
import { z } from "zod";
import { db } from "@/db";
import { appFeedback } from "@/db/schema";
import { isValidSession, SESSION_COOKIE } from "@/lib/session";

// Client-side problem reports (currently: 404 pages), saved as app feedback notes so they
// show up in `npm run feedback`. A route handler rather than a server action, so it still
// works when server actions are what is failing.

const reportSchema = z.object({
  kind: z.literal("404"),
  url: z.string().max(500),
  referrer: z.string().max(500).optional(),
  standalone: z.boolean().optional(),
  userAgent: z.string().max(300).optional(),
  trail: z.array(z.object({ at: z.string().max(40), event: z.string().max(200) })).max(20).default([]),
});

export async function POST(request: Request) {
  if (!(await isValidSession((await cookies()).get(SESSION_COOKIE)?.value))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const parsed = reportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid" }, { status: 400 });
  const r = parsed.data;

  const time = (iso: string) => iso.slice(11, 19);
  const body = [
    `[auto] 404 at ${r.url}`,
    `referrer: ${r.referrer || "none"}; ${r.standalone ? "home-screen app" : "browser"}; ${r.userAgent ?? "?"}`,
    "steps before (UTC):",
    ...(r.trail.length ? r.trail.map((t) => `  ${time(t.at)} ${t.event}`) : ["  (none recorded)"]),
  ].join("\n");

  await db.insert(appFeedback).values({ body: body.slice(0, 4000), page: r.url.slice(0, 200) });
  return Response.json({ ok: true });
}
