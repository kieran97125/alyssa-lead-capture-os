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

type PublicFormConfigSnapshot = {
  form: PublicRecord | null;
  brand: PublicRecord | null;
  treatments: PublicRecord[];
  packages: PublicRecord[];
  branches: BranchRow[];
  form_packages: PublicRecord[];
  form_branches: PublicRecord[];
};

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
async function readPublicFormQuery<T extends { error: { code?: string; message?: string } | null; status?: number }>(
  read: (signal: AbortSignal) => PromiseLike<T>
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
  if (result.error) {
    const errorCode = result.error.code ?? "";
    const errorMessage = result.error.message ?? "";
    console.warn("public_form_config_read_failed", {
      stage: "snapshot",
      status: result.status ?? null,
      code: /^[A-Z0-9_]{1,32}$/.test(errorCode) ? errorCode : "unknown",
      transport: result.status === 0
        ? /timeout|deadline/i.test(errorMessage) ? "timeout" : "network"
        : undefined,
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
  const { data, error } = await readPublicFormQuery(signal => supabase
    .rpc("read_public_form_config_snapshot", { p_token: token }, { get: true })
    .abortSignal(signal)
    .overrideTypes<PublicFormConfigSnapshot, { merge: false }>());
  if (error || !data || !("form" in data)) return unavailableConfig();

  const {
    form,
    brand,
    treatments,
    packages: packageRows,
    branches,
    form_packages: formPackages,
    form_branches: formBranches,
  } = data;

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

  if (!brand) return unavailableConfig();

  const selectedPackageIds =
    form.package_selection_mode === "customer_choice" && formPackages.length > 0
      ? formPackages.map((item) => item.package_id)
      : form.default_package_id
        ? [form.default_package_id]
        : [];
  const packageOrder = new Map(
    selectedPackageIds.map((packageId, index) => [packageId, index])
  );
  const packages = [...packageRows].sort(
    (a, b) =>
      (packageOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (packageOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER)
  );
  const allowedTreatmentIds = new Set(
    packages.map((item) => item.treatment_id)
  );
  const publicTreatments =
    allowedTreatmentIds.size > 0
      ? treatments.filter((item) => allowedTreatmentIds.has(item.id))
      : [];
  const selectedBranchRows =
    formBranches.length > 0
      ? formBranches
          .map((item) => {
            const branch = branches.find(
              (branchItem) => branchItem.id === item.branch_id
            );
            return branch
              ? withDefaultBranchFlag(branch, Boolean(item.is_default))
              : null;
          })
          .filter((item): item is BranchRow => Boolean(item))
      : form.default_branch_id
        ? branches
            .filter((branch) => branch.id === form.default_branch_id)
            .map((branch) => withDefaultBranchFlag(branch, true))
        : branches.map((branch, index) =>
            withDefaultBranchFlag(branch, index === 0)
          );

  // An empty or partial offer must not look like a usable seeded form. Empty
  // membership still deliberately retains the historic valid-default fallback.
  if (publicTreatments.length === 0 || packages.length === 0 || selectedBranchRows.length === 0) return unavailableConfig();

  return {
    body: {
      ok: true,
      form: publicFormRecord(form),
      brand,
      treatments: publicTreatments,
      packages,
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
  ["public-form-config-v5"],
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
