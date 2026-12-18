/**
 * Pure dedupe decisions for the AuthProvider profile/workspace bootstrap.
 *
 * Supabase can surface the same session through several entry points on first
 * load (`getSession()` resolving plus `onAuthStateChange` emitting
 * `INITIAL_SESSION` and sometimes `SIGNED_IN`). The provider must fetch the
 * profile + workspace once per user for all of those, while still forcing a
 * genuine reload for `USER_UPDATED`, view-as switches, and a sign-out/sign-in.
 */

export interface AuthBootstrapState {
  /** Auth user id the provider is currently bound to; null when signed out. */
  activeUserId: string | null;
  /** Auth user id whose profile is currently loaded; null if none. */
  loadedUserId: string | null;
  /** Auth user id of a profile/workspace load currently in flight; null if none. */
  inFlightUserId: string | null;
}

export type AuthBootstrapEvent =
  "get-session" | "initial-session" | "signed-in" | "user-updated" | "force-reload" | "signed-out";

export type AuthBootstrapDecision =
  | { action: "load"; userId: string; showLoading: boolean }
  | { action: "skip" }
  | { action: "clear" };

export function decideAuthBootstrap(
  state: AuthBootstrapState,
  event: AuthBootstrapEvent,
  sessionUserId: string | null,
): AuthBootstrapDecision {
  if (event === "signed-out") return { action: "clear" };

  if (!sessionUserId) {
    // Session lookup and INITIAL_SESSION can both report "no signed-in user".
    // Either one clears the state; the other is a no-op.
    if (event === "get-session" || event === "initial-session") return { action: "clear" };
    return { action: "skip" };
  }

  // USER_UPDATED can change the profile row / metadata for the same user and
  // enter/exitViewAs changes the workspace resolution without changing auth
  // identity — both always re-resolve.
  if (event === "user-updated" || event === "force-reload") {
    return { action: "load", userId: sessionUserId, showLoading: true };
  }

  const sameUserLoaded =
    state.activeUserId === sessionUserId && state.loadedUserId === sessionUserId;
  const sameUserInFlight = state.inFlightUserId === sessionUserId;
  if (sameUserLoaded || sameUserInFlight) return { action: "skip" };

  // getSession's caller already starts with loading=true; keep its existing
  // behavior (it never raised loading itself, only cleared it on failure).
  return {
    action: "load",
    userId: sessionUserId,
    showLoading: event !== "get-session",
  };
}
