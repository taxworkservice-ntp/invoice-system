import { createContext, createElement, useContext, useEffect, useRef, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { supabase } from "../lib/supabase";
import { clearViewAsWorkspaceId, getViewAsWorkspaceId, setViewAsWorkspaceId } from "../lib/viewAs";
import {
  decideAuthBootstrap,
  type AuthBootstrapDecision,
  type AuthBootstrapState,
} from "../lib/authBootstrap";
import type {
  ClientFeature,
  ClientFeatureKey,
  ClientMemberRole,
  Profile,
  ClientProfile,
  UserRole,
} from "../types";

interface AuthContextValue {
  profile: Profile | null;
  clientProfile: ClientProfile | null;
  clientFeatures: ClientFeature[];
  loading: boolean;
  workspaceLoading: boolean;
  error: string | null;
  recovery: boolean;
  viewingAs: boolean;
  setClientProfile: Dispatch<SetStateAction<ClientProfile | null>>;
  refetchWorkspace: () => Promise<void>;
  enterViewAs: (workspaceUserId: string) => void;
  exitViewAs: () => void;
}

/** Focus/visibility re-check of the workspace year setting (cheap, throttled). */
const YEAR_ERA_REFRESH_MS = 30_000;

const AuthContext = createContext<AuthContextValue | null>(null);

async function resolveProfile(userId: string): Promise<Profile> {
  const { data, error } = await supabase.from("profiles").select("*").eq("id", userId).single();

  if (error) throw error;

  const baseProfile = data as Profile;

  if (baseProfile.role === "client") {
    const { data: membership } = await supabase
      .from("client_members")
      .select("workspace_user_id, role, status, permissions, custom_role_id")
      .eq("member_user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (membership?.workspace_user_id) {
      let effectivePermissions = (membership.permissions ??
        null) as Profile["workspace_permissions"];

      if (effectivePermissions == null && membership.custom_role_id) {
        const { data: customRole } = await supabase
          .from("client_roles")
          .select("permissions")
          .eq("id", membership.custom_role_id)
          .maybeSingle();
        effectivePermissions = (customRole?.permissions ??
          null) as Profile["workspace_permissions"];
      }

      return {
        ...baseProfile,
        auth_user_id: userId,
        id: membership.workspace_user_id,
        workspace_user_id: membership.workspace_user_id,
        workspace_role: membership.role as ClientMemberRole,
        workspace_permissions: effectivePermissions,
      };
    }

    return {
      ...baseProfile,
      auth_user_id: userId,
      workspace_user_id: userId,
      workspace_role: "owner",
      workspace_permissions: null,
    };
  }

  if (baseProfile.role === "admin") {
    // Admin "view as client": session-scoped override resolved as the target
    // workspace with owner-equivalent rights. Verified against the stored
    // profile so a stale id fails closed back to the admin session.
    const viewAsId = getViewAsWorkspaceId();
    if (viewAsId) {
      const { data: target } = await supabase
        .from("client_profiles")
        .select("user_id")
        .eq("user_id", viewAsId)
        .maybeSingle();
      if (target) {
        return {
          ...baseProfile,
          auth_user_id: userId,
          id: viewAsId,
          role: "client",
          workspace_user_id: viewAsId,
          workspace_role: "owner",
          workspace_permissions: null,
          viewing_as: true,
        };
      }
      clearViewAsWorkspaceId();
    }
  }

  return {
    ...baseProfile,
    auth_user_id: userId,
    workspace_user_id: userId,
    workspace_role: null,
    workspace_permissions: null,
  };
}

async function resolveWorkspaceData(profile: Profile | null) {
  if (!profile || profile.role !== "client") {
    return { clientProfile: null, clientFeatures: [] as ClientFeature[] };
  }

  const workspaceUserId = profile.workspace_user_id ?? profile.id;
  const [
    { data: clientProfileData, error: clientProfileError },
    { data: featureData, error: featureError },
  ] = await Promise.all([
    supabase.from("client_profiles").select("*").eq("user_id", workspaceUserId).maybeSingle(),
    supabase.from("client_features").select("*").eq("user_id", workspaceUserId).eq("enabled", true),
  ]);

  if (clientProfileError) throw clientProfileError;
  if (featureError) throw featureError;

  return {
    clientProfile: clientProfileData as ClientProfile | null,
    clientFeatures: (featureData ?? []) as ClientFeature[],
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [clientProfile, setClientProfile] = useState<ClientProfile | null>(null);
  const [clientFeatures, setClientFeatures] = useState<ClientFeature[]>([]);
  const [loading, setLoading] = useState(true);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState(false);
  const authUserIdRef = useRef<string | null>(null);
  const profileRef = useRef<Profile | null>(null);
  const reloadProfileRef = useRef<() => void>(() => {});
  // Monotonic tokens make an older profile/workspace response unable to
  // overwrite a newer user or a newer forced reload's state.
  const loadSeqRef = useRef(0);
  const workspaceSeqRef = useRef(0);
  const inFlightUserIdRef = useRef<string | null>(null);

  function updateProfile(nextProfile: Profile | null) {
    profileRef.current = nextProfile;
    setProfile(nextProfile);
  }

  function clearWorkspace() {
    setClientProfile(null);
    setClientFeatures([]);
    setWorkspaceLoading(false);
  }

  function clearAuthState() {
    loadSeqRef.current += 1;
    workspaceSeqRef.current += 1;
    inFlightUserIdRef.current = null;
    authUserIdRef.current = null;
    clearViewAsWorkspaceId();
    updateProfile(null);
    clearWorkspace();
  }

  function enterViewAs(workspaceUserId: string) {
    setViewAsWorkspaceId(workspaceUserId);
    reloadProfileRef.current();
  }

  function exitViewAs() {
    clearViewAsWorkspaceId();
    reloadProfileRef.current();
  }

  useEffect(() => {
    let active = true;

    function isCurrent(token: number, userId: string) {
      return active && loadSeqRef.current === token && authUserIdRef.current === userId;
    }

    function bootstrapState(): AuthBootstrapState {
      return {
        activeUserId: authUserIdRef.current,
        loadedUserId: profileRef.current?.auth_user_id ?? null,
        inFlightUserId: inFlightUserIdRef.current,
      };
    }

    async function signOutAndClear() {
      const tokenAtStart = loadSeqRef.current;
      try {
        await supabase.auth.signOut();
      } catch {
        // ignore — session is already invalid
      }
      // A SIGNED_OUT event or a newer sign-in may have moved state on while
      // signOut() was pending; never let this stale cleanup wipe it.
      if (loadSeqRef.current !== tokenAtStart) return;
      clearAuthState();
      if (active) setLoading(false);
    }

    async function fetchWorkspace(resolvedProfile: Profile | null, token: number, userId: string) {
      if (!isCurrent(token, userId)) return;
      if (!resolvedProfile || resolvedProfile.role !== "client") {
        workspaceSeqRef.current += 1;
        clearWorkspace();
        return;
      }

      const wsToken = ++workspaceSeqRef.current;
      setWorkspaceLoading(true);
      try {
        const workspaceData = await resolveWorkspaceData(resolvedProfile);
        if (isCurrent(token, userId) && workspaceSeqRef.current === wsToken) {
          setClientProfile(workspaceData.clientProfile);
          setClientFeatures(workspaceData.clientFeatures);
        }
      } catch (err: any) {
        if (isCurrent(token, userId) && workspaceSeqRef.current === wsToken) {
          if (err?.status === 400 || err?.status === 401 || err?.code === "PGRST301") {
            void signOutAndClear();
          } else {
            setError(err.message || "Unable to load workspace");
            clearWorkspace();
          }
        }
      } finally {
        if (isCurrent(token, userId) && workspaceSeqRef.current === wsToken) {
          setWorkspaceLoading(false);
        }
      }
    }

    async function fetchProfile(userId: string, token: number) {
      try {
        setError(null);
        const resolvedProfile = await resolveProfile(userId);
        if (!isCurrent(token, userId)) return;
        updateProfile(resolvedProfile);
        await fetchWorkspace(resolvedProfile, token, userId);
      } catch (err: any) {
        if (!isCurrent(token, userId)) return;
        if (err?.status === 400 || err?.status === 401 || err?.code === "PGRST301") {
          void signOutAndClear();
        } else {
          setError(err.message || "Unable to load profile");
          clearAuthState();
          setLoading(false);
        }
      } finally {
        if (isCurrent(token, userId)) {
          inFlightUserIdRef.current = null;
          setLoading(false);
        }
      }
    }

    // Applies the dedupe decision from lib/authBootstrap: a load starts with a
    // fresh token, so any earlier profile/workspace response is ignored.
    function applyDecision(decision: AuthBootstrapDecision) {
      if (decision.action === "skip") return;
      if (decision.action === "clear") {
        clearAuthState();
        setLoading(false);
        return;
      }
      const token = ++loadSeqRef.current;
      authUserIdRef.current = decision.userId;
      inFlightUserIdRef.current = decision.userId;
      if (decision.showLoading) setLoading(true);
      void fetchProfile(decision.userId, token);
    }

    // Re-resolution entry point for enter/exitViewAs (effect runs once).
    reloadProfileRef.current = () => {
      const uid = authUserIdRef.current;
      if (uid) {
        applyDecision(decideAuthBootstrap(bootstrapState(), "force-reload", uid));
      }
    };

    supabase.auth.getSession().then(async ({ data: { session }, error: sessionError }) => {
      if (!active) return;
      if (sessionError) {
        await supabase.auth.signOut();
        if (!active) return;
        clearAuthState();
        setLoading(false);
        return;
      }
      if (session?.expires_at && session.expires_at * 1000 <= Date.now()) {
        const { error: refreshError } = await supabase.auth.refreshSession();
        if (!active) return;
        if (refreshError) {
          await supabase.auth.signOut();
          if (!active) return;
          clearAuthState();
          setLoading(false);
          return;
        }
      }
      if (!active) return;
      if (session && window.location.hash.includes("type=recovery")) {
        setRecovery(true);
      }
      const userId = session?.user?.id ?? null;
      applyDecision(decideAuthBootstrap(bootstrapState(), "get-session", userId));
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY") {
        setRecovery(true);
        setLoading(false);
        return;
      }
      const userId = session?.user?.id ?? null;
      if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        applyDecision(
          decideAuthBootstrap(
            bootstrapState(),
            event === "SIGNED_IN" ? "signed-in" : "user-updated",
            userId,
          ),
        );
        return;
      }
      if (event === "SIGNED_OUT") {
        applyDecision(decideAuthBootstrap(bootstrapState(), "signed-out", null));
        return;
      }
      if (event === "INITIAL_SESSION") {
        applyDecision(decideAuthBootstrap(bootstrapState(), "initial-session", userId));
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
      loadSeqRef.current += 1;
      workspaceSeqRef.current += 1;
      inFlightUserIdRef.current = null;
    };
  }, []);

  /**
   * The workspace's year system can change while a tab is open (an
   * administrator flips ค.ศ./พ.ศ. in the client's Manage tab) and the client
   * app caches `clientProfile` for the whole session. Without this, one card
   * would show a freshly-issued พ.ศ. document number beside a ค.ศ. date
   * formatted from the stale profile.
   *
   * Only the era is re-read, and the state is replaced *only when it actually
   * changed* — a page may hold unsaved edits hydrated from `clientProfile`, and
   * a focus refetch must never re-hydrate them.
   */
  useEffect(() => {
    if (!profile || profile.role !== "client") return;
    const workspaceUserId = profile.workspace_user_id ?? profile.id;
    let lastCheckedAt = 0;

    async function refreshYearEra() {
      if (Date.now() - lastCheckedAt < YEAR_ERA_REFRESH_MS) return;
      lastCheckedAt = Date.now();
      const { data, error: eraError } = await supabase
        .from("client_profiles")
        .select("year_era")
        .eq("user_id", workspaceUserId)
        .maybeSingle();
      if (eraError || !data) return;
      setClientProfile((prev) =>
        prev && prev.year_era !== data.year_era ? { ...prev, year_era: data.year_era } : prev,
      );
    }

    function onVisible() {
      if (document.visibilityState === "visible") void refreshYearEra();
    }

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [profile]);

  async function refetchWorkspace() {
    const currentProfile = profileRef.current;
    const requestAuthId = currentProfile?.auth_user_id ?? authUserIdRef.current;
    const wsToken = ++workspaceSeqRef.current;
    setWorkspaceLoading(true);
    try {
      const workspaceData = await resolveWorkspaceData(currentProfile);
      if (workspaceSeqRef.current !== wsToken || authUserIdRef.current !== requestAuthId) return;
      setClientProfile(workspaceData.clientProfile);
      setClientFeatures(workspaceData.clientFeatures);
      setError(null);
    } catch (err: any) {
      if (workspaceSeqRef.current !== wsToken || authUserIdRef.current !== requestAuthId) return;
      setError(err.message || "Unable to load workspace");
    } finally {
      if (workspaceSeqRef.current === wsToken) setWorkspaceLoading(false);
    }
  }

  return createElement(
    AuthContext.Provider,
    {
      value: {
        profile,
        clientProfile,
        clientFeatures,
        loading,
        workspaceLoading,
        error,
        recovery,
        viewingAs: profile?.viewing_as === true,
        setClientProfile,
        refetchWorkspace,
        enterViewAs,
        exitViewAs,
      },
    },
    children,
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}

export function useWorkspaceRole() {
  const { profile, loading, recovery } = useAuth();
  const workspaceRole = profile?.workspace_role ?? null;

  return {
    profile,
    loading,
    recovery,
    workspaceUserId: profile?.workspace_user_id ?? profile?.id,
    workspaceRole,
    workspacePermissions: profile?.workspace_permissions ?? null,
    isWorkspaceOwner: workspaceRole === "owner",
    isWorkspaceManager: workspaceRole === "manager",
    isWorkspaceOfficer: workspaceRole === "officer",
  };
}

export function useClientProfile(userId: string | undefined) {
  const { profile, clientProfile, workspaceLoading, setClientProfile } = useAuth();
  const workspaceUserId = profile?.workspace_user_id ?? profile?.id;
  const matchesActiveWorkspace = Boolean(userId && workspaceUserId && userId === workspaceUserId);

  return {
    clientProfile: matchesActiveWorkspace ? clientProfile : null,
    loading: Boolean(userId) && matchesActiveWorkspace && workspaceLoading,
    setClientProfile,
  };
}

export function useWorkspaceFeatures(userId: string | undefined) {
  const { profile, clientFeatures, workspaceLoading, refetchWorkspace } = useAuth();
  const workspaceUserId = profile?.workspace_user_id ?? profile?.id;
  const matchesActiveWorkspace = Boolean(userId && workspaceUserId && userId === workspaceUserId);
  const features = matchesActiveWorkspace ? clientFeatures : [];
  const enabledKeys = new Set(features.map((feature) => feature.feature_key));

  return {
    features,
    loading: Boolean(userId) && matchesActiveWorkspace && workspaceLoading,
    refetch: refetchWorkspace,
    hasFeature: (key: ClientFeatureKey) => enabledKeys.has(key),
  };
}

export function useRole(): {
  role: UserRole | null;
  isAdmin: boolean;
  isClient: boolean;
  loading: boolean;
} {
  const { profile, loading } = useAuth();
  return {
    role: profile?.role ?? null,
    isAdmin: profile?.role === "admin",
    isClient: profile?.role === "client",
    loading,
  };
}
