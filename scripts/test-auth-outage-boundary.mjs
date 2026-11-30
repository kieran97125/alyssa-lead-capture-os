import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(path, stubs = {}) {
  const compiled = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: path,
  });
  const loaded = { exports: {} };
  new Function("require", "module", "exports", compiled.outputText)(
    (name) => Object.hasOwn(stubs, name) ? stubs[name] : require(name), loaded, loaded.exports,
  );
  return loaded.exports;
}
const deadline = load("src/lib/supabase/requestDeadline.ts");
const permissions = load("src/lib/security/workspacePermissions.ts");
const authConfig = load("src/lib/supabase/authConfig.ts");
const gosPartnerBrand = load("src/lib/acquisition/gosPartnerBrand.ts");
const identity = { userId: "synthetic-user", email: "synthetic@example.invalid" };
const member = { id: "synthetic-member", auth_user_id: identity.userId, email: identity.email, workspace_role: "marketer", status: "active", is_master: false, workspace_id: "synthetic-workspace" };
const customerWorkspace = { id: member.workspace_id, slug: "fixture-customer", display_name: "Fixture customer", status: "active", is_legacy_customer: true, isolation_status: "pending" };

function workspaceFixture(respond) {
  const requests = [];
  const client = createClient("https://synthetic.invalid", "synthetic-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const request = { url: new URL(String(input)), method: init.method, signal: init.signal };
      requests.push(request);
      return respond(request);
    } },
  });
  const workspace = load("src/lib/security/workspaceAuth.ts", {
    "server-only": {},
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => client },
    "@/lib/supabase/requestDeadline": { ...deadline, createAuthRequestDeadline: () => deadline.createAuthRequestDeadline({ timeoutMs: 60 }) },
    "@/lib/security/workspacePermissions": permissions,
  });
  return { workspace, requests };
}
const json = (body, init) => new Response(JSON.stringify(body), init);
const normalResponse = (request) => json(request.url.pathname.endsWith("/workspace_members") ? [member]
  : request.url.pathname.endsWith("/marketing_workspaces") ? [customerWorkspace]
  : request.url.pathname.endsWith("/workspace_member_brand_access") ? [{ brand_id: "permitted-brand", status: "active", workspace_id: member.workspace_id }]
  : [{ module_key: "dashboard", can_access: true }, { module_key: "settings", can_access: false }]);

test("workspace access retains exact allowed brands and module denials", async () => {
  const { workspace, requests } = workspaceFixture(normalResponse);
  const result = await workspace.getWorkspaceMemberAccess(identity);
  assert.deepEqual(result.brandIds, ["permitted-brand"]);
  assert.equal(workspace.canAccessWorkspaceModule(result, "dashboard"), true);
  assert.equal(workspace.canAccessWorkspaceModule(result, "settings"), false);
  assert.equal(result.isMaster, false);
  assert.equal(result.accountScope, "customer");
  assert.equal(result.workspaceId, member.workspace_id);
  const grantRead = requests.find(request => request.url.pathname.endsWith("/workspace_member_brand_access"));
  assert.equal(grantRead.url.searchParams.get("workspace_id"), `eq.${member.workspace_id}`);
  assert.equal(grantRead.url.searchParams.get("member_id"), `eq.${member.id}`);
});

test("foreign or missing workspace ownership in a returned Brand grant fails closed", async () => {
  for (const workspace_id of [undefined, null, "foreign-workspace"]) {
    const { workspace } = workspaceFixture(request => request.url.pathname.endsWith("/workspace_member_brand_access")
      ? json([{ brand_id: "foreign-brand", status: "active", workspace_id }]) : normalResponse(request));
    await assert.rejects(workspace.getWorkspaceMemberAccess(identity), workspace.WorkspaceAccessUnavailableError);
  }
});

