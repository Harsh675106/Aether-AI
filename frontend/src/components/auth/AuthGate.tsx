import { Fragment, useEffect, type ReactNode } from "react";

import { AuthScreen } from "./AuthScreen";
import { onSignOut, useAuthStore } from "@/services/auth";
import { resetChatSessions } from "@/services/chatSession";
import { useBrowserStore } from "@/stores/browserStore";
import { useMonitoringStore } from "@/stores/monitoringStore";

// When an account signs out, nothing of theirs should stay on screen or keep
// running for the next person: close the floating browser (and its tabs),
// clear the activity feed, and start the next sign-in on a new chat session.
onSignOut(() => {
  void useBrowserStore.getState().closeBrowser();
  useMonitoringStore.getState().clear();
  resetChatSessions();
});

/**
 * Shows the sign-in / sign-up screen until someone is signed in, then the app.
 * The app subtree is keyed by the user id, so switching accounts starts every
 * panel, chat and provider from a clean state.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const status = useAuthStore((state) => state.status);
  const user = useAuthStore((state) => state.user);

  useEffect(() => {
    void useAuthStore.getState().restore();
  }, []);

  if (status === "checking") {
    // Shown while the (bundled) backend starts and the saved session is checked.
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-5 bg-[#02040a]" aria-busy="true">
        <div className="aether-emblem h-14 w-14" aria-hidden="true">
          <span className="aether-emblem__ring" />
          <span className="aether-emblem__ring aether-emblem__ring--inner" />
          <span className="aether-emblem__core" />
        </div>
        <p className="text-[11px] uppercase tracking-[0.38em] text-sky-100/45">Starting Aether…</p>
      </div>
    );
  }
  if (status !== "signed-in" || !user) {
    return <AuthScreen />;
  }
  return <Fragment key={user.id}>{children}</Fragment>;
}
