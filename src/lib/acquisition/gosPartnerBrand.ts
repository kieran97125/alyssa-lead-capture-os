import type { Metadata } from "next";

export const gosPartnerTemplate = "gos-partner-offer-v1";
export const gosBrandName = "GOS Beauty";
export const gosBrandLogo = "/report-assets/brands/gos-beauty.png";
export const gosBrandIcon = "/gos-beauty/registration-icon.png";
export const gosWebsite = "https://www.gosbeauty.com";
export const gosSharedRegistrationOrigin = "https://go.beautytrialhk.com";

/** Accept only an explicitly configured GOS subdomain or the existing shared registration origin. */
export function getGosPartnerOrigin(value = process.env.GOS_PARTNER_PUBLIC_ORIGIN): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        url.pathname !== "/" || url.search || url.hash ||
        (url.origin !== gosSharedRegistrationOrigin && (!url.hostname.endsWith(".gosbeauty.com") || url.hostname === "www.gosbeauty.com"))) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function getGosPartnerUrl(slug: string) {
  const origin = getGosPartnerOrigin();
  return origin ? origin + "/lp/" + encodeURIComponent(slug) : null;
}

export function gosPartnerMetadata(title: string, description: string, canonical?: string | null, bannerPath?: string): Metadata {
  return {
    title: { absolute: title },
    description,
    applicationName: gosBrandName,
    appleWebApp: { title: gosBrandName },
    manifest: null,
    icons: { icon: gosBrandIcon, apple: gosBrandIcon },
    ...(canonical ? {
      alternates: { canonical },
      openGraph: {
        type: "website", title, description, siteName: gosBrandName, url: canonical, locale: "zh_HK",
        images: [{ url: new URL(bannerPath || gosBrandLogo, canonical).href, alt: title }],
      },
    } : {}),
  };
}
