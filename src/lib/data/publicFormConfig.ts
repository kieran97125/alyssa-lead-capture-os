import "server-only";

import { getGosPartnerOrigin } from "@/lib/acquisition/gosPartnerBrand";
import { isPartnerToken } from "@/lib/acquisition/partnerPromotion";
import { unstable_cache } from "next/cache";
import {
  alyssaBranches,
  alyssaBrand,
  alyssaDefaultForm,
  alyssaPackages,
  alyssaTreatments,
} from "@/lib/data/alyssaConfig";
import {
  createSupabaseAdminClient,
  hasSupabaseAdminEnv,
} from "@/lib/supabase/admin";

type PublicRecord = Record<string, unknown>;
type BranchRow = PublicRecord;

export const PUBLIC_FORM_CONFIG_CACHE_TAG = "public-form-config";

export type PublicFormConfigSuccess = {
  ok: true;
  form: PublicRecord;
  brand: PublicRecord | null;
  treatments: PublicRecord[];
  packages: PublicRecord[];
  branches: PublicRecord[];
  mode?: "local_seed";
};

export type PublicFormConfigFailure = {
  ok: false;
  error: "invalid_form" | "form_unavailable" | "configuration_unavailable";
  message?: string;
};

export type PublicFormConfigResult = {
  body: PublicFormConfigSuccess | PublicFormConfigFailure;
  status: number;
};

function unavailableConfig(): PublicFormConfigResult {
  return {
    body: {
      ok: false,
      error: "configuration_unavailable",
      message: "表格暫時未能載入，請稍後再試。",
    },
    status: 503,
  };
}

function withDefaultBranchFlag(
  branch: BranchRow,
  isDefault: boolean
): BranchRow {
  return {
    ...branch,
    is_default: isDefault,
  };
}

function publicFormRecord(form: PublicRecord): PublicRecord {
  return {
    id: form.id,
    public_form_token: form.public_form_token,
    allowed_domains: isPartnerToken(form.public_form_token) ? [getGosPartnerOrigin()].filter(Boolean) : form.allowed_domains,
    default_treatment_id: form.default_treatment_id,
    default_package_id: form.default_package_id,
    package_selection_mode: form.package_selection_mode,
    default_branch_id: form.default_branch_id,
    conversion_mode: form.conversion_mode,
    success_redirect_url: form.success_redirect_url,
  };
}

// Retry only transient read errors. Never serve an unverified offer as a
// successful configuration; the existing cache and terminal results stay intact.
async function readPublicFormQuery<T extends { error: { code?: string } | null; status?: number }>(
  stage: string, read: (signal: AbortSignal) => PromiseLike<T>
): Promise<T> {
  let result = await read(AbortSignal.timeout(6_000));
  const status = result.status;
  const code = result.error?.code;
  const transient = result.error && (
    status === 0 || status === 408 || status === 429 ||
    (typeof status === "number" && status >= 500 && status <= 599) ||
    /^(?:PGRST00[0-3]|57014|53300|57P0[123]|08[0-9A-Z]{3})$/.test(code ?? "")
  );
  if (transient) {
    await new Promise(resolve => setTimeout(resolve, 150 + Math.floor(Math.random() * 150)));
    result = await read(AbortSignal.timeout(6_000));
  }
  if (result.error && !(stage === "forms" && result.error.code === "PGRST116")) {
    const errorCode = result.error.code ?? "";
    console.warn("public_form_config_read_failed", {
      stage, status: result.status ?? null,
      code: /^[A-Z0-9_]{1,32}$/.test(errorCode) ? errorCode : "unknown",
      attempts: transient ? 2 : 1,
    });
  }
  return result;
}

