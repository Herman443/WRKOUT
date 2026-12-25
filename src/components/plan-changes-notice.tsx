"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** High-visibility banner on every page; hidden on the coach page, where the changes are listed. */
export function PlanChangesNotice({ count }: { count: number }) {
  if (usePathname() === "/coach") return null;
  return (
    <div role="status" className="-mt-4 mb-6 flex items-center justify-between gap-3 rounded-2xl bg-warn px-4 py-3 text-[#1c1406]">
      <div className="min-w-0">
        <p className="font-semibold">
          {count === 1 ? "Your coach suggests a plan change" : `Your coach suggests ${count} plan changes`}
        </p>
        <p className="text-sm opacity-80">Nothing changes until you approve it.</p>
      </div>
      <Link
        href="/coach"
        className="flex shrink-0 items-center gap-1.5 rounded-xl bg-[#1c1406] px-3.5 py-2 text-sm font-medium text-white"
      >
        Review
        <ArrowRight size={16} aria-hidden />
      </Link>
    </div>
  );
}
