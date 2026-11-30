import "server-only";
import { cache } from "react";
import type { InternalAccessContext } from "@/lib/security/internalAccess";
import { hasWorkspaceModulePermission, normalizeWorkspaceRole } from "@/lib/security/workspacePermissions";
import { createSupabaseAdminClient, hasSupabaseAdminEnv } from "@/lib/supabase/admin";

/** Call only with server-verified internal access, never client-supplied identity.
 * Keep the existing signed legacy customer Master login fully functional.
 * Ordinary shared passwords, anonymous development sessions and platform roles
 * do not acquire any Affiliate authority. Email members retain brand scoping.
 */
export const getGosAffiliateBrandId = cache(async (access: InternalAccessContext): Promise<string | null> => {
  if (access.accountScope !== "customer") return null;
  const isMaster = access.accessLevel === "master";
  const legacyMaster = access.source === "shared_password" && isMaster &&
    access.workspaceSlug === "alyssa";
  const emailMember = access.source === "supabase_auth" &&
    Boolean(access.workspaceId && access.memberId);
  if (!legacyMaster && !emailMember) return null;
  if (!hasWorkspaceModulePermission({
    isMaster, workspaceRole: normalizeWorkspaceRole(access.workspaceRole),
    modulePermissions: access.modulePermissions ?? {},
  }, "launchhub")) return null;
  if (!isMaster && !access.brandIds?.length) return null;
  try {
    if (!hasSupabaseAdminEnv()) return null;
    const client = createSupabaseAdminClient();
    let workspaceId = access.workspaceId;
    if (legacyMaster) {
      // internalAccessServer binds a verified signed Master password to this
      // original customer workspace. Resolve its real ID, never a client brand.
      const { data, error } = await client.from("marketing_workspaces")
        .select("id,slug,status,is_legacy_customer")
        .eq("slug", "alyssa").eq("status", "active").eq("is_legacy_customer", true)
        .abortSignal(AbortSignal.timeout(2500)).retry(false).maybeSingle();
      if (error || !data || data.slug !== "alyssa" || data.status !== "active" ||
          data.is_legacy_customer !== true || typeof data.id !== "string" || !data.id ||
          (workspaceId && workspaceId !== data.id)) return null;
      workspaceId = data.id;
    }
    if (!workspaceId) return null;
    const { data, error } = await client.from("brands").select("id,slug,workspace_id")
      .eq("workspace_id", workspaceId).eq("slug", "gos-beauty")
      .abortSignal(AbortSignal.timeout(2500)).retry(false).maybeSingle();
    if (error || !data || data.workspace_id !== workspaceId ||
        data.slug !== "gos-beauty" || typeof data.id !== "string" || !data.id) return null;
    return isMaster || access.brandIds?.includes(data.id) ? data.id : null;
  } catch { return null; }
});