test("customer owner retains protected management rights without a platform-style master flag", async () => {
  const { workspace } = workspaceFixture((request) => request.url.pathname.endsWith("/workspace_members")
    ? json([{ ...member, workspace_role: "owner", is_master: false }]) : normalResponse(request));
  const result = await workspace.getWorkspaceMemberAccess(identity);
  assert.equal(result.accountScope, "customer");
  assert.equal(result.isMaster, true);
  assert.equal(workspace.canAccessWorkspaceModule(result, "settings"), true);
});

test("missing, suspended and additional unqualified customer workspaces cannot gain data access", async () => {
  for (const candidate of [null, { ...customerWorkspace, status: "suspended" }, { ...customerWorkspace, is_legacy_customer: false, isolation_status: "qualified" }]) {
    const { workspace, requests } = workspaceFixture((request) => request.url.pathname.endsWith("/marketing_workspaces")
      ? json(candidate ? [candidate] : []) : normalResponse(request));
    assert.equal(await workspace.getWorkspaceMemberAccess(identity, { activate: true }), null);
    assert.ok(requests.every(request => request.method === "GET"));
  }
});

test("missing, suspended, removed, mismatched members remain genuine denials", async () => {
  for (const candidate of [null, { ...member, status: "suspended" }, { ...member, status: "removed" }, { ...member, auth_user_id: "different" }, { ...member, email: "different@example.invalid" }]) {
    const { workspace, requests } = workspaceFixture(() => json(candidate ? [candidate] : []));
    assert.equal(await workspace.getWorkspaceMemberAccess(identity, { activate: true }), null);
    assert.ok(requests.every((request) => request.method === "GET"));
  }
});

test("HTTP503 with long Retry-After fails immediately without SDK retries or uninvited result", async () => {
  const { workspace, requests } = workspaceFixture(() => json({ message: "synthetic outage" }, { status: 503, headers: { "retry-after": "86400" } }));
  await assert.rejects(workspace.getWorkspaceMemberAccess(identity), workspace.WorkspaceAccessUnavailableError);
  assert.equal(requests.length, 1);
});

test("permission lookup faults fail closed even for a valid member", async () => {
  const { workspace } = workspaceFixture((request) => request.url.pathname.endsWith("/workspace_member_brand_access")
    ? json({ message: "synthetic outage" }, { status: 503 }) : normalResponse(request));
  await assert.rejects(workspace.getWorkspaceMemberAccess(identity), workspace.WorkspaceAccessUnavailableError);
});

test("invitation activation is awaited, bounded and never automatically retried", async () => {
  const { workspace, requests } = workspaceFixture((request) => request.method === "PATCH"
    ? new Promise(() => {}) : request.url.pathname.endsWith("/workspace_members") ? json([{ ...member, status: "invited" }]) : normalResponse(request));
  await assert.rejects(workspace.getWorkspaceMemberAccess(identity, { activate: true }), workspace.WorkspaceAccessUnavailableError);
  assert.equal(requests.filter((request) => request.method === "PATCH").length, 1);
  assert.equal(requests.at(-1).signal.aborted, true);
  assert.equal(requests.length, 3, "never continue to permission reads or return access after activation timeout");
});

