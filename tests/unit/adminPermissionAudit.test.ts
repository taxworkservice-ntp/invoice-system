import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeResult = { data?: unknown; error?: unknown; count?: number | null };
type QueuedResult = { table: string; op: string | null; result: FakeResult };
type RecordedInsert = { table: string; payload: Record<string, unknown> };

const state = vi.hoisted(() => {
  const queue: QueuedResult[] = [];
  const inserts: RecordedInsert[] = [];
  const authAdmin = {
    createUser: vi.fn(),
    getUserById: vi.fn(),
    updateUserById: vi.fn(),
    deleteUser: vi.fn(),
    generateLink: vi.fn(),
  };
  const supabaseAuth = { auth: { getUser: vi.fn() } };
  return { queue, inserts, authAdmin, supabaseAuth };
});

class FakeQuery implements PromiseLike<FakeResult> {
  table: string;
  op: string = "select";
  payload: Record<string, unknown> | null = null;

  constructor(table: string) {
    this.table = table;
  }

  select() {
    return this;
  }

  insert(payload: Record<string, unknown>) {
    this.op = "insert";
    this.payload = payload;
    return this;
  }

  update(payload: Record<string, unknown>) {
    this.op = "update";
    this.payload = payload;
    return this;
  }

  upsert(payload: Record<string, unknown>) {
    this.op = "upsert";
    this.payload = payload;
    return this;
  }

  delete() {
    this.op = "delete";
    return this;
  }

  eq() {
    return this;
  }

  neq() {
    return this;
  }

  order() {
    return this;
  }

  single() {
    return Promise.resolve(this.finish());
  }

  maybeSingle() {
    return Promise.resolve(this.finish());
  }

  then<TResult1 = FakeResult, TResult2 = never>(
    onfulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return Promise.resolve(this.finish()).then(onfulfilled, onrejected);
  }

  private finish(): FakeResult {
    if (this.op === "insert" && this.payload) {
      state.inserts.push({ table: this.table, payload: this.payload });
    }
    const index = state.queue.findIndex(
      (entry) => entry.table === this.table && (entry.op === null || entry.op === this.op),
    );
    if (index === -1) {
      throw new Error(`Unexpected supabase call: ${this.table} (${this.op})`);
    }
    const [entry] = state.queue.splice(index, 1);
    return entry.result;
  }
}

vi.mock("../../server/handlers/_lib/supabase.js", () => ({
  supabaseAdmin: {
    from: (table: string) => new FakeQuery(table),
    auth: { admin: state.authAdmin },
  },
  supabaseAuth: state.supabaseAuth,
  hasServiceRoleKey: true,
}));

import { requireAdmin } from "../../server/handlers/_lib/auth.js";
import createClientHandler from "../../server/handlers/admin/clients/create.js";
import adminRolesHandler from "../../server/handlers/admin/clients/[id]/roles.js";
import adminMembersHandler from "../../server/handlers/admin/clients/[id]/members.js";

const ADMIN_ID = "admin-user-1";
const CLIENT_ID = "client-workspace-1";
const NEW_CLIENT_ID = "new-client-1";
const ROLE_ID = "role-1";
const MEMBER_ID = "member-row-1";
const MEMBER_USER_ID = "member-user-1";

function respond(table: string, op: string | null, result: FakeResult) {
  state.queue.push({ table, op, result });
}

function queueAdminLookup() {
  respond("profiles", "select", { data: { id: ADMIN_ID, role: "admin" }, error: null });
}

function makeReq(options: { method?: string; query?: Record<string, string>; body?: unknown } = {}) {
  return {
    method: options.method ?? "POST",
    query: options.query ?? {},
    headers: { authorization: "Bearer test-token" },
    body: options.body,
  };
}

function makeRes() {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    setHeader(key: string, value: string) {
      res.headers[key] = value;
      return res;
    },
    send(payload: string) {
      res.body = JSON.parse(payload);
      return res;
    },
  };
  return res;
}

