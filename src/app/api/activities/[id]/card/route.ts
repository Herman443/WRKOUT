import { cookies } from "next/headers";
import { loadCardData } from "@/lib/card/data";
import { renderWorkoutCard } from "@/lib/card/render";
import { cardStyleFromParams } from "@/lib/card/style";
import { isValidSession, SESSION_COOKIE } from "@/lib/session";

// The shareable workout card as a PNG, styled by the query (see card/style.ts).
// `?download=1` asks the browser to save it.

export async function GET(request: Request, ctx: RouteContext<"/api/activities/[id]/card">) {
  if (!(await isValidSession((await cookies()).get(SESSION_COOKIE)?.value))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "not found" }, { status: 404 });
  const card = await loadCardData(id);
  if (!card) return Response.json({ error: "not found" }, { status: 404 });

  const params = new URL(request.url).searchParams;
  const style = cardStyleFromParams(params);
  const image = await renderWorkoutCard(card.data, style);
  const headers = new Headers(image.headers);
  headers.set("Cache-Control", "private, max-age=300");
  if (params.has("download")) {
    const slug = (style.title || card.data.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "workout";
    headers.set("Content-Disposition", `attachment; filename="wrkout-${card.activity.localDate}-${slug}.png"`);
  }
  return new Response(image.body, { status: 200, headers });
}