function proxyFixture({ authOutage = false, memberOutage = false, breakGlass = false, validSigned = false, signedLevel = "admin", platformOperator = false, gosOrigin = "" } = {}) {
  const rotated = NextResponse.next();
  rotated.cookies.set("sb-synthetic-auth-token", "rotated", { httpOnly: true, sameSite: "lax" });
  const workspace = workspaceFixture(normalResponse).workspace;
  const loaded = load("src/proxy.ts", {
    "next/server": { NextResponse },
    "@/lib/acquisition/gosPartnerBrand": { ...gosPartnerBrand, getGosPartnerOrigin: () => gosPartnerBrand.getGosPartnerOrigin(gosOrigin) },
    "@/lib/attribution/publicAttributionCookie": {},
    "@/lib/security/routeBoundary": load("src/lib/security/routeBoundary.ts"),
    "@/lib/security/internalAccess": {
      adminSessionCookieName: "synthetic-admin",
      isAdminPasswordGateEnabled: () => true,
      verifySignedAdminSession: async () => ({ ok: validSigned, source: "shared_password", accessLevel: signedLevel }),
    },
    "@/lib/supabase/authConfig": { getSupabasePublicAuthConfig: () => ({ ready: true }), isWorkspaceEmailAuthRequired: () => true, isBreakGlassPasswordEnabled: () => breakGlass },
    "@/lib/supabase/authProxy": { hasSupabaseAuthCookie: () => true, refreshSupabaseAuth: async () => ({ response: rotated, identity: authOutage ? null : identity, unavailable: authOutage }) },
    "@/lib/security/workspaceAuth": {
      ...workspace,
      getWorkspaceMemberAccess: async () => { if (memberOutage) throw new workspace.WorkspaceAccessUnavailableError(); return null; },
    },
    "@/lib/security/platformAccess": { getPlatformOperatorAccess: async () => platformOperator ? { scope: "platform", role: "owner" } : null },
  });
  return { proxy: loaded.proxy, rotated };
}

test("GOS branded origin blocks internal routes and preserves the ordinary host auth boundary", async () => {
  const { proxy } = proxyFixture({ gosOrigin: "https://go.gosbeauty.com", authOutage: true });
  for (const path of ["/dashboard", "/login", "/campaigns/partners", "/platform", "/embed/ordinary-form", "/manifest.webmanifest"]) {
    assert.equal((await proxy(new NextRequest("https://go.gosbeauty.com" + path))).status, 404, path);
  }
  const root = await proxy(new NextRequest("https://go.gosbeauty.com/"));
  assert.equal(new URL(root.headers.get("location")).origin, gosPartnerBrand.gosWebsite);
  const ordinary = await proxy(new NextRequest("https://synthetic.invalid/dashboard"));
  assert.equal(new URL(ordinary.headers.get("location")).searchParams.get("error"), "auth_unavailable");
  assert.equal(ordinary.cookies.get("sb-synthetic-auth-token").value, "rotated");
});

test("Shared GOS registration host preserves ordinary public and admin route boundaries", async () => {
  const origin = "https://go.beautytrialhk.com";
  const baseline = proxyFixture({ authOutage: true });
  const shared = proxyFixture({ gosOrigin: origin, authOutage: true });
  for (const path of ["/", "/embed/ordinary-form", "/api/public/leads", "/manifest.webmanifest", "/legal/ineffable/privacy", "/dashboard", "/login", "/campaigns/partners", "/platform"]) {
    const before = await baseline.proxy(new NextRequest(origin + path));
    const after = await shared.proxy(new NextRequest(origin + path));
    assert.equal(after.status, before.status, path);
    assert.equal(after.headers.get("location"), before.headers.get("location"), path);
    assert.equal(after.headers.get("x-middleware-next"), before.headers.get("x-middleware-next"), path);
  }
});

test("Proxy auth/member outages redirect with preserved rotated cookies and sanitized next", async () => {
  for (const flags of [{ authOutage: true }, { memberOutage: true }]) {
    const { proxy } = proxyFixture(flags);
    const response = await proxy(new NextRequest("https://synthetic.invalid/dashboard?brandId=permitted-brand"));
    const target = new URL(response.headers.get("location"));
    assert.equal(target.pathname, "/login");
    assert.equal(target.searchParams.get("error"), "auth_unavailable");
    assert.equal(target.searchParams.get("next"), "/dashboard?brandId=permitted-brand");
    assert.equal(response.cookies.get("sb-synthetic-auth-token").value, "rotated");
    assert.equal(response.cookies.get("sb-synthetic-auth-token").httpOnly, true);
  }
});

