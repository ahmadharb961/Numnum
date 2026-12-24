import { getCreatorActor } from "@/server/auth";

/** The creator studio. An admin managing a creator sees who they're working as, and a way back. */
export default async function CreatorLayout({ children }: { children: React.ReactNode }) {
  const me = await getCreatorActor();
  return (
    <>
      {me?.asAdmin && (
        <form
          action="/admin/exit-creator"
          method="post"
          dir="ltr"
          className="fixed inset-x-0 z-[70] mx-auto flex w-fit max-w-[calc(100%-2rem)] items-center gap-3 rounded-full bg-ink py-2 pe-2 ps-4 text-sm text-white shadow-lg"
          style={{ bottom: "calc(var(--safe-bottom) + 84px)" }}
          data-testid="admin-creator-bar"
        >
          <span className="truncate">
            Admin: managing <b>{me.asAdmin.name}</b> (@{me.asAdmin.handle})
          </span>
          <button type="submit" className="rounded-full bg-white/15 px-3 py-1 text-xs font-bold hover:bg-white/25">
            Back to admin
          </button>
        </form>
      )}
      {children}
      {/* Room under the page so the bar never covers its last lines. */}
      {me?.asAdmin && <div aria-hidden className="h-16" />}
    </>
  );
}
