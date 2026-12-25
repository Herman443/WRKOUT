import type { Instrumentation } from "next";

// Saves server errors (failed renders, actions and route handlers) as app feedback notes,
// so `npm run feedback` shows the real message behind an "ERROR 1234567890" digest on the
// phone. Production only: local dev servers often share the production database.
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (!process.env.VERCEL || process.env.NEXT_RUNTIME !== "nodejs") return;
  const e = err instanceof Error ? err : new Error(String(err));
  const digest = typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : "none";
  const code = (x: unknown) =>
    typeof x === "object" && x !== null && "code" in x ? ` [${String((x as { code: unknown }).code)}]` : "";
  const cause = e.cause instanceof Error ? `\ncause: ${e.cause.message}${code(e.cause)}` : "";
  const body = [
    `[auto] server error on ${request.method} ${request.path}`,
    `${context.routeType} ${context.routePath}; digest ${digest}`,
    `${e.name}: ${e.message}${code(e)}${cause}`,
    ...(e.stack?.split("\n").slice(1, 6) ?? []),
  ].join("\n");
  try {
    const [{ db }, { appFeedback }] = await Promise.all([import("@/db"), import("@/db/schema")]);
    await db.insert(appFeedback).values({ body: body.slice(0, 4000), page: request.path.split("?")[0].slice(0, 200) });
  } catch (logError) {
    // The database may be what failed; the platform log still has the original error.
    console.error("could not save server error", logError);
  }
};
