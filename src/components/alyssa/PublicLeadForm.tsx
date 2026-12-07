"use client";

import { clearSubmissionIdentity, getSubmissionIdentity, type SubmissionIdentity } from "@/lib/capture/submissionIdentity";
import { INVALID_EMAIL_MESSAGE, isValidRegistrationEmail, REGISTRATION_EMAIL_MAX_LENGTH, REQUIRED_EMAIL_MESSAGE, requiresRegistrationEmail } from "@/lib/capture/registrationEmail";
import dynamic from "next/dynamic";
import {
  FormEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  publicThemeStyle,
  resolvePublicBrandTheme,
} from "@/lib/brandThemes";
import {
  LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY,
  PUBLIC_ATTRIBUTION_COOKIE_NAME,
  chooseBestPublicAttribution,
  decodePublicAttributionCookie,
  hasPublicAttributionTracking,
  normalizePublicAttributionFields,
  publicAttributionParamKeys,
} from "@/lib/attribution/publicAttributionCookie";
import {
  ATTRIBUTION_BRIDGE_SCHEMA_VERSION,
  ATTRIBUTION_PAYLOAD_MESSAGE_TYPES,
  ATTRIBUTION_READY_MESSAGE_TYPES,
  attributionMessageHasSupportedSchema,
  hasAttributionEnvelopeTracking,
  mergeAttributionEnvelopes,
  normalizeAttributionEnvelope,
  persistAttributionEnvelope,
} from "@/lib/attribution/bridge";
import {
  alyssaBranches,
  alyssaDefaultForm,
  alyssaPackages,
  alyssaTreatments,
} from "@/lib/data/alyssaConfig";
import type { PublicFormConfigSuccess } from "@/lib/data/publicFormConfig";
import {
  getPublicBookingHoursNotice,
  getPublicBookingTimeOptions,
  type PublicBranchOpeningHours,
} from "@/lib/booking/publicBookingTimes";
import {
  IMAGE_REFERENCE_FOOTER_NOTE,
  getBrandLegalProfile,
  getLegalFooterLinks,
  getLegalFooterText,
  LEGAL_CONSENT_HELPER_TEXT,
  LEGAL_CONSENT_REQUIRED_MESSAGE,
  LEGAL_CONSENT_TEXT,
} from "@/lib/legal/consent";
import {
  getConfiguredMetaPixelIdForBrand,
  isMetaPixelDebugEnabled,
  sendMetaPixelBeacon,
} from "@/lib/metaPixel/client";

type AttributionEnvelope = {
  first_touch_json?: Record<string, unknown>;
  latest_touch_json?: Record<string, unknown>;
  submitted_touch_json?: Record<string, unknown>;
  server_touch_json?: Record<string, unknown>;
  locked_touch_json?: Record<string, unknown>;
  locked_session_touch_json?: Record<string, unknown>;
  locked_local_touch_json?: Record<string, unknown>;
};

type SubmitState = "idle" | "loading" | "success" | "error";
type ConfigStatus = "loading" | "ready" | "error";
type ConversionMode = "form_submit_pixel" | "thank_you_redirect";

const GosBookingCalendar = dynamic(
  () =>
    import("@/components/alyssa/GosBookingCalendar").then(
      (module) => module.GosBookingCalendar
    ),
  {
    ssr: false,
    loading: () => (
      <div className="grid min-h-64 place-items-center text-sm font-semibold text-[var(--public-muted)]">
        正在開啟日曆...
      </div>
    ),
  }
);

type AttributionDebugResponse = {
  attribution_debug: true;
  inline_bootstrap_present: boolean;
  inline_bootstrap_has_tracking: boolean;
  locked_session_present: boolean;
  locked_session_has_tracking: boolean;
  locked_local_present: boolean;
  locked_local_has_tracking: boolean;
  server_body_present: boolean;
  server_body_has_tracking: boolean;
  locked_body_present: boolean;
  locked_body_has_tracking: boolean;
  proxy_cookie_present: boolean;
  proxy_cookie_parse_ok: boolean;
  body_has_tracking: boolean;
  preserved_body_has_tracking: boolean;
  proxy_cookie_has_tracking: boolean;
  downgrade_blocked: boolean;
  final_attribution_source_used:
    | "body"
    | "inline_bootstrap"
    | "locked_attribution"
    | "preserved_body"
    | "server_initial"
    | "proxy_cookie"
    | "direct";
  final_utm_source: string;
  final_utm_medium: string;
  final_utm_campaign: string;
  final_utm_content: string;
  final_campaign_id: string;
  final_adset_id: string;
  final_ad_id: string;
  final_placement: string;
  final_meta_campaign_id: string;
  final_meta_adset_id: string;
  final_meta_ad_id: string;
  final_fbclid: string;
  final_current_page_url: string;
  final_landing_page_url: string;
  final_tracking_status: string;
  final_audit_reason: string;
};

type FormOption = {
  id: string;
  name: string;
};

type TreatmentOption = FormOption & {
  slug?: string;
  description: string;
};

type PackageOption = FormOption & {
  treatmentId: string;
  groupName: string;
  originalPrice: number;
  promoPrice: number | null;
  currency: string;
  paymentRequired: boolean;
  displayOrder: number;
};

type BranchOption = FormOption & {
  isDefault: boolean;
  openingHours?: PublicBranchOpeningHours;
};

type BrandOption = FormOption & {
  slug: string;
  legalPageUrl?: string | null;
  legalLinkLabel?: string | null;
  privacyUrl?: string | null;
  disclaimerUrl?: string | null;
  operatorName?: string | null;
  metaPixelId?: string | null;
  metaPixelPageViewOnEmbed?: boolean;
};

type PublicFormConfig = {
  id: string;
  publicFormToken: string;
  defaultTreatmentId: string;
  defaultPackageId: string;
  defaultBranchId: string;
  packageSelectionMode: "fixed" | "customer_choice";
  allowedDomains: string[];
  successRedirectUrl?: string | null;
  conversionMode?: ConversionMode | null;
};

type PublicLeadFormProps = {
  formToken: string;
  formId?: string;
  brandSlug?: string;
  initialConfig?: PublicFormConfigSuccess;
  initialQueryString?: string;
  serverInitialAttribution?: Record<string, unknown> | null;
  expectedParentOrigin?: string;
  mode?: "inline" | "embed";
  conversionMode?: ConversionMode;
  successRedirectUrl?: string;
  className?: string;
  previewMode?: boolean;
};

const ATTRIBUTION_KEYS = [...publicAttributionParamKeys, "utm_id"] as const;
const THANK_YOU_REDIRECT_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "fbclid",
  "campaign_id",
  "adset_id",
  "ad_id",
  "placement",
  "lh_source",
  "lh_medium",
  "lh_campaign",
  "lh_content",
  "lh_term",
  "lh_campaign_id",
  "lh_adset_id",
  "lh_ad_id",
  "lh_placement",
] as const;

function getString(value: unknown) {
  return typeof value === "string" ? value : "";
}

function normalizeConversionMode(value: unknown): ConversionMode {
  return value === "thank_you_redirect"
    ? "thank_you_redirect"
    : "form_submit_pixel";
}

function getNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function nonnegativeValue(value: unknown) {
  return Math.max(0, getNumber(value));
}

function conversionCurrency(value: unknown) {
  const currency = getString(value).trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : "HKD";
}

function packageValue(item: PackageOption | undefined) {
  return nonnegativeValue(item?.promoPrice ?? item?.originalPrice);
}

function getAttributionDebugResponse(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<AttributionDebugResponse>;
  return item.attribution_debug === true
    ? (item as AttributionDebugResponse)
    : null;
}

function normalizeOrigin(value: string | null | undefined) {
  if (!value) return null;
  const cleaned = value.trim();

  if (!cleaned) return null;

  try {
    const url = new URL(cleaned);
    return ["https:", "http:"].includes(url.protocol) ? url.origin.toLowerCase() : null;
  } catch {
    try {
      return new URL(`https://${cleaned}`).origin.toLowerCase();
    } catch {
      return null;
    }
  }
}

function getAllowedRedirectOrigins(brandSlug: string | null | undefined) {
  const slug = (brandSlug || "").trim().toLowerCase();
  const origins = new Set<string>();

  if (slug === "alyssa" || slug.startsWith("alyssa-")) {
    origins.add("https://www.alyssa.hk");
    origins.add("https://alyssa.hk");
  }

  if (slug === "ineffable" || slug === "ineffable-beauty") {
    origins.add("https://www.ineffablebeautyhk.com");
    origins.add("https://ineffablebeautyhk.com");
  }

  if (slug === "gos" || slug === "gos-beauty" || slug === "gosbeauty") {
    origins.add("https://www.gosbeauty.com");
    origins.add("https://gosbeauty.com");
  }

  return origins;
}

function sanitizeSuccessRedirectUrl(
  value: string | null | undefined,
  brandSlug: string | null | undefined
) {
  const cleaned = (value || "").trim();
  if (!cleaned) return null;

  try {
    const url = new URL(cleaned);
    if (url.protocol !== "https:") return null;
    if (!getAllowedRedirectOrigins(brandSlug).has(url.origin)) return null;
    const slug = (brandSlug || "").trim().toLowerCase();
    const path = url.pathname.replace(/\/+$/, "");
    const allowedPath =
      slug === "alyssa" || slug.startsWith("alyssa-")
        ? path === "/thankyou"
        : path === "/thank-you";
    if (!allowedPath) return null;
    return url;
  } catch {
    return null;
  }
}

function isAllowedParentOrigin(
  candidateOrigin: string | null | undefined,
  allowedDomains: string[]
) {
  const candidate = normalizeOrigin(candidateOrigin);
  if (!candidate) return false;

  const allowedOrigins = allowedDomains
    .map(normalizeOrigin)
    .filter((item): item is string => Boolean(item));

  if (allowedOrigins.includes(candidate)) return true;

  try {
    const candidateUrl = new URL(candidate);
    return allowedDomains.some((domain) => {
      const cleaned = domain.trim().toLowerCase();
      return (
        (cleaned === "localhost" || cleaned === "127.0.0.1") &&
        candidateUrl.hostname === cleaned
      );
    });
  } catch {
    return false;
  }
}

