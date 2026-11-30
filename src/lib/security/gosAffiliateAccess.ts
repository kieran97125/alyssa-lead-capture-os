import "server-only";
import { cache } from "react";
import type { InternalAccessContext } from "@/lib/security/internalAccess";
import { hasWorkspaceModulePermission, normalizeWorkspaceRole } from "@/lib/security/workspacePermissions";
import { createSupabaseAdminClient, hasSupabaseAdminEnv } from "@/lib/supabase/admin";

/** Shared server-side authorization for Affiliate navigation, reads and mutations.
 * A workspace owner retains existing master access, but only within their own
 * workspace. Never infer GOS access from a role name, client filter or URL.
 */
export const getGosAffiliateBrandId = cache(async (access: InternalAccessContext): Promise<string | null> => {
  if (access.source !== "supabase_auth" || access.accountScope !== "customer" ||
      !access.workspaceId || !access.memberId) return null;
  const isMaster = access.accessLevel === "master";
  if (!hasWorkspaceModulePermission({
    isMaster, workspaceRole: normalizeWorkspaceRole(access.workspaceRole),
    modulePermissions: access.modulePermissions ?? {},
  }, "launchhub")) return null;
  if (!isMaster && !access.brandIds?.length) return null;
  try {
    if (!hasSupabaseAdminEnv()) return null;
    const { data, error } = await createSupabaseAdminClient()
      .from("brands").select("id,slug,workspace_id")
      .eq("workspace_id", access.workspaceId).eq("slug", "gos-beauty")
      .abortSignal(AbortSignal.timeout(2500)).retry(false).maybeSingle();
    if (error || !data || data.workspace_id !== access.workspaceId ||
        data.slug !== "gos-beauty" || typeof data.id !== "string" || !data.id) return null;
    return isMaster || access.brandIds?.includes(data.id) ? data.id : null;
  } catch { return null; }
});