async function loadPublicFormConfig(
  token: string
): Promise<PublicFormConfigResult> {
  if (!hasSupabaseAdminEnv() && process.env.NODE_ENV === "production" && process.env.ALYSSA_E2E_FIXTURES !== "1") {
    return unavailableConfig();
  }
  if (
    process.env.ALYSSA_E2E_FIXTURES === "1" ||
    !hasSupabaseAdminEnv()
  ) {
    if (token !== alyssaDefaultForm.publicFormToken) {
      return {
        body: { ok: false, error: "invalid_form" },
        status: 404,
      };
    }

    return {
      body: {
        ok: true,
        form: alyssaDefaultForm as unknown as PublicRecord,
        brand: alyssaBrand as unknown as PublicRecord,
        treatments: alyssaTreatments as unknown as PublicRecord[],
        packages: alyssaPackages as unknown as PublicRecord[],
        branches: alyssaBranches.map((branch) =>
          withDefaultBranchFlag(
            branch as unknown as BranchRow,
            branch.id === alyssaDefaultForm.defaultBranchId
          )
        ),
        mode: "local_seed",
      },
      status: 200,
    };
  }

  const supabase = createSupabaseAdminClient();
  const { data: form, error: formError } = await readPublicFormQuery("forms", signal => supabase
    .from("forms")
    .select(
      "id,public_form_token,brand_id,status,allowed_domains,default_treatment_id,default_package_id,package_selection_mode,default_branch_id,conversion_mode,success_redirect_url"
    )
    .eq("public_form_token", token)
    .abortSignal(signal).single());

  if (formError && formError.code !== "PGRST116") return unavailableConfig();
  if (!form) {
    return {
      body: { ok: false, error: "invalid_form" },
      status: 404,
    };
  }

  if (String(form.status ?? "").toLowerCase() !== "active") {
    return {
      body: {
        ok: false,
        error: "form_unavailable",
        message: "Form is unavailable.",
      },
      status: 410,
    };
  }

  const [brandResult, treatmentsResult, branchesResult] =
    await Promise.all([
      readPublicFormQuery("brands", signal => supabase
        .from("brands")
        .select(
          "id,name,slug,legal_page_url,legal_link_label,privacy_url,disclaimer_url,operator_name,meta_pixel_id,meta_pixel_pageview_on_embed"
        )
        .eq("id", form.brand_id)
        .abortSignal(signal).single()),
      readPublicFormQuery("treatments", signal => supabase
        .from("treatments")
        .select("id,name,slug,description")
        .eq("brand_id", form.brand_id)
        .eq("status", "active")
        .order("created_at", { ascending: true }).abortSignal(signal)),
      readPublicFormQuery("branches", signal => supabase
        .from("branches")
        .select("id,name,opening_hours")
        .eq("brand_id", form.brand_id)
        .eq("status", "active")
        .order("created_at", { ascending: true }).abortSignal(signal)),
    ]);

  if (brandResult.error || treatmentsResult.error || branchesResult.error || !brandResult.data) {
    return unavailableConfig();
  }
  const brand = brandResult.data;
  const treatments = treatmentsResult.data;
  const branches = branchesResult.data;

  const treatmentIds = (treatments ?? []).map((item) => item.id);
  const [{ data: formPackages, error: formPackagesError }, formBranchesResult] =
    await Promise.all([
      readPublicFormQuery("form_packages", signal => supabase
        .from("form_packages")
        .select("package_id,is_default,is_active,display_order")
        .eq("form_id", form.id)
        .eq("is_active", true)
        .order("display_order", { ascending: true }).abortSignal(signal)),
      readPublicFormQuery("form_branches", signal => supabase
        .from("form_branches")
        .select("branch_id,is_default,is_active,display_order")
        .eq("form_id", form.id)
        .eq("is_active", true)
        .order("display_order", { ascending: true }).abortSignal(signal)),
    ]);
  if (formPackagesError || formBranchesResult.error) return unavailableConfig();
  const selectedPackageIds =
    form.package_selection_mode === "customer_choice" &&
    !formPackagesError &&
    (formPackages ?? []).length > 0
      ? (formPackages ?? []).map((item) => item.package_id)
      : form.default_package_id
        ? [form.default_package_id]
        : [];
  const { data: packageRows, error: packagesError } =
    treatmentIds.length > 0
      ? await readPublicFormQuery("packages", signal => supabase
          .from("packages")
          .select(
            "id,treatment_id,name,group_name,original_price,promo_price,currency,payment_required,display_order"
          )
          .in("treatment_id", treatmentIds)
          .in(
            "id",
            selectedPackageIds.length > 0 ? selectedPackageIds : ["__none__"]
          )
          .eq("status", "active")
          .order("created_at", { ascending: true }).abortSignal(signal))
      : { data: [], error: null };
  if (packagesError) return unavailableConfig();
  const packageOrder = new Map(
    selectedPackageIds.map((packageId, index) => [packageId, index])
  );
  const packages = [...(packageRows ?? [])].sort(
    (a, b) =>
      (packageOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (packageOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER)
  );
  const allowedTreatmentIds = new Set(
    packages.map((item) => item.treatment_id)
  );
  const publicTreatments =
    allowedTreatmentIds.size > 0
      ? (treatments ?? []).filter((item) => allowedTreatmentIds.has(item.id))
      : [];
  const { data: formBranches, error: formBranchesError } = formBranchesResult;
  const branchRows = (branches ?? []) as BranchRow[];
  const selectedBranchRows =
    !formBranchesError && (formBranches ?? []).length > 0
      ? (formBranches ?? [])
          .map((item) => {
            const row = item as PublicRecord;
            const branch = branchRows.find(
              (branchItem) => branchItem.id === row.branch_id
            );
            return branch
              ? withDefaultBranchFlag(branch, Boolean(row.is_default))
              : null;
          })
          .filter((item): item is BranchRow => Boolean(item))
      : form.default_branch_id
        ? branchRows
            .filter((branch) => branch.id === form.default_branch_id)
            .map((branch) => withDefaultBranchFlag(branch, true))
        : branchRows.map((branch, index) =>
            withDefaultBranchFlag(branch, index === 0)
          );

  // An empty or partial offer must not look like a usable seeded form. Empty
  // membership still deliberately retains the historic valid-default fallback.
  if (publicTreatments.length === 0 || packages.length === 0 || selectedBranchRows.length === 0) return unavailableConfig();

  return {
    body: {
      ok: true,
      form: publicFormRecord(form as PublicRecord),
      brand: (brand ?? null) as PublicRecord | null,
      treatments: publicTreatments as PublicRecord[],
      packages: packages as PublicRecord[],
      branches: selectedBranchRows,
    },
    status: 200,
  };
}

const getCachedPublicFormConfig = unstable_cache(
  async (token: string) => {
    const result = await loadPublicFormConfig(token);
    // Cache usable/terminal results, never a temporary provider outage. A retry
    // can recover immediately after configuration storage becomes available.
    if (result.status >= 500) throw new Error("public_form_configuration_unavailable");
    return result;
  },
  ["public-form-config-v4"],
  {
    revalidate: 60,
    tags: [PUBLIC_FORM_CONFIG_CACHE_TAG],
  }
);

export async function getPublicFormConfig(token: string) {
  try {
    return await getCachedPublicFormConfig(token);
  } catch {
    return unavailableConfig();
  }
}