function safeJsonParse(value: string | null) {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function createId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2)}`;
}

function readStorage(key: string, storage: Storage) {
  try {
    return safeJsonParse(storage.getItem(key));
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: unknown, storage: Storage) {
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function pickParams(searchParams: URLSearchParams) {
  const output: Record<string, string> = {};
  ATTRIBUTION_KEYS.forEach((key) => {
    const value = searchParams.get(key);
    if (value) output[key] = value;
  });
  return normalizePublicAttributionFields(output);
}

function normalizeQueryString(value: string) {
  const cleaned = value.trim();
  if (!cleaned) return "";
  return cleaned.startsWith("?") ? cleaned : `?${cleaned}`;
}

function createUrlFromSearch(search: string) {
  return `${window.location.origin}${window.location.pathname}${search}${window.location.hash}`;
}

function getLandingPageSlugFromUrl(value: string) {
  try {
    const pathParts = new URL(value).pathname.split("/").filter(Boolean);
    return pathParts[0] === "lp" && pathParts[1] ? pathParts[1] : "";
  } catch {
    return "";
  }
}

function readCookie(name: string) {
  const prefix = `${name}=`;
  return (
    document.cookie
      .split(";")
      .map((item) => item.trim())
      .find((item) => item.startsWith(prefix))
      ?.slice(prefix.length) ?? null
  );
}

function readMetaBrowserCookie(name: "_fbp" | "_fbc") {
  const value = readCookie(name);
  try {
    return value ? decodeURIComponent(value) : "";
  } catch {
    return value || "";
  }
}

function readProxyAttributionCookie() {
  return decodePublicAttributionCookie(
    readCookie(PUBLIC_ATTRIBUTION_COOKIE_NAME)
  );
}

function getServerInitialAttribution(
  value: Record<string, unknown> | null | undefined
) {
  const normalized = normalizePublicAttributionFields(value);
  return normalized && hasPublicAttributionTracking(normalized)
    ? normalized
    : null;
}

function getTrackingTouch(value: unknown) {
  const normalized =
    value && typeof value === "object"
      ? normalizePublicAttributionFields(value as Record<string, unknown>)
      : null;
  return normalized && hasPublicAttributionTracking(normalized)
    ? normalized
    : null;
}

function readLockedAttribution() {
  if (typeof window === "undefined") return null;

  return chooseBestPublicAttribution([
    getTrackingTouch(
      readStorage(LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY, window.sessionStorage)
    ),
    getTrackingTouch(
      readStorage(LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY, window.localStorage)
    ),
  ]);
}

function readLockedAttributionDetails() {
  if (typeof window === "undefined") {
    return {
      session: null,
      local: null,
      selected: null,
    };
  }

  const session = getTrackingTouch(
    readStorage(LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY, window.sessionStorage)
  );
  const local = getTrackingTouch(
    readStorage(LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY, window.localStorage)
  );

  return {
    session,
    local,
    selected: chooseBestPublicAttribution([session, local]),
  };
}

function pickTouchParams(value: Record<string, unknown>) {
  const output: Record<string, string> = {};
  ATTRIBUTION_KEYS.forEach((key) => {
    const item = value[key];
    if (typeof item === "string" && item.trim()) output[key] = item.trim();
  });
  return normalizePublicAttributionFields(output);
}

function getEffectiveAttributionUrl(
  initialQueryString = "",
  serverInitialAttribution?: Record<string, unknown> | null
) {
  const liveParams = new URLSearchParams(window.location.search);
  const livePayload = pickParams(liveParams);

  if (Object.keys(livePayload).length > 0) {
    return {
      href: window.location.href,
      search: window.location.search,
      sourceUsed: "live",
    };
  }

  const lockedAttribution = readLockedAttribution();

  if (lockedAttribution) {
    const lockedUrl =
      getString(lockedAttribution.current_page_url) ||
      getString(lockedAttribution.landing_page_url);

    try {
      const parsed = new URL(lockedUrl);

      return {
        href: lockedUrl,
        search: parsed.search,
        sourceUsed: "locked_attribution",
      };
    } catch {
      return {
        href: lockedUrl,
        search: "",
        sourceUsed: "locked_attribution",
      };
    }
  }

  const serverAttribution = getServerInitialAttribution(serverInitialAttribution);

  if (serverAttribution) {
    const serverUrl = getString(serverAttribution.current_page_url);

    try {
      const parsed = new URL(serverUrl);

      return {
        href: serverUrl,
        search: parsed.search,
        sourceUsed: "server_initial",
      };
    } catch {
      return {
        href: serverUrl,
        search: "",
        sourceUsed: "server_initial",
      };
    }
  }

  const initialSearch = normalizeQueryString(initialQueryString);
  const initialPayload = pickParams(new URLSearchParams(initialSearch));

  if (Object.keys(initialPayload).length > 0) {
    return {
      href: createUrlFromSearch(initialSearch),
      search: initialSearch,
      sourceUsed: "initialSearch",
    };
  }

  const proxyCookie = readProxyAttributionCookie();

  if (proxyCookie && hasPublicAttributionTracking(proxyCookie)) {
    try {
      const proxyUrl = new URL(proxyCookie.current_page_url);

      return {
        href: proxyCookie.current_page_url,
        search: proxyUrl.search,
        sourceUsed: "proxy_cookie",
      };
    } catch {
      return {
        href: proxyCookie.current_page_url,
        search: "",
        sourceUsed: "proxy_cookie",
      };
    }
  }

  return {
    href: window.location.href,
    search: window.location.search,
    sourceUsed: "storage",
  };
}

function classifyTracking(payload: Record<string, unknown>) {
  const utmCount = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_id",
    "utm_content",
    "utm_term",
  ].filter((key) => payload[key]).length;
  const hasClickId = Boolean(
    payload.fbclid ||
      payload.gclid ||
      payload.ttclid ||
      payload.msclkid ||
      payload.wbraid ||
      payload.gbraid
  );
  const normalizedPayload = normalizePublicAttributionFields(payload);
  const hasMetaIds = Boolean(
    normalizedPayload.meta_campaign_id ||
      normalizedPayload.meta_adset_id ||
      normalizedPayload.meta_ad_id
  );

  if (utmCount >= 3) {
    return {
      tracking_status: "complete_utm",
      audit_reason: "utm_found_on_parent_url",
    };
  }

  if (utmCount > 0) {
    return {
      tracking_status: "partial_utm",
      audit_reason: "iframe_received_parent_payload",
    };
  }

  if (hasClickId || hasMetaIds) {
    return {
      tracking_status: "click_id_only",
      audit_reason: "fbclid_found_without_utm",
    };
  }

  return {
    tracking_status: "organic_unknown",
    audit_reason: "no_url_params_no_storage",
  };
}

function captureCurrentPageAttribution({
  formToken,
  formId,
  brandSlug,
  initialQueryString = "",
  serverInitialAttribution,
}: {
  formToken: string;
  formId: string;
  brandSlug: string;
  initialQueryString?: string;
  serverInitialAttribution?: Record<string, unknown> | null;
}): AttributionEnvelope {
  const localKey = "alyssa_first_touch";
  const sessionKey = "alyssa_latest_touch";
  const serverTouch = getServerInitialAttribution(serverInitialAttribution);
  const lockedDetails = readLockedAttributionDetails();
  const lockedTouch = lockedDetails.selected;
  const effectiveUrl = getEffectiveAttributionUrl(
    initialQueryString,
    serverInitialAttribution
  );
  const searchParams = new URLSearchParams(effectiveUrl.search);
  const parentOriginParam = normalizeOrigin(searchParams.get("parent_origin"));
  const parentUrlParam = searchParams.get("parent_url") || "";
  let parentPath = window.location.pathname;

  if (parentUrlParam) {
    try {
      parentPath = new URL(parentUrlParam).pathname;
    } catch {
      parentPath = window.location.pathname;
    }
  }

  const visitorId =
    readStorage("alyssa_visitor_id", window.localStorage) || createId("vis");
  const sessionId =
    readStorage("alyssa_session_id", window.sessionStorage) || createId("ses");
  const paramPayload =
    effectiveUrl.sourceUsed === "locked_attribution" && lockedTouch
      ? pickTouchParams(lockedTouch)
      : effectiveUrl.sourceUsed === "server_initial" && serverTouch
      ? pickTouchParams(serverTouch)
      : pickParams(searchParams);
  const fbpCookie = readMetaBrowserCookie("_fbp");
  const fbcCookie = readMetaBrowserCookie("_fbc");
  if (!paramPayload.fbp && fbpCookie) paramPayload.fbp = fbpCookie;
  if (!paramPayload.fbc && fbcCookie) paramPayload.fbc = fbcCookie;
  const firstStored = readStorage(localKey, window.localStorage);
  const latestStored = readStorage(sessionKey, window.sessionStorage);
  const firstTrackingStored = getTrackingTouch(firstStored);
  const latestTrackingStored = getTrackingTouch(latestStored);
  const hasCurrentParams = Object.keys(paramPayload).length > 0;
  const selectedTrackingTouch = chooseBestPublicAttribution([
    effectiveUrl.sourceUsed === "live"
      ? {
          current_page_url: effectiveUrl.href,
          landing_page_url: effectiveUrl.href,
          ...paramPayload,
        }
      : null,
    lockedTouch,
    serverTouch,
    latestTrackingStored,
    firstTrackingStored,
  ]);
  const authoritativeTrackingTouch =
    getTrackingTouch(selectedTrackingTouch) || null;
  const sourceCaptureMethod =
    effectiveUrl.sourceUsed === "locked_attribution"
      ? "public_landing_page_locked_first_touch"
      : effectiveUrl.sourceUsed === "server_initial"
      ? "server_public_lp_initial_search"
      : hasCurrentParams
        ? "public_landing_page"
        : latestStored
          ? "public_landing_page_session_storage_recovered"
          : firstStored
            ? "public_landing_page_local_storage_recovered"
            : "public_landing_page_no_tracking_signal";
  const recoveredCurrentPageUrl =
    getString(authoritativeTrackingTouch?.current_page_url) ||
    getString(latestStored?.current_page_url) ||
    getString(firstStored?.current_page_url);
  const recoveredLandingPageUrl =
    getString(authoritativeTrackingTouch?.landing_page_url) ||
    getString(firstStored?.landing_page_url) ||
    getString(latestStored?.landing_page_url);
  const livePageUrl = parentUrlParam || effectiveUrl.href;
  const currentPageUrl = hasCurrentParams
    ? livePageUrl
    : recoveredCurrentPageUrl || livePageUrl;
  const landingPageUrl = hasCurrentParams
    ? livePageUrl
    : recoveredLandingPageUrl || livePageUrl;
  const basePayload = {
    source_capture_method: sourceCaptureMethod,
    visitor_id: visitorId,
    session_id: sessionId,
    brand: brandSlug,
    form_id: formId,
    form_token: formToken,
    parent_origin: parentOriginParam || window.location.origin,
    parent_url: parentUrlParam || "",
    referrer: document.referrer || "",
    landing_page_url: landingPageUrl,
    current_page_url: currentPageUrl,
    page_url: currentPageUrl,
    landing_page_slug: getLandingPageSlugFromUrl(currentPageUrl),
    page_path: parentPath,
    page_title: document.title || "",
    preserved_initial_full_url: effectiveUrl.href,
    preserved_initial_search: initialQueryString,
    attribution_source_used: effectiveUrl.sourceUsed,
    client_event_id: createId("lh_evt"),
    captured_at: new Date().toISOString(),
  };
  const latestTouch = {
    ...(latestStored || {}),
    ...basePayload,
    ...(authoritativeTrackingTouch || {}),
    ...paramPayload,
    source_capture_method: sourceCaptureMethod,
  };
  // LAUNCHHUB_FIRST_TOUCH_IMMUTABLE: a later or empty visit must never
  // replace the first valid acquisition touch.
  const currentTouch = { ...basePayload, ...paramPayload };
  const firstTouch =
    firstTrackingStored ||
    lockedTouch ||
    authoritativeTrackingTouch ||
    getTrackingTouch(currentTouch) ||
    firstStored ||
    currentTouch;
  if (!lockedTouch && hasPublicAttributionTracking(latestTouch)) {
    writeStorage(
      LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY,
      {
        ...latestTouch,
        attribution_source_used: "locked_attribution",
      },
      window.sessionStorage
    );
    writeStorage(
      LOCKED_PUBLIC_ATTRIBUTION_STORAGE_KEY,
      {
        ...latestTouch,
        attribution_source_used: "locked_attribution",
      },
      window.localStorage
    );
  }
  const localSaved = writeStorage(localKey, firstTouch, window.localStorage);
  const sessionSaved = writeStorage(sessionKey, latestTouch, window.sessionStorage);
  writeStorage("alyssa_visitor_id", visitorId, window.localStorage);
  writeStorage("alyssa_session_id", sessionId, window.sessionStorage);
  const tracking = classifyTracking(latestTouch);
  const submittedTouch = {
    ...latestTouch,
    storage_status:
      localSaved && sessionSaved
        ? "storage_available"
        : localSaved
          ? "session_storage_blocked"
          : sessionSaved
            ? "local_storage_blocked"
            : "storage_blocked",
    ...tracking,
  };

  return {
    first_touch_json: firstTouch,
    latest_touch_json: latestTouch,
    submitted_touch_json: submittedTouch,
    server_touch_json:
      authoritativeTrackingTouch || serverTouch || undefined,
    locked_touch_json: lockedTouch || undefined,
    locked_session_touch_json: lockedDetails.session || undefined,
    locked_local_touch_json: lockedDetails.local || undefined,
  };
}

function normalizeForm(raw: Record<string, unknown>): PublicFormConfig {
  const allowedDomains = raw.allowedDomains ?? raw.allowed_domains;

  return {
    id: getString(raw.id) || alyssaDefaultForm.id,
    publicFormToken:
      getString(raw.publicFormToken) || getString(raw.public_form_token),
    defaultTreatmentId:
      getString(raw.defaultTreatmentId) ||
      getString(raw.default_treatment_id) ||
      alyssaDefaultForm.defaultTreatmentId,
    defaultPackageId:
      getString(raw.defaultPackageId) ||
      getString(raw.default_package_id) ||
      alyssaDefaultForm.defaultPackageId,
    defaultBranchId:
      getString(raw.defaultBranchId) ||
      getString(raw.default_branch_id) ||
      alyssaDefaultForm.defaultBranchId,
    packageSelectionMode:
      raw.packageSelectionMode === "customer_choice" ||
      raw.package_selection_mode === "customer_choice"
        ? "customer_choice"
        : "fixed",
    successRedirectUrl:
      getString(raw.successRedirectUrl) ||
      getString(raw.success_redirect_url) ||
      null,
    conversionMode: normalizeConversionMode(
      raw.conversionMode ?? raw.conversion_mode
    ),
    allowedDomains: Array.isArray(allowedDomains)
      ? allowedDomains.filter((item): item is string => typeof item === "string")
      : [],
  };
}

function normalizeTreatment(raw: Record<string, unknown>): TreatmentOption {
  return {
    id: getString(raw.id),
    name: getString(raw.name),
    slug: getString(raw.slug),
    description: getString(raw.description),
  };
}

function normalizePackage(raw: Record<string, unknown>): PackageOption {
  const promoPrice = raw.promoPrice !== undefined ? raw.promoPrice : raw.promo_price;
  return {
    id: getString(raw.id),
    name: getString(raw.name),
    treatmentId: getString(raw.treatmentId) || getString(raw.treatment_id),
    groupName: getString(raw.groupName) || getString(raw.group_name),
    originalPrice: getNumber(raw.originalPrice ?? raw.original_price),
    promoPrice: promoPrice === undefined || promoPrice === null || promoPrice === "" ? null : nonnegativeValue(promoPrice),
    currency: getString(raw.currency) || "HKD",
    paymentRequired: Boolean(raw.paymentRequired ?? raw.payment_required),
    displayOrder: getNumber(raw.displayOrder ?? raw.display_order),
  };
}

function normalizeBranch(raw: Record<string, unknown>): BranchOption {
  return {
    id: getString(raw.id),
    name: getString(raw.name),
    isDefault: Boolean(raw.isDefault ?? raw.is_default),
    openingHours: (raw.openingHours ?? raw.opening_hours) as PublicBranchOpeningHours,
  };
}

function resolveDefaultBranchId(
  form: PublicFormConfig,
  branchOptions: BranchOption[]
) {
  if (branchOptions.length === 1) return branchOptions[0].id;

  return (
    branchOptions.find((item) => item.isDefault)?.id ||
    (branchOptions.some((item) => item.id === form.defaultBranchId)
      ? form.defaultBranchId
      : "")
  );
}

function normalizeBrand(raw: Record<string, unknown>): BrandOption {
  return {
    id: getString(raw.id),
    name: getString(raw.name) || "Alyssa",
    slug: getString(raw.slug) || "alyssa",
    legalPageUrl: getString(raw.legalPageUrl) || getString(raw.legal_page_url) || null,
    legalLinkLabel:
      getString(raw.legalLinkLabel) || getString(raw.legal_link_label) || null,
    privacyUrl: getString(raw.privacyUrl) || getString(raw.privacy_url) || null,
    disclaimerUrl:
      getString(raw.disclaimerUrl) || getString(raw.disclaimer_url) || null,
    operatorName: getString(raw.operatorName) || getString(raw.operator_name) || null,
    metaPixelId:
      getString(raw.metaPixelId) || getString(raw.meta_pixel_id) || null,
    metaPixelPageViewOnEmbed:
      raw.metaPixelPageViewOnEmbed === true || raw.meta_pixel_pageview_on_embed === true,
  };
}

function getBrandDisplayOverride(brandSlug?: string | null): BrandOption | null {
  if (brandSlug === "gos-beauty") return { id: "gos-brand-display", name: "GOS Beauty", slug: brandSlug };
  if (brandSlug === "ineffable" || brandSlug === "ineffable-beauty") {
    return {
      id: "ineffable-brand-display",
      name: "Ineffable Beauty",
      slug: "ineffable",
    };
  }

  return null;
}

function isDisplayPackage(item: PackageOption) {
  return item.paymentRequired || packageValue(item) > 0;
}

function getPrimaryPackage(
  form: PublicFormConfig,
  packageOptions: PackageOption[]
) {
  const defaultPackage = packageOptions.find(
    (item) => item.id === form.defaultPackageId
  );

  if (defaultPackage) return defaultPackage;

  return packageOptions.find(isDisplayPackage) || packageOptions[0];
}

type NormalizedPublicFormConfig = {
  form: PublicFormConfig;
  brand: BrandOption;
  treatments: TreatmentOption[];
  packages: PackageOption[];
  branches: BranchOption[];
  isCompact: boolean;
};

function normalizePublicFormConfigPayload(
  result: PublicFormConfigSuccess,
  {
    formToken,
  }: {
    formToken: string;
  }
): NormalizedPublicFormConfig {
  const nextForm = normalizeForm(result.form ?? {});
  if (!getString(result.form?.id) || nextForm.publicFormToken !== formToken) {
    throw new Error("form_token_mismatch");
  }
  if (!getString(result.brand?.slug)) throw new Error("form_brand_missing");
  const apiBrand = normalizeBrand(result.brand ?? {});
  const nextBrand = apiBrand;
  const nextTreatments = (result.treatments ?? [])
    .map(normalizeTreatment)
    .filter((item) => item.id && item.name);
  const nextPackages = (result.packages ?? [])
    .map(normalizePackage)
    .filter((item) => item.id && item.name);
  const nextBranches = (result.branches ?? [])
    .map(normalizeBranch)
    .filter((item) => item.id && item.name);
  if (nextTreatments.length === 0 || nextPackages.length === 0 || nextBranches.length === 0) {
    throw new Error("form_config_incomplete");
  }
  const nextPublicTheme = resolvePublicBrandTheme({
    brandSlug: nextBrand.slug,
    brandName: nextBrand.name,
  });

  return {
    form: nextForm,
    brand: nextBrand,
    treatments: nextTreatments,
    packages: nextPackages,
    branches: nextBranches,
    isCompact: nextPublicTheme.formLayout === "compact",
  };
}

function getImmediateParentTargetOrigin(
  expectedParentOrigin: string | undefined
) {
  if (typeof document === "undefined") return null;
  return (
    normalizeOrigin(document.referrer) || normalizeOrigin(expectedParentOrigin)
  );
}

function verifiedParentOrigin(expectedParentOrigin: string | undefined, allowedDomains: string[]) {
  if (typeof window === "undefined" || !window.parent || window.parent === window) return null;
  const expected = normalizeOrigin(expectedParentOrigin);
  const immediate = getImmediateParentTargetOrigin(expectedParentOrigin);
  if (!immediate) return null;
  // Same-origin srcdoc wrappers have no serializable location origin. Their
  // browser-provided HTTP referrer can independently prove an allowed parent.
  if (!expected) return isAllowedParentOrigin(immediate, allowedDomains) ? immediate : null;
  if (!isAllowedParentOrigin(expected, allowedDomains)) return null;
  if (immediate === expected) return immediate;
  // Wix hosts the installed HTML component between the public page and this form.
  // Address that real immediate parent exactly; never broadcast a completion.
  try {
    const url = new URL(immediate);
    return url.protocol === "https:" && url.hostname.endsWith(".filesusr.com") ? immediate : null;
  } catch {
    return null;
  }
}

function emitToParent(expectedParentOrigin: string | undefined, allowedDomains: string[], message: Record<string, unknown>) {
  const targetOrigin = verifiedParentOrigin(expectedParentOrigin, allowedDomains);
  if (!targetOrigin) return false;
  window.parent.postMessage(message, targetOrigin);
  return true;
}

function postAttributionReadyMessages(
  expectedParentOrigin: string | undefined,
  formToken: string
) {
  if (typeof window === "undefined") return;
  if (!window.parent || window.parent === window) return;
  const targetOrigin = getImmediateParentTargetOrigin(expectedParentOrigin);
  if (!targetOrigin) return;

  ATTRIBUTION_READY_MESSAGE_TYPES.forEach((type) => {
    window.parent.postMessage(
      {
        type,
        schema_version: ATTRIBUTION_BRIDGE_SCHEMA_VERSION,
        form_token: formToken,
      },
      targetOrigin
    );
  });
}

async function logPublicEvent(
  eventType: string,
  payload: Record<string, unknown>,
  attribution?: AttributionEnvelope
) {
  const submittedTouch = attribution?.submitted_touch_json ?? {};

  await fetch("/api/public/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      event_type: eventType,
      visitor_id: getString(submittedTouch.visitor_id),
      session_id: getString(submittedTouch.session_id),
      event_payload_json: payload,
      page_url: typeof window !== "undefined" ? window.location.href : undefined,
      referrer: typeof document !== "undefined" ? document.referrer : undefined,
    }),
  }).catch(() => undefined);
}

function priceLabel(item: PackageOption | undefined) {
  if (!item) return "";
  const configuredPrice = packageValue(item);
  return configuredPrice > 0 ? `HK$${configuredPrice}` : "預約查詢";
}

function packageOptionLabel(item: PackageOption) {
  return `${item.name} · ${priceLabel(item)}`;
}

function formatSelectedDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return "";

  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
}

export function PublicLeadForm({
  formToken,
  formId,
  brandSlug,
  initialConfig,
  initialQueryString = "",
  serverInitialAttribution,
  expectedParentOrigin,
  mode = "inline",
  className = "",
  previewMode = false,
}: PublicLeadFormProps) {
  const normalizedInitialConfig = useMemo(() => {
    if (!initialConfig?.ok) return null;

    try {
      return normalizePublicFormConfigPayload(initialConfig, {
        formToken,
      });
    } catch (error) {
      console.warn("[LaunchHub] initial_public_form_config_invalid", {
        formToken,
        formId,
        reason: error instanceof Error ? error.message : "unknown_error",
      });
      return null;
    }
  }, [formId, formToken, initialConfig]);
  // LAUNCHHUB_ATTRIBUTION_BRIDGE_V2
  const conversionEventSentRef = useRef(false);
  const submissionIdentityRef = useRef<SubmissionIdentity | null>(null);
  const attributionRef = useRef<AttributionEnvelope>({});
  const parentAttributionRef = useRef<AttributionEnvelope | null>(null);
  const bridgeWaitersRef = useRef<
    Array<(value: AttributionEnvelope | null) => void>
  >([]);
  const [attribution, setAttribution] = useState<AttributionEnvelope>({});
  const [state, setState] = useState<SubmitState>("idle");
  const [message, setMessage] = useState("");
  const [redirectFallbackUrl, setRedirectFallbackUrl] = useState("");
  const [configMessage, setConfigMessage] = useState("");
  const [configStatus, setConfigStatus] = useState<ConfigStatus>(() =>
    normalizedInitialConfig ? "ready" : "loading"
  );
  const [formStarted, setFormStarted] = useState(false);
  const [attributionDebug, setAttributionDebug] =
    useState<AttributionDebugResponse | null>(null);
  const [publicForm, setPublicForm] = useState<PublicFormConfig>(() =>
    normalizedInitialConfig?.form ?? normalizeForm(alyssaDefaultForm)
  );
  const [treatments, setTreatments] = useState<TreatmentOption[]>(() =>
    normalizedInitialConfig?.treatments ?? alyssaTreatments.map(normalizeTreatment)
  );
  const [packages, setPackages] = useState<PackageOption[]>(() =>
    normalizedInitialConfig?.packages ?? alyssaPackages.map(normalizePackage)
  );
  const [branches, setBranches] = useState<BranchOption[]>(() =>
    normalizedInitialConfig?.branches ?? alyssaBranches.map(normalizeBranch)
  );
  const [brand, setBrand] = useState<BrandOption>(() =>
    normalizedInitialConfig?.brand ??
    getBrandDisplayOverride(brandSlug) ??
    normalizeBrand({ id: "alyssa-brand-seed", name: "Alyssa", slug: "alyssa" })
  );
  const [formData, setFormData] = useState(() => {
    const initialForm = normalizedInitialConfig?.form;
    const initialPackages = normalizedInitialConfig?.packages ?? [];
    const initialBranches = normalizedInitialConfig?.branches ?? [];
    const primaryPackage = initialForm
      ? getPrimaryPackage(initialForm, initialPackages)
      : undefined;

    return {
      honeypot: "",
      customer_name: "",
      phone: "",
      email: "",
      treatment_id:
        primaryPackage?.treatmentId ||
        initialForm?.defaultTreatmentId ||
        alyssaDefaultForm.defaultTreatmentId,
      package_id:
        primaryPackage?.id ||
        initialForm?.defaultPackageId ||
        alyssaDefaultForm.defaultPackageId,
      branch_id: initialForm
        ? resolveDefaultBranchId(initialForm, initialBranches)
        : alyssaDefaultForm.defaultBranchId,
      appointment_date: "",
      appointment_time: "",
      payment_option: "booking_only",
      legalConsentAccepted: false,
    };
  });

  const selectedTreatment = useMemo(
    () =>
      treatments.find((item) => item.id === formData.treatment_id) ||
      treatments[0],
    [formData.treatment_id, treatments]
  );
  const availablePackages = useMemo(() => {
    const filtered = packages.filter(
      (item) => item.treatmentId === selectedTreatment?.id
    );
    return filtered.length > 0 ? filtered : packages;
  }, [packages, selectedTreatment?.id]);
  const selectedPackage = useMemo(
    () =>
      availablePackages.find((item) => item.id === formData.package_id) ||
      availablePackages[0],
    [availablePackages, formData.package_id]
  );
  const packageGroups = useMemo(
    () =>
      Array.from(
        availablePackages.reduce((map, item) => {
          const group = item.groupName || "其他項目";
          const items = map.get(group) ?? [];
          items.push(item);
          map.set(group, items);
          return map;
        }, new Map<string, PackageOption[]>())
      ),
    [availablePackages]
  );
  const selectedBranch = useMemo(
    () =>
      branches.find((item) => item.id === formData.branch_id) || branches[0],
    [branches, formData.branch_id]
  );
  const standardBookingTimes = useMemo(
    () =>
      getPublicBookingTimeOptions({
        openingHours: selectedBranch?.openingHours,
        appointmentDate: formData.appointment_date,
        brandSlug: brand.slug || brandSlug,
      }),
    [
      brand.slug,
      brandSlug,
      formData.appointment_date,
      selectedBranch?.openingHours,
    ]
  );
  const bookingHoursNotice = useMemo(
    () => getPublicBookingHoursNotice(brand.slug || brandSlug),
    [brand.slug, brandSlug]
  );
  const legalProfile = useMemo(() => {
    const resolvedSlug = brand.slug || brandSlug || "alyssa";

    return getBrandLegalProfile({
      brandSlug: resolvedSlug,
      brandName: brand.name || resolvedSlug,
      legalPageUrl: brand.legalPageUrl,
      legalLinkLabel: brand.legalLinkLabel,
      privacyUrl: brand.privacyUrl,
      disclaimerUrl: brand.disclaimerUrl,
      operatorName: brand.operatorName,
    });
  }, [
    brand.disclaimerUrl,
    brand.legalLinkLabel,
    brand.legalPageUrl,
    brand.name,
    brand.operatorName,
    brand.privacyUrl,
    brand.slug,
    brandSlug,
  ]);
  const publicTheme = useMemo(
    () =>
      resolvePublicBrandTheme({
        brandSlug: brand.slug || brandSlug,
        brandName: brand.name,
      }),
    [brand.name, brand.slug, brandSlug]
  );
  const themeStyle = useMemo(
    () => publicThemeStyle(publicTheme) as CSSProperties,
    [publicTheme]
  );
  const isCompactPublicForm = publicTheme.formLayout === "compact";
  const emailRequired = requiresRegistrationEmail(brand.slug || brandSlug);
  // Previously rendered public form configs can omit the treatment slug.
  const isGeneralEnquiry = brand.slug === "gos-beauty" && (
    selectedTreatment?.slug === "general-treatment-enquiry" ||
    (!selectedTreatment?.slug && publicForm.publicFormToken.startsWith("gos-beauty-general-enquiry-"))
  );
  const allowsPackageChoice =
    publicForm.packageSelectionMode === "customer_choice" &&
    availablePackages.length > 1;
  const isEmbed = mode === "embed";
  const effectiveConversionMode = normalizeConversionMode(publicForm.conversionMode);
  const effectiveSuccessRedirectUrl =
    publicForm.successRedirectUrl || "";
  const configuredValue = packageValue(selectedPackage);
  const configuredCurrency = conversionCurrency(selectedPackage?.currency);
  const gosPaymentParams =
    brand.slug === "gos-beauty" && effectiveConversionMode === "thank_you_redirect"
      ? sanitizeSuccessRedirectUrl(effectiveSuccessRedirectUrl, brand.slug)?.searchParams
      : undefined;
  // GOS permits in-person wart consultations and collects purchases above HK$1,000 in-store.
  // The fixed online handoff must match the selected offer before promising payment as the next step.
  const requiresGosOnlinePayment = Boolean(
    !isGeneralEnquiry && selectedPackage?.paymentRequired &&
    selectedTreatment?.slug && selectedTreatment.slug !== "wart-mole-removal" &&
    configuredCurrency === "HKD" && configuredValue > 0 && configuredValue <= 1000 &&
    gosPaymentParams?.get("submitted") === "1" &&
    gosPaymentParams.get("treatment") === selectedTreatment.slug &&
    Number(gosPaymentParams.get("value")) === configuredValue
  );
  const gosDateLabel = requiresGosOnlinePayment ? "偏好日期" : "預約日期";
  const gosTimeLabel = requiresGosOnlinePayment ? "偏好時間" : "預約時間";
  const gosSubmitLabel = isGeneralEnquiry
    ? "提交療程查詢"
    : requiresGosOnlinePayment ? "提交登記・下一步付款" : "提交預約  →";
  const configuredPixelId = getConfiguredMetaPixelIdForBrand(brand.slug, brand.metaPixelId) || "";

  useEffect(() => {
    if (previewMode || !isEmbed || configStatus !== "ready" || publicForm.publicFormToken !== formToken) return;
    emitToParent(expectedParentOrigin, publicForm.allowedDomains, {
      type: "launchhub:form-config",
      source: "launchhub-form",
      formToken,
      brandSlug: brand.slug,
      pixelId: configuredPixelId,
      value: configuredValue,
      currency: configuredCurrency,
      conversionMode: effectiveConversionMode,
      successRedirectUrl: effectiveSuccessRedirectUrl,
      pageViewOnEmbed: brand.metaPixelPageViewOnEmbed === true,
    });
  }, [brand.metaPixelPageViewOnEmbed, brand.slug, configStatus, configuredCurrency, configuredPixelId, configuredValue, effectiveConversionMode, effectiveSuccessRedirectUrl, expectedParentOrigin, formToken, isEmbed, previewMode, publicForm.allowedDomains, publicForm.publicFormToken]);

  async function waitForParentAttribution(
    selfAttribution: AttributionEnvelope
  ): Promise<AttributionEnvelope | null> {
    if (
      previewMode || !isEmbed ||
      typeof window === "undefined" ||
      !window.parent ||
      window.parent === window ||
      parentAttributionRef.current ||
      hasAttributionEnvelopeTracking(selfAttribution)
    ) {
      return parentAttributionRef.current;
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: AttributionEnvelope | null) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      bridgeWaitersRef.current.push(finish);
      postAttributionReadyMessages(expectedParentOrigin, formToken);
      window.setTimeout(() => finish(parentAttributionRef.current), 700);
    });
  }

  function buildThankYouRedirectUrl({
    leadId,
    eventId,
    eventAttribution,
    successRedirectUrl,
    value,
    currency,
    acceptedFormId,
  }: {
    leadId: string;
    eventId: string;
    eventAttribution: AttributionEnvelope;
    successRedirectUrl?: string | null;
    value: number;
    currency: string;
    acceptedFormId: string;
  }) {
    const baseUrl = sanitizeSuccessRedirectUrl(
      successRedirectUrl,
      brand.slug || brandSlug
    );
    if (!baseUrl || !leadId) return null;

    const submittedTouch = eventAttribution.submitted_touch_json ?? {};
    baseUrl.searchParams.set("submitted", "1");
    if (!baseUrl.searchParams.get("treatment")) {
      baseUrl.searchParams.set(
        "treatment",
        selectedTreatment?.id || formData.treatment_id || ""
      );
    }
    baseUrl.searchParams.set(
      "value",
      String(value)
    );
    baseUrl.searchParams.set("currency", currency);
    baseUrl.searchParams.set("form_id", acceptedFormId);
    baseUrl.searchParams.set("lead_id", leadId);
    if (eventId) baseUrl.searchParams.set("event_id", eventId);

    THANK_YOU_REDIRECT_KEYS.forEach((key) => {
      const value = getString(submittedTouch[key]);
      if (value && !baseUrl.searchParams.has(key)) {
        baseUrl.searchParams.set(key, value);
      }
    });

    return baseUrl.toString();
  }

  function buildCompleteRegistrationPayload(value: number, currency: string) {
    return {
      value,
      currency,
      content_name: `${brand.name || "Marketing OS"} registration`,
      content_category: "registration",
    };
  }

  function isFormPixelDebugEnabled() {
    if (isMetaPixelDebugEnabled()) return true;

    try {
      return new URLSearchParams(initialQueryString).get("pixel_debug") === "1";
    } catch {
      return false;
    }
  }

  function logSkippedConversion(reason: string) {
    if (process.env.NODE_ENV === "development" || isFormPixelDebugEnabled()) {
      console.info("[LaunchHub] CompleteRegistration skipped", { reason });
    }
  }

  function logConversionDebug(message: string, data: Record<string, unknown>) {
    if (isFormPixelDebugEnabled()) {
      console.info("[LaunchHub] CompleteRegistration", message, data);
    }
  }

  function startSuccessRedirect(finalRedirectUrl: string) {
    if (previewMode) return;
    setRedirectFallbackUrl(finalRedirectUrl);


    if (isEmbed && window.parent && window.parent !== window) {
      emitToParent(expectedParentOrigin, publicForm.allowedDomains,
        {
          type: "launchhub:success-redirect",
          source: "launchhub-form",
          formToken,
          brandSlug: brand.slug || brandSlug || "",
          redirectUrl: finalRedirectUrl,
        }
      );
    }

    try {
      if (window.top) {
        window.top.location.href = finalRedirectUrl;
        return;
      }
    } catch {
      logConversionDebug("top redirect blocked", { finalRedirectUrl });
    }

    try {
      if (window.parent && window.parent !== window) {
        window.parent.location.href = finalRedirectUrl;
        return;
      }
    } catch {
      logConversionDebug("parent redirect blocked", { finalRedirectUrl });
    }

    try {
      window.open(finalRedirectUrl, "_top");
      return;
    } catch {
      logConversionDebug("open _top redirect blocked", { finalRedirectUrl });
    }

    try {
      window.location.href = finalRedirectUrl;
    } catch {
      logConversionDebug("window redirect blocked", { finalRedirectUrl });
    }
  }

  function handleSuccessfulRegistrationEvent(
    eventAttribution: AttributionEnvelope,
    finalRedirectUrl: string | null,
    acceptedConversion: { conversionMode: ConversionMode; value: number; currency: string; successRedirectUrl: string }
  ) {
    if (previewMode || configStatus !== "ready" || publicForm.publicFormToken !== formToken) return;
    if (conversionEventSentRef.current) return;
    conversionEventSentRef.current = true;

    // The persisted acceptance may predate a settings change or replay an older
    // receipt. Its conversion settings also replace the embed's loaded snapshot.
    if (isEmbed) emitToParent(expectedParentOrigin, publicForm.allowedDomains, {
      type: "launchhub:form-config", source: "launchhub-form", formToken,
      brandSlug: brand.slug, pixelId: configuredPixelId,
      value: acceptedConversion.value, currency: acceptedConversion.currency,
      conversionMode: acceptedConversion.conversionMode,
      successRedirectUrl: acceptedConversion.successRedirectUrl,
      pageViewOnEmbed: brand.metaPixelPageViewOnEmbed === true,
    });

    if (acceptedConversion.conversionMode === "thank_you_redirect") {
      if (finalRedirectUrl) {
        startSuccessRedirect(finalRedirectUrl);
      } else {
        logSkippedConversion("thank_you_redirect_missing_or_not_allowed");
      }
      return;
    }

    const payload = buildCompleteRegistrationPayload(acceptedConversion.value, acceptedConversion.currency);

    if (isEmbed && window.parent && window.parent !== window) {
      const targetOrigin = verifiedParentOrigin(expectedParentOrigin, publicForm.allowedDomains);
      const referrerOrigin = normalizeOrigin(document.referrer);

      if (
        !targetOrigin
      ) {
        logSkippedConversion("parent_origin_missing_or_not_allowed");
        return;
      }

      const conversionMessage = {
        type: "launchhub:form-submitted",
        event: "CompleteRegistration",
        formToken,
        brandSlug: brand.slug || brandSlug || "",
        value: payload.value,
        currency: payload.currency,
      };
      logConversionDebug("iframe mode uses parent postMessage", {
        formToken,
        brandSlug: brand.slug || brandSlug || "",
        targetOrigin,
        referrerOrigin,
        relayViaImmediateParent: referrerOrigin !== normalizeOrigin(expectedParentOrigin),
      });
      window.parent.postMessage(conversionMessage, targetOrigin);
      return;
    }

    const fbq = (window as typeof window & {
      fbq?: (...args: unknown[]) => void;
    }).fbq;

    if (typeof fbq !== "function") {
      logSkippedConversion("fbq_not_found");
    } else {
      fbq("track", "CompleteRegistration", payload);
      logConversionDebug("fbq CompleteRegistration attempted", {
        value: payload.value,
        currency: payload.currency,
        content_category: payload.content_category,
      });
    }

    const conversionPixelId = getConfiguredMetaPixelIdForBrand(
      brand.slug || brandSlug,
      brand.metaPixelId
    );

    const beaconResult = sendMetaPixelBeacon({
      pixelId: conversionPixelId,
      eventName: "CompleteRegistration",
      value: payload.value,
      currency: payload.currency,
      contentCategory: payload.content_category,
      eventKey: `complete-registration:${formToken}:${Date.now()}`,
      pageUrl: getString(
        eventAttribution.submitted_touch_json?.current_page_url
      ),
    });

    logConversionDebug("fallback CompleteRegistration beacon handled", {
      sent: beaconResult.sent,
      reason: beaconResult.reason,
      urlCreated: Boolean(beaconResult.url),
      pixelConfigured: Boolean(conversionPixelId),
    });
  }

  // LAUNCHHUB_EARLY_ATTRIBUTION_CAPTURE
  useLayoutEffect(() => {
    if (previewMode) return;
    const earlyAttribution = captureCurrentPageAttribution({
      formToken,
      formId: publicForm.publicFormToken === formToken ? publicForm.id : "",
      brandSlug: brand.slug || brandSlug || "alyssa",
      initialQueryString,
      serverInitialAttribution,
    });
    const mergedAttribution = mergeAttributionEnvelopes(
      attributionRef.current,
      earlyAttribution
    ) as AttributionEnvelope;
    attributionRef.current = mergedAttribution;
    setAttribution(mergedAttribution);
  }, [
    brand.slug,
    brandSlug,
    formId,
    formToken,
    initialQueryString,
    publicForm.id,
    publicForm.publicFormToken,
    previewMode,
    serverInitialAttribution,
  ]);

  useEffect(() => {
    if (previewMode || normalizedInitialConfig) return;
    let cancelled = false;

    async function loadConfig() {
      setConfigStatus("loading");
      setConfigMessage("");

      try {
        const response = await fetch(
          `/api/public/forms/${encodeURIComponent(formToken)}`,
          { cache: "no-store" }
        );
        const result = await response.json();
        if (cancelled) return;

        if (!response.ok || !result.ok) {
          setConfigStatus("error");
          setConfigMessage("這張表格暫時未能使用，請稍後再試。");
          return;
        }

        setConfigMessage("");

        const nextConfig = normalizePublicFormConfigPayload(
          result as PublicFormConfigSuccess,
          { formToken }
        );

        setPublicForm(nextConfig.form);
        setBrand(nextConfig.brand);
        setTreatments(nextConfig.treatments);
        setPackages(nextConfig.packages);
        setBranches(nextConfig.branches);

        const primaryPackage = getPrimaryPackage(
          nextConfig.form,
          nextConfig.packages
        );

        setFormData((current) => ({
          ...current,
          treatment_id:
            primaryPackage?.treatmentId || nextConfig.form.defaultTreatmentId,
          package_id: primaryPackage?.id || nextConfig.form.defaultPackageId,
          branch_id: resolveDefaultBranchId(
            nextConfig.form,
            nextConfig.branches
          ),
          appointment_time: nextConfig.isCompact
            ? ""
            : current.appointment_time,
        }));
        setConfigStatus("ready");
      } catch (error) {
        if (cancelled) return;
        console.warn("[LaunchHub] public_form_config_load_failed", {
          formToken,
          formId,
          reason: error instanceof Error ? error.message : "unknown_error",
        });
        setConfigStatus("error");
        setConfigMessage("這張表格暫時未能讀取，請稍後再試。");
      }
    }

    void loadConfig();
    return () => { cancelled = true; };
  }, [formId, formToken, normalizedInitialConfig, previewMode]);

  useEffect(() => {
    if (previewMode || configStatus !== "ready") return;

    const initialAttribution = captureCurrentPageAttribution({
      formToken,
      formId: publicForm.id,
      brandSlug: brand.slug || brandSlug || "alyssa",
      initialQueryString,
      serverInitialAttribution,
    });
    attributionRef.current = initialAttribution;
    queueMicrotask(() => setAttribution(initialAttribution));
    void logPublicEvent("form_view", { form_token: formToken }, initialAttribution);

    function onMessage(event: MessageEvent) {
      if (
        !window.parent ||
        window.parent === window ||
        event.source !== window.parent
      ) {
        return;
      }

      const immediateParentOrigin = normalizeOrigin(document.referrer);
      const receivedOrigin = normalizeOrigin(event.origin);
      if (isEmbed && receivedOrigin !== verifiedParentOrigin(expectedParentOrigin, publicForm.allowedDomains)) return;
      if (immediateParentOrigin && receivedOrigin !== immediateParentOrigin) return;
      if (
        !immediateParentOrigin &&
        (!expectedParentOrigin || receivedOrigin !== normalizeOrigin(expectedParentOrigin))
      ) {
        return;
      }

      if (!ATTRIBUTION_PAYLOAD_MESSAGE_TYPES.has(event.data?.type)) return;
      if (!attributionMessageHasSupportedSchema(event.data)) return;

      const nextAttribution = normalizeAttributionEnvelope(
        event.data?.payload || {}
      ) as AttributionEnvelope;
      if (!hasAttributionEnvelopeTracking(nextAttribution)) return;

      persistAttributionEnvelope(nextAttribution);
      parentAttributionRef.current = nextAttribution;
      const mergedAttribution = mergeAttributionEnvelopes(
        attributionRef.current,
        nextAttribution
      ) as AttributionEnvelope;
      attributionRef.current = mergedAttribution;
      setAttribution(mergedAttribution);
      bridgeWaitersRef.current.splice(0).forEach((resolve) =>
        resolve(nextAttribution)
      );

      void logPublicEvent(
        "parent_attribution_captured",
        {
          schema_version: event.data?.schema_version || 1,
          tracking_received: true,
          capture_method: getString(
            nextAttribution.submitted_touch_json?.source_capture_method
          ),
        },
        mergedAttribution
      );
    }

    window.addEventListener("message", onMessage);
    postAttributionReadyMessages(expectedParentOrigin, formToken);
    const readyTimers = [250, 1000].map((delay) =>
      window.setTimeout(
        () => postAttributionReadyMessages(expectedParentOrigin, formToken),
        delay
      )
    );

    return () => {
      readyTimers.forEach((timer) => window.clearTimeout(timer));
      window.removeEventListener("message", onMessage);
    };
  }, [
    brand.slug,
    brandSlug,
    configStatus,
    expectedParentOrigin,
    formId,
    formToken,
    initialQueryString,
    serverInitialAttribution,
    publicForm.id,
    publicForm.allowedDomains,
    isEmbed,
    previewMode,
  ]);

  function updateField(key: keyof typeof formData, value: string) {
    if (previewMode) return;
    setFormData((current) => {
      if (key === "treatment_id") {
        const nextPackage =
          packages.find(
            (item) => item.treatmentId === value && isDisplayPackage(item)
          ) || packages.find((item) => item.treatmentId === value);

        return {
          ...current,
          treatment_id: value,
          package_id: nextPackage?.id || current.package_id,
        };
      }

      const next = { ...current, [key]: value };
      if ((key === "branch_id" || key === "appointment_date") && next.appointment_time) {
        const nextBranch = branches.find((item) => item.id === next.branch_id) || branches[0];
        const validTimes = getPublicBookingTimeOptions({
          openingHours: nextBranch?.openingHours,
          appointmentDate: next.appointment_date,
          brandSlug: brand.slug,
        });
        if (!validTimes.includes(next.appointment_time)) next.appointment_time = "";
      }
      return next;
    });

    if (!formStarted && key !== "honeypot") {
      setFormStarted(true);
      void logPublicEvent("form_start", { field: key }, attribution);
    }
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (previewMode) return;

    if (configStatus !== "ready") {
      setState("error");
      setMessage("表格仍在載入，請稍候再試。");
      return;
    }

    const email = formData.email.trim();
    if ((!email && emailRequired) || (email && !isValidRegistrationEmail(email))) {
      setState("error");
      setMessage(email ? INVALID_EMAIL_MESSAGE : REQUIRED_EMAIL_MESSAGE);
      return;
    }

    let liveAttribution = captureCurrentPageAttribution({
      formToken,
      formId: publicForm.id,
      brandSlug: brand.slug || brandSlug || "alyssa",
      initialQueryString,
      serverInitialAttribution,
    });
    attributionRef.current = liveAttribution;
    queueMicrotask(() => setAttribution(liveAttribution));

    if (!formData.legalConsentAccepted) {
      setState("error");
      setMessage(LEGAL_CONSENT_REQUIRED_MESSAGE);
      await logPublicEvent(
        "form_submit_failed",
        { error: "legal_consent_missing" },
        liveAttribution
      );
      return;
    }

    if (branches.length > 1 && !formData.branch_id) {
      setState("error");
      setMessage("請先選擇分店。");
      await logPublicEvent(
        "form_submit_failed",
        { error: "branch_required" },
        liveAttribution
      );
      return;
    }

    if (!isGeneralEnquiry && !formData.appointment_date) {
      setState("error");
      setMessage(`請選擇${gosDateLabel}。`);
      await logPublicEvent(
        "form_submit_failed",
        { error: "appointment_date_required" },
        liveAttribution
      );
      return;
    }

    if (!isGeneralEnquiry && !formData.appointment_time) {
      setState("error");
      setMessage("請選擇預約時間。");
      await logPublicEvent(
        "form_submit_failed",
        { error: "appointment_time_required" },
        liveAttribution
      );
      return;
    }

    const parentAttribution = await waitForParentAttribution(liveAttribution);
    liveAttribution = mergeAttributionEnvelopes(
      liveAttribution,
      parentAttribution || parentAttributionRef.current
    ) as AttributionEnvelope;
    attributionRef.current = liveAttribution;
    queueMicrotask(() => setAttribution(liveAttribution));

    setState("loading");
    setMessage("正在提交預約資料...");
    setAttributionDebug(null);
    await logPublicEvent(
      "form_submit_attempt",
      { form_token: formToken },
      liveAttribution
    );

    try {
      const resolvedFormData = {
        ...formData,
        email,
        treatment_id: selectedTreatment?.id || formData.treatment_id,
        package_id: selectedPackage?.id || formData.package_id,
      };
      const submissionIdentity = await getSubmissionIdentity(formToken, resolvedFormData, submissionIdentityRef.current);
      submissionIdentityRef.current = submissionIdentity;
      const response = await fetch("/api/public/leads", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...resolvedFormData,
          submission_id: submissionIdentity.id,
          form_token: formToken,
          form_id: publicForm.id,
          first_touch_json: liveAttribution.first_touch_json || {},
          latest_touch_json: liveAttribution.latest_touch_json || {},
          submitted_touch_json: liveAttribution.submitted_touch_json || {},
          server_touch_json: liveAttribution.server_touch_json || {},
          locked_touch_json: liveAttribution.locked_touch_json || {},
          locked_session_touch_json:
            liveAttribution.locked_session_touch_json || {},
          locked_local_touch_json:
            liveAttribution.locked_local_touch_json || {},
        }),
      });
      const result = await response.json();
      const nextAttributionDebug = getAttributionDebugResponse(
        result.attribution_debug
      );
      setAttributionDebug(nextAttributionDebug);

      if (!response.ok || !result.ok) {
        setState("error");
        setMessage(result.message || "未能提交表格，請稍後再試。");
        await logPublicEvent(
          "form_submit_failed",
          { error: result.error || "submission_failed" },
          liveAttribution
        );
        return;
      }

      clearSubmissionIdentity(formToken, submissionIdentityRef.current);
      submissionIdentityRef.current = null;
      const successAttribution = nextAttributionDebug?.final_current_page_url
        ? {
            ...liveAttribution,
            submitted_touch_json: {
              ...(liveAttribution.submitted_touch_json || {}),
              current_page_url: nextAttributionDebug.final_current_page_url,
              landing_page_url:
                nextAttributionDebug.final_landing_page_url ||
                nextAttributionDebug.final_current_page_url,
            },
          }
        : liveAttribution;
      const leadId = getString(result.lead_id);
      const eventId =
        getString(result.event_id) ||
        getString(successAttribution.submitted_touch_json?.client_event_id) ||
        leadId;
      const acceptedConversion = {
        conversionMode: normalizeConversionMode(result.conversion_mode),
        value: nonnegativeValue(result.value),
        currency: conversionCurrency(result.currency),
        successRedirectUrl: getString(result.success_redirect_url),
      };
      const apiFinalRedirectUrl = sanitizeSuccessRedirectUrl(
        getString(result.final_redirect_url),
        brand.slug || brandSlug
      )?.toString();
      const finalRedirectUrl =
        acceptedConversion.conversionMode === "thank_you_redirect"
          ? apiFinalRedirectUrl ||
            buildThankYouRedirectUrl({
              leadId,
              eventId,
              eventAttribution: successAttribution,
              successRedirectUrl: acceptedConversion.successRedirectUrl,
              value: acceptedConversion.value,
              currency: acceptedConversion.currency,
              acceptedFormId: getString(result.form_id) || publicForm.id,
            })
          : null;

      try {
        handleSuccessfulRegistrationEvent(successAttribution, finalRedirectUrl, acceptedConversion);
      } catch (error) {
        // A committed registration remains accepted even if a browser blocks
        // analytics or cross-window delivery after the response is received.
        logConversionDebug("conversion delivery blocked", {
          reason: error instanceof Error ? error.message : "unknown_error",
        });
      }
      setState(
        acceptedConversion.conversionMode === "thank_you_redirect" && finalRedirectUrl
          ? "loading"
          : "success"
      );
      setMessage(
        finalRedirectUrl
          ? "已收到你的登記，正在前往確認頁。"
          : "已收到你的登記，我們會盡快透過 WhatsApp 跟進。"
      );
    } catch (error) {
      setState("error");
      setMessage("網絡暫時未能連線，請稍後再試。");
      await logPublicEvent(
        "form_submit_failed",
        { error: error instanceof Error ? error.message : "network_error" },
        liveAttribution
      );
    }
  }

  if (configStatus !== "ready") {
    return (
      <section
        data-launchhub-form-root
        className={`${className} box-border w-full max-w-full min-w-0 overflow-x-hidden ${
          isEmbed
            ? "w-full max-w-none px-2.5 py-2 sm:mx-auto sm:max-w-[min(36rem,calc(100vw-8px))] sm:px-3 sm:py-3"
            : ""
        }`}
        style={themeStyle}
      >
        <div className="box-border w-full max-w-full overflow-hidden rounded-none border-0 bg-transparent shadow-none sm:rounded-[30px] sm:border sm:border-[var(--public-border)] sm:bg-[var(--public-card)] sm:shadow-[0_24px_70px_rgba(216,91,163,0.14)]">
          <div className="p-0 sm:p-6">
            {configStatus === "loading" ? (
              <FormLoadingSkeleton brandName={brandSlug === "gos-beauty" ? "GOS Beauty" : undefined} />
            ) : (
              <Notice tone="warning" title="表格暫時未能載入">
                <p>表格暫時未能載入，請稍後再試。</p>
              </Notice>
            )}
          </div>
        </div>
      </section>
    );
  }

  const emailField = (
    <Field label={emailRequired ? "電郵地址（必填）" : "Email"}>
      <input
        type="email"
        name="email"
        autoComplete="email"
        required={emailRequired}
        maxLength={REGISTRATION_EMAIL_MAX_LENGTH}
        className={isCompactPublicForm
          ? "mt-1.5 block h-12 w-full min-w-0 rounded-[13px] border border-[var(--public-border)] bg-white px-3.5 text-base outline-none transition focus:border-[var(--public-accent)] focus:ring-3 focus:ring-[var(--public-accent-soft)] sm:text-sm"
          : "mt-1.5 w-full rounded-2xl border border-[var(--public-border)] px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"}
        value={formData.email}
        onChange={(event) => updateField("email", event.target.value)}
        placeholder="name@example.com"
      />
    </Field>
  );

  if (isCompactPublicForm) {
    return (
      <section
        data-launchhub-form-root
        data-public-form-layout="compact"
        className={`${className} box-border w-full max-w-full min-w-0 overflow-x-hidden bg-[var(--public-bg)] px-3 py-4 text-[var(--public-text)] sm:px-5 sm:py-6 ${
          isEmbed
            ? "mx-auto max-w-[min(48rem,calc(100vw-8px))]"
            : "mx-auto max-w-3xl"
        }`}
        style={themeStyle}
      >
        <div className="relative box-border w-full max-w-full overflow-hidden rounded-[24px] border border-[var(--public-border)] bg-[var(--public-card)] px-4 py-5 shadow-[0_18px_56px_rgba(93,55,30,0.08)] sm:rounded-[30px] sm:px-8 sm:py-7">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-20 -top-24 h-52 w-52 rounded-full bg-[var(--public-accent-soft)] blur-3xl"
          />

          {state === "success" ? (
            <div className="relative">
              <Notice tone="success" title={requiresGosOnlinePayment ? "已收到你的登記" : "已收到你的預約"}>
                <p>{message}</p>
                <p className="mt-3">
                  {requiresGosOnlinePayment ? "付款後，客服會與你確認時段。" : `${brand.name} 預約專員會透過 WhatsApp 聯絡你確認時段。`}
                </p>
                {redirectFallbackUrl && (
                  <p className="mt-4">
                    <a
                      href={redirectFallbackUrl}
                      target="_top"
                      className="inline-flex rounded-full bg-[var(--public-cta)] px-5 py-3 text-sm font-bold text-[var(--public-cta-text)]"
                    >
                      {requiresGosOnlinePayment ? "前往付款頁" : "前往確認頁"}
                    </a>
                  </p>
                )}
              </Notice>
              {process.env.NODE_ENV !== "production" && attributionDebug && (
                <AttributionDebugPanel debug={attributionDebug} />
              )}
            </div>
          ) : (
            <div className="relative">
              <header>
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[var(--public-accent)] sm:text-xs">
                  {brand.name} · New client
                </p>
                <h2 className="mt-2 text-[26px] font-semibold leading-tight tracking-[-0.025em] text-[var(--public-heading)] sm:mt-3 sm:text-[34px]">
                  {isGeneralEnquiry ? "想先了解療程？" : "輕鬆預約你的護理"}
                </h2>
                <p className="mt-2 text-sm leading-6 text-[var(--public-muted)] sm:text-[15px]">
                  {isGeneralEnquiry ? "留下稱呼同聯絡電話，GOS 客服會同你了解需要。" : requiresGosOnlinePayment ? "填妥資料後即可網上付款。" : "只需填寫基本資料，我哋會盡快為你確認時段。"}
                </p>
              </header>

              <section
                aria-label="預約項目"
                className="mt-4 rounded-[14px] border border-[var(--public-border)] bg-[var(--public-soft-bg)] px-3.5 py-3 sm:mt-5 sm:flex sm:items-center sm:justify-between sm:gap-5 sm:px-4"
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--public-accent)]">
                    預約項目
                  </p>
                  <p className="mt-1 break-words text-sm font-bold leading-5 text-[var(--public-heading)] sm:text-[15px]">
                    {selectedTreatment?.name || "療程稍後確認"}
                  </p>
                  {selectedPackage?.name && (
                    <p className="mt-0.5 break-words text-xs font-semibold leading-5 text-[var(--public-muted)] sm:text-[13px]">
                      {selectedPackage.name}
                    </p>
                  )}
                </div>
                <p className="mt-2 inline-flex shrink-0 rounded-full bg-white px-3 py-1.5 text-sm font-extrabold text-[var(--public-accent)] sm:mt-0">
                  {priceLabel(selectedPackage)}
                </p>
              </section>

              <form
                onSubmit={submitForm}
                className="mt-4 w-full max-w-full overflow-x-hidden sm:mt-5"
              >
                <fieldset disabled={previewMode} className="min-w-0 border-0 p-0">
                <input
                  name="website"
                  aria-hidden="true"
                  autoComplete="off"
                  className="hidden"
                  tabIndex={-1}
                  value={formData.honeypot}
                  onChange={(event) =>
                    updateField("honeypot", event.target.value)
                  }
                />

                {allowsPackageChoice && (
                  <div className="mb-3.5">
                    <Field label="選擇預約項目">
                      <select
                        required
                        className="mt-1.5 block h-12 w-full min-w-0 rounded-[13px] border border-[var(--public-border)] bg-white px-3.5 text-base font-semibold outline-none transition focus:border-[var(--public-accent)] focus:ring-3 focus:ring-[var(--public-accent-soft)] sm:text-sm"
                        value={selectedPackage?.id || ""}
                        onChange={(event) =>
                          updateField("package_id", event.target.value)
                        }
                      >
                        {packageGroups.map(([groupName, items]) => (
                          <optgroup key={groupName} label={groupName}>
                            {items.map((item) => (
                              <option key={item.id} value={item.id}>
                                {packageOptionLabel(item)}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </Field>
                  </div>
                )}

                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-x-4 sm:gap-y-3.5">
                  <Field label="姓名">
                    <input
                      required
                      autoComplete="name"
                      className="mt-1.5 block h-12 w-full min-w-0 rounded-[13px] border border-[var(--public-border)] bg-white px-3.5 text-base outline-none transition focus:border-[var(--public-accent)] focus:ring-3 focus:ring-[var(--public-accent-soft)] sm:text-sm"
                      value={formData.customer_name}
                      onChange={(event) =>
                        updateField("customer_name", event.target.value)
                      }
                      placeholder="你的稱呼"
                    />
                  </Field>

                  <Field label="聯絡電話">
                    <input
                      required
                      autoComplete="tel"
                      inputMode="tel"
                      className="mt-1.5 block h-12 w-full min-w-0 rounded-[13px] border border-[var(--public-border)] bg-white px-3.5 text-base outline-none transition focus:border-[var(--public-accent)] focus:ring-3 focus:ring-[var(--public-accent-soft)] sm:text-sm"
                      value={formData.phone}
                      onChange={(event) =>
                        updateField("phone", event.target.value)
                      }
                      placeholder="例如：9123 4567"
                    />
                  </Field>

                  <div className="min-w-0 sm:col-span-2">{emailField}</div>

                  <div className="block min-w-0 text-[13px] font-semibold text-[var(--public-heading)] sm:text-[13px] sm:font-bold">
                    <span>{isGeneralEnquiry ? "心水日期（選填）" : gosDateLabel}</span>
                    <GosDateField
                      label={gosDateLabel}
                      value={formData.appointment_date}
                      onChange={(value) =>
                        updateField("appointment_date", value)
                      }
                    />
                  </div>

                  <div className="block min-w-0 text-[13px] font-semibold text-[var(--public-heading)] sm:text-[13px] sm:font-bold">
                    <span>{isGeneralEnquiry ? "心水時間（選填）" : gosTimeLabel}</span>
                    <GosTimeField
                      label={gosTimeLabel}
                      dateLabel={gosDateLabel}
                      value={formData.appointment_time}
                      times={standardBookingTimes}
                      onChange={(value) =>
                        updateField("appointment_time", value)
                      }
                    />
                  </div>
                </div>

                <p className="mt-2 text-[11px] font-semibold leading-4 text-[var(--public-muted)] sm:text-xs sm:leading-5">
                  {bookingHoursNotice}
                </p>

                <label className="mt-4 flex items-start gap-2.5 text-[13px] font-semibold leading-5 text-[var(--public-heading)]">
                  <input
                    required
                    type="checkbox"
                    aria-label={LEGAL_CONSENT_TEXT}
                    checked={formData.legalConsentAccepted}
                    onChange={(event) => {
                      event.currentTarget.setCustomValidity("");
                      setFormData((current) => ({
                        ...current,
                        legalConsentAccepted: event.target.checked,
                      }));
                      if (event.target.checked && state === "error") {
                        setMessage("");
                        setState("idle");
                      }
                    }}
                    onInvalid={(event) => {
                      event.currentTarget.setCustomValidity(
                        LEGAL_CONSENT_REQUIRED_MESSAGE
                      );
                      setState("error");
                      setMessage(LEGAL_CONSENT_REQUIRED_MESSAGE);
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-[var(--public-border)] accent-[var(--public-cta)]"
                  />
                  <span>{LEGAL_CONSENT_TEXT}</span>
                </label>

                <button
                  disabled={previewMode || state === "loading"}
                  className="mt-4 block min-h-12 w-full rounded-[14px] bg-[var(--public-cta)] px-5 py-3 text-base font-bold text-[var(--public-cta-text)] shadow-[0_10px_24px_rgba(255,90,31,0.2)] transition hover:bg-[var(--public-cta-hover)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--public-accent-soft)] disabled:opacity-60"
                >
                  {previewMode ? "預覽表格" : state === "loading" ? "正在提交..." : gosSubmitLabel}
                </button>
                </fieldset>
              </form>

              {message && state === "error" && (
                <div
                  role="alert"
                  className="mt-3 rounded-[12px] border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-semibold text-red-700"
                >
                  {message}
                </div>
              )}

              <p className="mt-3 text-center text-xs leading-5 text-[var(--public-muted)]">
                {isGeneralEnquiry ? "客服會透過 WhatsApp 或電話跟進你嘅查詢。" : requiresGosOnlinePayment ? "付款後，客服會與你確認時段。" : "提交後，預約專員會與你確認時段。"}
              </p>
              {isEmbed && (
                <PublicLegalFooter
                  footerText={getLegalFooterText(legalProfile)}
                  links={getLegalFooterLinks(legalProfile)}
                />
              )}
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section
      data-launchhub-form-root
      className={`${className} box-border w-full max-w-full min-w-0 overflow-x-hidden [&_button]:box-border [&_button]:block [&_button]:min-h-[44px] [&_button]:max-w-full [&_input]:box-border [&_input]:block [&_input]:!h-[42px] [&_input]:!min-h-[42px] [&_input]:min-w-0 [&_input]:max-w-full [&_input]:!rounded-[12px] [&_input]:!px-3.5 [&_input]:!py-2 [&_input]:!text-base sm:[&_input]:!h-auto sm:[&_input]:!min-h-[44px] sm:[&_input]:!rounded-[14px] sm:[&_input]:!px-3.5 sm:[&_input]:!py-2.5 sm:[&_input]:!text-sm [&_select]:box-border [&_select]:block [&_select]:!h-[42px] [&_select]:!min-h-[42px] [&_select]:min-w-0 [&_select]:max-w-full [&_select]:truncate [&_select]:!rounded-[12px] [&_select]:!px-3.5 [&_select]:!py-2 [&_select]:!text-base sm:[&_select]:!h-auto sm:[&_select]:!min-h-[44px] sm:[&_select]:!rounded-[14px] sm:[&_select]:!px-3.5 sm:[&_select]:!py-2.5 sm:[&_select]:!text-sm [&_textarea]:box-border [&_textarea]:block [&_textarea]:min-w-0 [&_textarea]:max-w-full [&_textarea]:!rounded-[12px] [&_textarea]:!px-3.5 [&_textarea]:!py-2 [&_textarea]:!text-base sm:[&_textarea]:!rounded-[14px] sm:[&_textarea]:!px-3.5 sm:[&_textarea]:!py-2.5 sm:[&_textarea]:!text-sm ${
        isEmbed
          ? "w-full max-w-none px-2 py-1.5 sm:mx-auto sm:max-w-[min(34rem,calc(100vw-8px))] sm:px-2.5 sm:py-2.5"
          : ""
      }`}
      style={themeStyle}
    >
      <div className="box-border w-full max-w-full overflow-hidden rounded-none border-0 bg-transparent shadow-none sm:rounded-[22px] sm:border sm:border-[var(--public-border)] sm:bg-[var(--public-card)]">
        <div className="bg-transparent px-0 py-1.5 sm:bg-white sm:px-4 sm:py-4">
          <div className="flex min-w-0 items-center justify-between gap-2 sm:gap-4">
            <p className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--public-accent)] sm:text-[11px] sm:tracking-[0.14em]">
              {brand.name}
            </p>
            <span className="hidden rounded-full border border-[var(--public-border)] bg-white px-2.5 py-1 text-[11px] font-bold text-[var(--public-accent)] sm:inline-flex">
              WhatsApp 跟進
            </span>
          </div>
          <h2 className="mt-1.5 text-base font-bold text-[var(--public-heading)] sm:mt-2 sm:text-xl">
            預約療程體驗
          </h2>
          <p className="mt-1 text-xs leading-5 text-[var(--public-muted)] sm:text-[13px]">
            請填寫預約資料，{brand.name} 團隊會透過 WhatsApp 跟進確認。
          </p>
        </div>

        <div className="p-0 sm:p-4">
          {configMessage ? (
            <Notice tone="warning" title="表格暫時未能使用">
              <p>{configMessage}</p>
              <p className="mt-3 break-all rounded-2xl bg-white/80 px-4 py-3 font-mono text-xs font-semibold">
                {formToken}
              </p>
            </Notice>
          ) : state === "success" ? (
            <div className="grid gap-4">
              <Notice tone="success" title="已收到你的登記">
                <p>{message}</p>
                <p className="mt-3">
                  {brand.name} 團隊會透過 WhatsApp 聯絡你，確認療程及預約細節。
                </p>
                {redirectFallbackUrl && (
                  <p className="mt-4">
                    <a
                      href={redirectFallbackUrl}
                      target="_top"
                      className="inline-flex rounded-full bg-[var(--public-cta)] px-5 py-3 text-sm font-bold text-white"
                    >
                      前往確認頁
                    </a>
                  </p>
                )}
              </Notice>
              {process.env.NODE_ENV !== "production" && attributionDebug && (
                <AttributionDebugPanel debug={attributionDebug} />
              )}
            </div>
          ) : (
            <>
              <section className="box-border w-full max-w-full rounded-[12px] border border-[#f3e5ec] bg-white p-2.5 sm:rounded-[18px] sm:border-[var(--public-border)] sm:bg-[var(--public-soft-bg)] sm:p-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--public-accent)] sm:text-[11px] sm:tracking-[0.12em]">
                  已選療程
                </p>
                <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2 sm:mt-2 sm:gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-[var(--public-heading)] sm:text-[15px]">
                      {selectedTreatment?.name}
                    </p>
                    {selectedTreatment?.description && (
                      <p className="mt-0.5 line-clamp-1 text-xs leading-5 text-[var(--public-muted)] sm:text-[13px]">
                        {selectedTreatment.description}
                      </p>
                    )}
                  </div>
                  <p className="max-w-[40%] shrink-0 truncate rounded-full bg-[#fff8fc] px-2.5 py-1 text-xs font-bold text-[var(--public-cta)] sm:max-w-none sm:bg-white sm:px-3 sm:py-1.5 sm:text-[13px]">
                    {priceLabel(selectedPackage)}
                  </p>
                </div>
              </section>

              <div className="mt-2 hidden min-w-0 grid-cols-3 gap-1.5 sm:grid">
                {["WhatsApp 專人跟進", "清楚預約安排", "資料只作跟進"].map(
                  (item) => (
                    <p
                      key={item}
                      className="truncate rounded-full border border-[var(--public-border)] bg-white px-2.5 py-1 text-center text-[11px] font-bold text-[var(--public-accent)]"
                    >
                      {item}
                    </p>
                  )
                )}
              </div>

              <form onSubmit={submitForm} className="mt-3 w-full max-w-full overflow-x-hidden sm:mt-3.5">
                <fieldset disabled={previewMode} className="min-w-0 space-y-2.5 border-0 p-0 sm:space-y-3">
                <input
                  name="website"
                  aria-hidden="true"
                  autoComplete="off"
                  className="hidden"
                  tabIndex={-1}
                  value={formData.honeypot}
                  onChange={(event) => updateField("honeypot", event.target.value)}
                />

                <FormSection title="療程資料">
                  <Field label="療程">
                    <select
                      className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] bg-white px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                      value={formData.treatment_id}
                      onChange={(event) =>
                        updateField("treatment_id", event.target.value)
                      }
                    >
                      {treatments.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <Field label="套餐">
                    <select
                      className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] bg-white px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                      value={selectedPackage?.id || ""}
                      onChange={(event) =>
                        updateField("package_id", event.target.value)
                      }
                    >
                      {packageGroups.map(([groupName, items]) => (
                        <optgroup key={groupName} label={groupName}>
                          {items.map((item) => (
                            <option key={item.id} value={item.id}>
                              {packageOptionLabel(item)}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </Field>

                  {selectedPackage?.paymentRequired && (
                    <Field label="付款方式">
                      <select
                        className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] bg-white px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                        value={formData.payment_option}
                        onChange={(event) =>
                          updateField("payment_option", event.target.value)
                        }
                      >
                        <option value="booking_only">只預約，稍後確認</option>
                        <option value="pay_now">即時付款</option>
                      </select>
                    </Field>
                  )}
                </FormSection>

                <FormSection title="客人資料">
                  <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3">
                    <Field label="姓名">
                      <input
                        required
                        className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                        value={formData.customer_name}
                        onChange={(event) =>
                          updateField("customer_name", event.target.value)
                        }
                        placeholder="你的姓名"
                      />
                    </Field>
                    <Field label="電話 / WhatsApp">
                      <input
                        required
                        inputMode="tel"
                        className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                        value={formData.phone}
                        onChange={(event) => updateField("phone", event.target.value)}
                        placeholder="9123 4567"
                      />
                    </Field>
                  </div>

                  {emailField}
                </FormSection>

                <FormSection title="預約安排">
                  <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-3 sm:gap-3">
                    <Field label="分店">
                      {branches.length > 1 ? (
                        <select
                          required
                          className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] bg-white px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                          value={formData.branch_id}
                          onChange={(event) =>
                            updateField("branch_id", event.target.value)
                          }
                        >
                          <option value="">請選擇分店</option>
                          {branches.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="mt-1.5 truncate rounded-[12px] border border-[var(--public-border)] bg-white px-3.5 py-2.5 text-sm font-semibold text-[var(--public-heading)] sm:rounded-[14px]">
                          {branches[0]?.name || "分店稍後確認"}
                        </div>
                      )}
                    </Field>
                    <Field label="預約日期">
                      <MobileDateField
                        value={formData.appointment_date}
                        onChange={(value) =>
                          updateField("appointment_date", value)
                        }
                      />
                    </Field>
                    <Field label="預約時間">
                      <select
                        required
                        aria-label="預約時間"
                        className="mt-1.5 w-full rounded-2xl border border-[var(--public-border)] bg-white px-4 py-3 text-sm outline-none focus:border-[var(--public-cta)]"
                        value={formData.appointment_time}
                        onChange={(event) =>
                          updateField("appointment_time", event.target.value)
                        }
                      >
                        <option value="">請選擇時間</option>
                        {standardBookingTimes.map((time) => (
                          <option key={time} value={time}>
                            {time}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <p className="text-[11px] font-semibold leading-4 text-[var(--public-muted)] sm:text-xs sm:leading-5">
                    {bookingHoursNotice}
                  </p>
                </FormSection>

                <section className="box-border w-full max-w-full rounded-[12px] border border-[#f3e5ec] bg-white p-2.5 sm:rounded-[18px] sm:border-[var(--public-border)] sm:bg-[var(--public-soft-bg)] sm:p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--public-accent)] sm:text-[11px] sm:tracking-[0.12em]">
                    條款確認
                  </p>
                  <p className="mt-1.5 text-[11px] font-semibold leading-4 text-[var(--public-muted)] sm:text-xs sm:leading-5">
                    {LEGAL_CONSENT_HELPER_TEXT}
                  </p>
                  <label className="mt-2.5 flex items-start gap-2.5 text-[13px] font-semibold leading-5 text-[var(--public-heading)] sm:text-[13px] sm:leading-5">
                    <input
                      required
                      type="checkbox"
                      aria-label={LEGAL_CONSENT_TEXT}
                      checked={formData.legalConsentAccepted}
                      onChange={(event) => {
                        event.currentTarget.setCustomValidity("");
                        setFormData((current) => ({
                          ...current,
                          legalConsentAccepted: event.target.checked,
                        }));
                        if (event.target.checked && state === "error") {
                          setMessage("");
                          setState("idle");
                        }
                      }}
                      onInvalid={(event) => {
                        event.currentTarget.setCustomValidity(
                          LEGAL_CONSENT_REQUIRED_MESSAGE
                        );
                        setState("error");
                        setMessage(LEGAL_CONSENT_REQUIRED_MESSAGE);
                      }}
                      className="mt-1 h-4 w-4 shrink-0 rounded border-[var(--public-border)] text-[var(--public-cta)]"
                    />
                    <span>{LEGAL_CONSENT_TEXT}</span>
                  </label>
                </section>

                <button
                  disabled={previewMode || state === "loading"}
                  className="w-full rounded-[14px] bg-[var(--public-cta)] px-5 py-2.5 text-sm font-bold text-[var(--public-cta-text)] shadow-none transition hover:bg-[var(--public-cta-hover)] disabled:opacity-60 sm:rounded-full sm:py-3"
                >
                  {previewMode ? "預覽表格" : state === "loading" ? "正在提交..." : "提交預約資料"}
                </button>
                </fieldset>
              </form>

              {message && state === "error" && (
                <div className="mt-5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
                  {message}
                </div>
              )}

              <p className="mt-3 text-center text-[11px] leading-4 text-[var(--public-muted)] sm:text-xs sm:leading-5">
                資料只會用作預約、客戶服務及相關跟進用途。
              </p>
              {isEmbed && (
                <PublicLegalFooter
                  footerText={getLegalFooterText(legalProfile)}
                  links={getLegalFooterLinks(legalProfile)}
                />
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function AttributionDebugPanel({
  debug,
}: {
  debug: AttributionDebugResponse;
}) {
  const rows = [
    ["inline bootstrap present", String(debug.inline_bootstrap_present)],
    ["inline bootstrap has tracking", String(debug.inline_bootstrap_has_tracking)],
    ["locked session present", String(debug.locked_session_present)],
    ["locked session has tracking", String(debug.locked_session_has_tracking)],
    ["locked local present", String(debug.locked_local_present)],
    ["locked local has tracking", String(debug.locked_local_has_tracking)],
    ["proxy cookie present", String(debug.proxy_cookie_present)],
    ["server body present", String(debug.server_body_present)],
    ["server body has tracking", String(debug.server_body_has_tracking)],
    ["locked body present", String(debug.locked_body_present)],
    ["locked body has tracking", String(debug.locked_body_has_tracking)],
    ["proxy cookie parse ok", String(debug.proxy_cookie_parse_ok)],
    ["body has tracking", String(debug.body_has_tracking)],
    ["preserved body has tracking", String(debug.preserved_body_has_tracking)],
    ["proxy cookie has tracking", String(debug.proxy_cookie_has_tracking)],
    ["downgrade blocked", String(debug.downgrade_blocked)],
    ["final source used", debug.final_attribution_source_used],
    ["final utm_source", debug.final_utm_source || "-"],
    ["final utm_medium", debug.final_utm_medium || "-"],
    ["final utm_campaign", debug.final_utm_campaign || "-"],
    ["final utm_content", debug.final_utm_content || "-"],
    ["final campaign_id", debug.final_campaign_id || "-"],
    ["final adset_id", debug.final_adset_id || "-"],
    ["final ad_id", debug.final_ad_id || "-"],
    ["final placement", debug.final_placement || "-"],
    ["final meta_campaign_id", debug.final_meta_campaign_id || "-"],
    ["final meta_adset_id", debug.final_meta_adset_id || "-"],
    ["final meta_ad_id", debug.final_meta_ad_id || "-"],
    ["final fbclid", debug.final_fbclid || "-"],
    ["final tracking_status", debug.final_tracking_status || "-"],
    ["final audit_reason", debug.final_audit_reason || "-"],
    ["final current_page_url", debug.final_current_page_url || "-"],
  ];

  return (
    <section className="rounded-[24px] border border-[#f3c8dd] bg-white/95 p-4 text-left text-xs font-semibold leading-5 text-[#5a2348] shadow-sm">
      <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#d85ba3]">
        Attribution Debug
      </p>
      <dl className="mt-3 grid gap-2">
        {rows.map(([label, value]) => (
          <div key={label} className="grid gap-1">
            <dt className="text-[10px] uppercase tracking-[0.12em] text-[#8d6a82]">
              {label}
            </dt>
            <dd className="break-all rounded-2xl bg-[#fff8fc] px-3 py-2 font-mono text-[11px] text-[#5a2348]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Notice({
  tone,
  title,
  children,
}: {
  tone: "warning" | "success";
  title: string;
  children: ReactNode;
}) {
  const classes =
    tone === "success"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : "border-amber-200 bg-amber-50 text-amber-800";

  return (
    <section className={`box-border w-full max-w-full rounded-[14px] border p-3 text-center sm:rounded-[26px] sm:p-6 ${classes}`}>
      <h2 className="text-base font-bold sm:text-2xl">{title}</h2>
      <div className="mt-2 text-[13px] font-semibold leading-5 sm:mt-3 sm:text-sm sm:leading-6">{children}</div>
    </section>
  );
}

function FormLoadingSkeleton({ brandName = "Marketing OS" }: { brandName?: string }) {
  return (
    <section className="box-border w-full max-w-full rounded-[14px] border border-[#f3e5ec] bg-white p-3 text-left sm:rounded-[22px] sm:p-4">
      <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#d85ba3]">
        {brandName}
      </p>
      <h2 className="mt-2 text-base font-bold text-[#5a2348]">
        表格載入中...
      </h2>
      <p className="mt-1 text-xs font-semibold leading-5 text-[#8d6a82]">
        請稍候，正在載入登記表格。
      </p>
      <div className="mt-3 grid gap-2">
        {[0, 1, 2].map((item) => (
          <div
            key={item}
            className="h-9 animate-pulse rounded-[12px] bg-[#f8edf4]"
          />
        ))}
      </div>
    </section>
  );
}

function GosDateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const calendarId = useId();
  const calendarLabelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const displayValue = formatSelectedDate(value);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const selectDay = (nextValue: string) => {
    onChange(nextValue);
    setIsOpen(false);
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  };

  return (
    <div ref={containerRef} className="mt-1.5 min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={calendarId}
        className="flex h-12 min-h-12 w-full items-center justify-between rounded-[13px] border border-[var(--public-border)] bg-white px-3.5 text-left text-base font-semibold text-[var(--public-heading)] outline-none transition hover:border-[var(--public-accent)] focus-visible:border-[var(--public-accent)] focus-visible:ring-3 focus-visible:ring-[var(--public-accent-soft)] sm:text-sm"
        onClick={() => setIsOpen((current) => !current)}
      >
        <span className={displayValue ? "" : "text-[var(--public-muted)]"}>
          {displayValue || `選擇${label}`}
        </span>
        <span aria-hidden="true" className="text-[var(--public-accent)]">
          {isOpen ? "收起" : "日曆"}
        </span>
      </button>

      {isOpen && (
        <div
          id={calendarId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={calendarLabelId}
          className="mt-2 rounded-[16px] border border-[var(--public-border)] bg-white p-3 shadow-[0_16px_38px_rgba(103,57,32,0.12)]"
        >
          <p
            id={calendarLabelId}
            className="mb-1 text-center text-xs font-bold text-[var(--public-heading)]"
          >
            選擇{label}
          </p>
          <GosBookingCalendar value={value} onSelect={selectDay} />
        </div>
      )}
    </div>
  );
}

function GosTimeField({
  label,
  dateLabel,
  value,
  times,
  onChange,
}: {
  label: string;
  dateLabel: string;
  value: string;
  times: string[];
  onChange: (value: string) => void;
}) {
  const hintId = useId();
  const displayedTimes = [...new Set(["11:00", "11:30", ...times])].sort();

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-describedby={hintId}
      className="mt-1.5 grid grid-cols-4 gap-1.5 rounded-[13px] border border-[var(--public-border)] bg-white p-2"
    >
      <p id={hintId} className="col-span-full text-xs font-medium text-[var(--public-muted)]">
        星期六、日及香港公眾假期可選 11:00 或 11:30，請先揀{dateLabel}。
      </p>
      {displayedTimes.map((time) => {
        const isSelected = time === value;
        return (
          <button
            key={time}
            type="button"
            role="radio"
            aria-checked={isSelected}
            disabled={!times.includes(time)}
            className={`disabled:cursor-not-allowed disabled:opacity-50 min-h-10 rounded-[10px] border px-1.5 py-2 text-sm font-bold outline-none transition focus-visible:ring-3 focus-visible:ring-[var(--public-accent-soft)] ${
              isSelected
                ? "border-[var(--public-cta)] bg-[var(--public-cta)] text-[var(--public-cta-text)] shadow-sm"
                : "border-[var(--public-border)] bg-[var(--public-soft-bg)] text-[var(--public-heading)] hover:border-[var(--public-accent)]"
            }`}
            onClick={() => onChange(time)}
          >
            {time}
          </button>
        );
      })}
    </div>
  );
}

function MobileDateField({
  compact = false,
  value,
  onChange,
}: {
  compact?: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const displayValue = formatSelectedDate(value);

  return (
    <div className="relative mt-1.5 min-w-0">
      <div
        className={`pointer-events-none flex w-full items-center justify-between border border-[var(--public-border)] bg-white px-3.5 py-2 text-base font-semibold text-[var(--public-heading)] sm:text-sm ${
          compact
            ? "h-12 min-h-12 rounded-[13px]"
            : "h-[42px] min-h-[42px] rounded-[12px] sm:h-11 sm:min-h-11 sm:rounded-[14px]"
        }`}
      >
        <span className={displayValue ? "" : "text-[var(--public-muted)]"}>
          {displayValue || "選擇預約日期"}
        </span>
        <span aria-hidden="true" className="text-[var(--public-accent)]">
          日曆
        </span>
      </div>
      <input
        required
        type="date"
        aria-label="預約日期"
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="box-border w-full max-w-full min-w-0 rounded-[12px] border border-[#f3e5ec] bg-white p-2.5 sm:rounded-[18px] sm:border-[var(--public-border)] sm:bg-white sm:p-3">
      <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--public-accent)] sm:mb-2.5 sm:text-[11px] sm:tracking-[0.12em]">
        {title}
      </p>
      <div className="min-w-0 space-y-2.5 sm:space-y-3">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 text-[13px] font-semibold text-[var(--public-heading)] sm:text-[13px] sm:font-bold">
      {label}
      {children}
    </label>
  );
}

function PublicLegalFooter({
  footerText,
  links,
}: {
  footerText: string;
  links: Array<{ label: string; href: string }>;
}) {
  return (
    <footer className="mt-3 border-t border-[var(--public-border)] pt-2.5 text-center text-[10px] font-semibold leading-4 text-[var(--public-muted)] sm:mt-4 sm:pt-3 sm:text-[11px] sm:leading-5">
      <p>{footerText}</p>
      <p className="mt-1">{IMAGE_REFERENCE_FOOTER_NOTE}</p>
      <nav className="mt-1.5 flex flex-wrap justify-center gap-x-3 gap-y-1">
        {links.map((link) => (
          <a
            key={`${link.label}:${link.href}`}
            className="underline underline-offset-4"
            href={link.href}
            target={link.href.startsWith("http") ? "_blank" : undefined}
            rel={link.href.startsWith("http") ? "noreferrer" : undefined}
          >
            {link.label}
          </a>
        ))}
      </nav>
    </footer>
  );
}
