import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { db } from "@/db";
import { planChanges } from "@/db/schema";
import { isValidSession, SESSION_COOKIE } from "@/lib/session";
import { PlanChangesNotice } from "./plan-changes-notice";

/** Counts the coach's suggested plan changes still waiting for a decision. */
export async function PlanChangesBanner() {
  if (!(await isValidSession((await cookies()).get(SESSION_COOKIE)?.value))) return null;
  const pending = await db.select({ id: planChanges.id }).from(planChanges).where(eq(planChanges.status, "pending"));
  return pending.length > 0 ? <PlanChangesNotice count={pending.length} /> : null;
}
