import { NotFoundReport, ReloadButton } from "@/components/not-found-report";

// Shown for unknown URLs and for notFound() in any page. It also records how it was
// reached (see NotFoundReport), to track down 404s that appear after actions.
export default function NotFound() {
  return (
    <div className="mx-auto flex min-h-[60dvh] max-w-sm flex-col justify-center px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-2 text-muted">
        This page doesn&apos;t exist, or what it showed has been removed. A note about it has been saved for debugging.
      </p>
      <div className="mt-6 flex gap-2">
        <ReloadButton />
        {/* A full page load, so a confused client router starts over. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="rounded-xl border border-line bg-paper px-4 py-2.5 text-sm font-medium text-ink">
          Back to Today
        </a>
      </div>
      <NotFoundReport />
    </div>
  );
}