test("outage never opens fallback; explicit breakglass still requires signature and master constraints", async () => {
  for (const flags of [{ breakGlass: false, validSigned: true }, { breakGlass: true, validSigned: false }]) {
    const { proxy } = proxyFixture({ authOutage: true, ...flags });
    const response = await proxy(new NextRequest("https://synthetic.invalid/dashboard"));
    assert.equal(new URL(response.headers.get("location")).searchParams.get("error"), "auth_unavailable");
  }
  const permitted = proxyFixture({ authOutage: true, breakGlass: true, validSigned: true });
  assert.equal(await permitted.proxy(new NextRequest("https://synthetic.invalid/dashboard")), permitted.rotated);
  const denied = await permitted.proxy(new NextRequest("https://synthetic.invalid/data-sources"));
  assert.equal(new URL(denied.headers.get("location")).searchParams.get("error"), "master_required");
});

test("platform routing independently rejects customer master sessions and requires verified operator access", async () => {
  const denied = await proxyFixture({ breakGlass: true, validSigned: true, signedLevel: "master" }).proxy(new NextRequest("https://synthetic.invalid/platform"));
  assert.equal(new URL(denied.headers.get("location")).searchParams.get("error"), "platform_required");
  const allowed = proxyFixture({ platformOperator: true });
  assert.equal(await allowed.proxy(new NextRequest("https://synthetic.invalid/platform")), allowed.rotated);
  const unavailable = await proxyFixture({ authOutage: true, platformOperator: true }).proxy(new NextRequest("https://synthetic.invalid/platform"));
  assert.equal(new URL(unavailable.headers.get("location")).searchParams.get("error"), "auth_unavailable");
});

test("server access does not turn provider errors or configured invalid sessions into open access", async () => {
  const workspace = workspaceFixture(normalResponse).workspace;
  for (const outage of [false, true]) {
    const internal = load("src/lib/security/internalAccessServer.ts", {
      "next/headers": { cookies: async () => ({ get: () => undefined }) },
      react: { cache: (fn) => fn },
      "@/lib/supabase/admin": {},
      // The real verifier returns this in an unconfigured development setup;
      // it is not a signed emergency session and cannot bypass configured Auth.
      "@/lib/security/internalAccess": { isAdminPasswordGateEnabled: () => false, verifySignedAdminSession: async () => ({ ok: true, source: "development_not_configured", accessLevel: "master" }) },
      "@/lib/supabase/authConfig": { getSupabasePublicAuthConfig: () => ({ ready: true }), isWorkspaceEmailAuthRequired: () => false, isBreakGlassPasswordEnabled: () => true },
      "@/lib/supabase/authServer": { createSupabaseServerAuthClient: async () => ({ authDeadline: { run: (fn) => fn() }, auth: { getClaims: async () => ({ data: null, error: { name: outage ? "AuthRetryableFetchError" : "AuthApiError", status: outage ? 0 : 401 } }) } }) },
      "@/lib/supabase/requestDeadline": deadline,
      "@/lib/security/workspaceAuth": workspace,
      "@/lib/security/workspacePermissions": permissions,
    });
    if (outage) await assert.rejects(internal.getCurrentInternalAccess(), workspace.WorkspaceAccessUnavailableError);
    else {
      assert.equal((await internal.getCurrentInternalAccess()).source, "unauthenticated");
      assert.equal((await internal.requireModuleAccess("dashboard")).allowed, false);
    }
  }
});