function auditInserts() {
  return state.inserts
    .filter((entry) => entry.table === "client_permission_audit")
    .map((entry) => entry.payload);
}

beforeEach(() => {
  state.queue.length = 0;
  state.inserts.length = 0;
  Object.values(state.authAdmin).forEach((fn) => fn.mockReset());
  state.supabaseAuth.auth.getUser.mockReset();
  state.supabaseAuth.auth.getUser.mockResolvedValue({
    data: { user: { id: ADMIN_ID, email: "admin@example.com" } },
    error: null,
  });
});

describe("requireAdmin audit actor", () => {
  it("returns the authenticated admin id at the top level", async () => {
    queueAdminLookup();
    const admin = await requireAdmin(makeReq());

    expect(admin.id).toBe(ADMIN_ID);
    expect(admin.user.id).toBe(ADMIN_ID);
    expect(admin.profile).toEqual({ id: ADMIN_ID, role: "admin" });
    expect(state.supabaseAuth.auth.getUser).toHaveBeenCalledWith("test-token");
    expect(state.queue).toHaveLength(0);
  });
});

describe("admin permission audit actor id", () => {
  it("records the admin actor id when an admin creates a client", async () => {
    queueAdminLookup();
    state.authAdmin.createUser.mockResolvedValue({
      data: { user: { id: NEW_CLIENT_ID } },
      error: null,
    });
    respond("profiles", "insert", { error: null });
    respond("client_members", "insert", { error: null });
    respond("client_profiles", "insert", { error: null });
    respond("client_permission_audit", "insert", { error: null });

    const res = makeRes();
    await createClientHandler(
      makeReq({
        method: "POST",
        body: { email: "new@example.com", companyName: "New Co", password: "secret123" },
      }),
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(auditInserts()).toHaveLength(1);
    expect(auditInserts()[0]).toMatchObject({
      workspace_user_id: NEW_CLIENT_ID,
      actor_user_id: ADMIN_ID,
      target_member_id: null,
      action: "client.created",
    });
    expect(state.queue).toHaveLength(0);
  });

  it("records the admin actor id for admin role create, update and delete", async () => {
    const role = {
      id: ROLE_ID,
      workspace_user_id: CLIENT_ID,
      name: "Accountant",
      permissions: { canViewReports: true },
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    queueAdminLookup();
    respond("client_roles", "select", { data: null, error: null });
    respond("client_roles", "insert", { data: role, error: null });
    respond("client_permission_audit", "insert", { error: null });

    const createRes = makeRes();
    await adminRolesHandler(
      makeReq({
        method: "POST",
        query: { id: CLIENT_ID },
        body: { name: "Accountant", permissions: { canViewReports: true } },
      }),
      createRes,
    );
    expect(createRes.statusCode).toBe(200);

    queueAdminLookup();
    respond("client_roles", "select", {
      data: { id: ROLE_ID, name: "Accountant", permissions: {} },
      error: null,
    });
    respond("client_roles", "update", {
      data: { ...role, permissions: { canViewReports: false } },
      error: null,
    });
    respond("client_permission_audit", "insert", { error: null });

    const updateRes = makeRes();
    await adminRolesHandler(
      makeReq({
        method: "PATCH",
        query: { id: CLIENT_ID },
        body: { roleId: ROLE_ID, permissions: { canViewReports: false } },
      }),
      updateRes,
    );
    expect(updateRes.statusCode).toBe(200);

    queueAdminLookup();
    respond("client_roles", "select", { data: { id: ROLE_ID, name: "Accountant" }, error: null });
    respond("client_members", "select", { count: 0, error: null });
    respond("client_roles", "delete", { error: null });
    respond("client_permission_audit", "insert", { error: null });

    const deleteRes = makeRes();
    await adminRolesHandler(
      makeReq({
        method: "DELETE",
        query: { id: CLIENT_ID },
        body: { roleId: ROLE_ID },
      }),
      deleteRes,
    );
    expect(deleteRes.statusCode).toBe(200);

    expect(auditInserts().map((payload) => payload.action)).toEqual([
      "custom_role.created",
      "custom_role.updated",
      "custom_role.deleted",
    ]);
    for (const payload of auditInserts()) {
      expect(payload.workspace_user_id).toBe(CLIENT_ID);
      expect(payload.actor_user_id).toBe(ADMIN_ID);
    }
    expect(state.queue).toHaveLength(0);
  });

  it("records the admin actor id for admin member add, password reset, update and delete", async () => {
    const existingMember = {
      id: MEMBER_ID,
      workspace_user_id: CLIENT_ID,
      member_user_id: MEMBER_USER_ID,
      role: "manager",
      status: "active",
      permissions: {},
      custom_role_id: null,
      created_at: "2026-01-01T00:00:00Z",
    };

    queueAdminLookup();
    respond("client_members", "select", { data: { id: "owner-membership" }, error: null });
    state.authAdmin.createUser.mockResolvedValue({
      data: { user: { id: MEMBER_USER_ID, email: "staff@example.com" } },
      error: null,
    });
    respond("profiles", "insert", { error: null });
    respond("client_members", "insert", { data: existingMember, error: null });
    respond("client_roles", "select", { data: [], error: null });
    respond("client_permission_audit", "insert", { error: null });

    const addRes = makeRes();
    await adminMembersHandler(
      makeReq({
        method: "POST",
        query: { id: CLIENT_ID },
        body: { email: "staff@example.com", role: "manager", password: "secret123" },
      }),
      addRes,
    );
    expect(addRes.statusCode).toBe(200);

    queueAdminLookup();
    respond("client_members", "select", {
      data: { member_user_id: MEMBER_USER_ID },
      error: null,
    });
    state.authAdmin.updateUserById.mockResolvedValue({ error: null });
    respond("client_members", "update", { error: null });
    respond("client_permission_audit", "insert", { error: null });

    const resetRes = makeRes();
    await adminMembersHandler(
      makeReq({
        method: "PATCH",
        query: { id: CLIENT_ID },
        body: { memberId: MEMBER_ID, action: "reset-password", password: "newpass123" },
      }),
      resetRes,
    );
    expect(resetRes.statusCode).toBe(200);

    queueAdminLookup();
    respond("client_members", "select", { data: existingMember, error: null });
    respond("client_members", "update", {
      data: { ...existingMember, role: "officer" },
      error: null,
    });
    respond("client_roles", "select", { data: [], error: null });
    respond("client_permission_audit", "insert", { error: null });

    const updateRes = makeRes();
    await adminMembersHandler(
      makeReq({
        method: "PATCH",
        query: { id: CLIENT_ID },
        body: { memberId: MEMBER_ID, role: "officer" },
      }),
      updateRes,
    );
    expect(updateRes.statusCode).toBe(200);

    queueAdminLookup();
    respond("client_members", "select", {
      data: { member_user_id: MEMBER_USER_ID, role: "officer" },
      error: null,
    });
    respond("client_members", "delete", { error: null });
    respond("profiles", "delete", { error: null });
    state.authAdmin.deleteUser.mockResolvedValue({ error: null });
    respond("client_permission_audit", "insert", { error: null });

    const deleteRes = makeRes();
    await adminMembersHandler(
      makeReq({
        method: "DELETE",
        query: { id: CLIENT_ID },
        body: { memberId: MEMBER_ID },
      }),
      deleteRes,
    );
    expect(deleteRes.statusCode).toBe(200);

    expect(auditInserts().map((payload) => payload.action)).toEqual([
      "member.added",
      "member.password-reset",
      "role.change",
      "member.removed",
    ]);
    for (const payload of auditInserts()) {
      expect(payload.workspace_user_id).toBe(CLIENT_ID);
      expect(payload.actor_user_id).toBe(ADMIN_ID);
      expect(payload.target_member_id).toBe(MEMBER_ID);
    }
    expect(state.queue).toHaveLength(0);
  });
});
