import { describe, expect, it } from "vitest";
import {
  decideAuthBootstrap,
  type AuthBootstrapDecision,
  type AuthBootstrapEvent,
  type AuthBootstrapState,
} from "../../src/lib/authBootstrap";

const EMPTY: AuthBootstrapState = {
  activeUserId: null,
  loadedUserId: null,
  inFlightUserId: null,
};

const A = "11111111-1111-1111-1111-111111111111";
const B = "22222222-2222-2222-2222-222222222222";

/** Mirrors the provider's ref transitions between bootstrap decisions. */
function applyDecision(
  state: AuthBootstrapState,
  decision: AuthBootstrapDecision,
): AuthBootstrapState {
  if (decision.action === "skip") return state;
  if (decision.action === "clear") return { ...EMPTY };
  return {
    activeUserId: decision.userId,
    loadedUserId: state.activeUserId === decision.userId ? state.loadedUserId : null,
    inFlightUserId: decision.userId,
  };
}

function finishLoad(state: AuthBootstrapState, userId: string): AuthBootstrapState {
  return { ...state, loadedUserId: userId, inFlightUserId: null };
}

function loaded(userId: string): AuthBootstrapState {
  return { activeUserId: userId, loadedUserId: userId, inFlightUserId: null };
}

function loading(userId: string): AuthBootstrapState {
  return { activeUserId: userId, loadedUserId: null, inFlightUserId: userId };
}

function decide(
  state: AuthBootstrapState,
  event: AuthBootstrapEvent,
  sessionUserId: string | null,
) {
  return decideAuthBootstrap(state, event, sessionUserId);
}

describe("auth bootstrap dedupe", () => {
  it("loads once when getSession wins the startup race with INITIAL_SESSION and SIGNED_IN", () => {
    let state: AuthBootstrapState = EMPTY;
    const decisions = (["get-session", "initial-session", "signed-in"] as const).map((event) => {
      const decision = decide(state, event, A);
      state = applyDecision(state, decision);
      return decision;
    });

    expect(decisions[0]).toEqual({ action: "load", userId: A, showLoading: false });
    expect(decisions[1]).toEqual({ action: "skip" });
    expect(decisions[2]).toEqual({ action: "skip" });

    state = finishLoad(state, A);
    expect(decide(state, "get-session", A)).toEqual({ action: "skip" });
  });

  it("loads once when INITIAL_SESSION wins and getSession resolves later", () => {
    let state: AuthBootstrapState = EMPTY;
    const initial = decide(state, "initial-session", A);
    expect(initial).toEqual({ action: "load", userId: A, showLoading: true });
    state = applyDecision(state, initial);

    expect(decide(state, "get-session", A)).toEqual({ action: "skip" });
    expect(decide(state, "signed-in", A)).toEqual({ action: "skip" });
  });

  it("skips SIGNED_IN and getSession while the same user is already loaded or in flight", () => {
    expect(decide(loaded(A), "signed-in", A)).toEqual({ action: "skip" });
    expect(decide(loaded(A), "get-session", A)).toEqual({ action: "skip" });
    expect(decide(loading(A), "signed-in", A)).toEqual({ action: "skip" });
    expect(decide(loading(A), "initial-session", A)).toEqual({ action: "skip" });
  });

  it("reloads when another user signs in, even over the previous user's loaded state or in-flight load", () => {
    const expected = { action: "load", userId: B, showLoading: true };
    expect(decide(loaded(A), "signed-in", B)).toEqual(expected);
    expect(decide(loading(A), "signed-in", B)).toEqual(expected);
  });

  it("always reloads on USER_UPDATED for the same user", () => {
    const expected = { action: "load", userId: A, showLoading: true };
    expect(decide(loaded(A), "user-updated", A)).toEqual(expected);
    expect(decide(loading(A), "user-updated", A)).toEqual(expected);
  });

  it("always reloads on view-as enter/exit (force-reload) for the same user", () => {
    const expected = { action: "load", userId: A, showLoading: true };
    expect(decide(loaded(A), "force-reload", A)).toEqual(expected);
    expect(decide(loading(A), "force-reload", A)).toEqual(expected);
  });

  it("clears on sign-out and does not skip the same user's next sign-in", () => {
    const cleared = decide(loaded(A), "signed-out", null);
    expect(cleared).toEqual({ action: "clear" });
    let state = applyDecision(loaded(A), cleared);
    expect(state).toEqual(EMPTY);

    const signedBackIn = decide(state, "signed-in", A);
    expect(signedBackIn).toEqual({ action: "load", userId: A, showLoading: true });
    state = applyDecision(state, signedBackIn);
    expect(state.inFlightUserId).toBe(A);
  });

  it("clears on session-less lookups and ignores user-less SIGNED_IN / USER_UPDATED events", () => {
    expect(decide(loading(A), "get-session", null)).toEqual({ action: "clear" });
    expect(decide(loading(A), "initial-session", null)).toEqual({ action: "clear" });
    expect(decide(EMPTY, "signed-in", null)).toEqual({ action: "skip" });
    expect(decide(EMPTY, "user-updated", null)).toEqual({ action: "skip" });
    expect(decide(EMPTY, "force-reload", null)).toEqual({ action: "skip" });
  });
});