function finalizeFixture({ serviceError = false, invalid = false, missingMember = false, memberError = false } = {}) {
  let signOuts = 0;
  let writes = 0;
  const deferred = [];
  const workspace = workspaceFixture(normalResponse).workspace;
  const authClient = { authDeadline: { run: (fn) => fn() }, auth: {
    getUser: async () => ({ data: { user: invalid ? null : { id: identity.userId, email: identity.email } }, error: serviceError ? { name: "AuthRetryableFetchError", status: 0 } : null }),
    signOut: async () => { signOuts++; },
  } };
  const pendingWrite = { update() { return this; }, insert() { return this; }, eq() { return this; }, abortSignal() { return this; }, then() { writes++; return new Promise(() => {}); } };
  const loaded = load("src/app/api/auth/finalize/route.ts", {
    "next/server": { NextResponse, after: (fn) => deferred.push(fn) },
    "@/lib/supabase/authServer": { createSupabaseServerAuthClient: async () => authClient },
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({ from: () => pendingWrite }) },
    "@/lib/supabase/authConfig": authConfig,
    "@/lib/security/workspaceAuth": { getWorkspaceMemberAccess: async () => { if (memberError) throw new workspace.WorkspaceAccessUnavailableError(); return missingMember ? null : { memberId: member.id, email: identity.email, workspaceRole: "marketer" }; } },
    "@/lib/security/platformAccess": { getPlatformOperatorAccess: async () => null },
    "@/lib/supabase/requestDeadline": deadline,
  });
  return { run: () => loaded.POST(new Request("https://synthetic.invalid/api/auth/finalize", { method: "POST", body: JSON.stringify({ next: "/dashboard?brandId=permitted-brand" }) })), get signOuts() { return signOuts; }, get writes() { return writes; }, deferred };
}

test("finalize distinguishes service503 from invalid401 and genuine denied403 without signing out on service failures", async () => {
  for (const flags of [{ serviceError: true }, { memberError: true }]) {
    const fixture = finalizeFixture(flags);
    const response = await fixture.run();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "auth_unavailable");
    assert.equal(fixture.signOuts, 0);
  }
  assert.equal((await finalizeFixture({ invalid: true }).run()).status, 401);
  const denied = finalizeFixture({ missingMember: true });
  assert.equal((await denied.run()).status, 403);
  assert.equal(denied.signOuts, 1);
});

test("successful finalize does not wait for sign-in telemetry and retains scoped next URL", async () => {
  const fixture = finalizeFixture();
  const response = await fixture.run();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).redirectTo, "/dashboard?brandId=permitted-brand");
  assert.equal(fixture.deferred.length, 1);
  assert.equal(fixture.writes, 0);
});

test("confirmation service failure is transient; unmount suppresses late navigation without OTP replay", async () => {
  for (const unmount of [false, true]) {
    const previousWindow = globalThis.window;
    const previousFetch = globalThis.fetch;
    const states = [];
    const navigations = [];
    let otpCalls = 0;
    let cleanup;
    let finishFetch;
    globalThis.window = { location: { hash: "", pathname: "/auth/confirm", search: "", replace: (url) => navigations.push(url) } };
    globalThis.fetch = () => new Promise((resolve) => { finishFetch = resolve; });
    try {
      const confirm = load("src/components/auth/AuthConfirmClient.tsx", {
        react: { useEffect: (effect) => { cleanup = effect(); }, useState: (initial) => [initial, (value) => states.push(value)] },
        "@/lib/supabase/authBrowser": { createSupabaseBrowserAuthClient: () => ({ auth: { verifyOtp: async () => { otpCalls++; return { error: null }; } } }) },
        "@/lib/supabase/authConfig": authConfig,
        "@/lib/supabase/requestDeadline": deadline,
      });
      confirm.AuthConfirmClient({ code: "", next: "/dashboard", tokenHash: "synthetic", type: "invite" });
      await new Promise((resolve) => setImmediate(resolve));
      if (unmount) cleanup();
      finishFetch(unmount ? json({ ok: true, redirectTo: "/dashboard" }) : new Response("<html>Unavailable</html>", { status: 503 }));
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(navigations, []);
      assert.equal(otpCalls, 1);
      if (unmount) assert.deepEqual(states, []);
      else {
        assert.equal(states[0], true);
        assert.match(states[1], /暫時/);
        assert.doesNotMatch(states[1], /過期/);
      }
    } finally {
      cleanup?.();
      globalThis.window = previousWindow;
      globalThis.fetch = previousFetch;
    }
  }
});
