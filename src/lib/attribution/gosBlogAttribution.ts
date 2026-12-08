import type { TouchPayload } from "./types";

const gosWebsite = new URL("https://www.gosbeauty.com");

export type GosBlogAttribution = {
  blog_entry_path: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  campaign_id?: string;
  ad_id?: string;
};

function gosPage(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.origin === gosWebsite.origin && !url.username && !url.password) return url;
  } catch {
    return null;
  }
  return null;
}

export function getGosBlogEntryUrl(path: unknown) {
  if (typeof path !== "string" || path.length > 900) return null;
  const article = path.match(/^\/(post|blog)\/([^/?#\\]+)\/?$/);
  if (!article) return null;
  try {
    const slug = decodeURIComponent(article[2]);
    if (!/^[\p{L}\p{M}\p{N}_~.\u0020-]{1,240}$/u.test(slug) || slug === "." || slug === "..") return null;
    return new URL(`/${article[1]}/${encodeURIComponent(slug)}`, gosWebsite).href;
  } catch {
    return null;
  }
}

function analyticsLabel(value: unknown) {
  if (typeof value !== "string") return undefined;
  const label = value.trim();
  return label && label.length <= 200 && !/[@?&#<>\x00-\x1F]/.test(label) ? label : undefined;
}

function adKey(value: unknown) {
  const label = analyticsLabel(value);
  return label && /^[a-zA-Z0-9_.:-]{1,120}$/.test(label) ? label : undefined;
}

export function captureGosBlogAttribution(touch: TouchPayload): GosBlogAttribution | null {
  const pages = [touch.parent_url, touch.current_page_url, touch.page_url].map(gosPage);
  if (!pages.some(Boolean)) return null;

  const urlMarker = pages
    .map((page) => getGosBlogEntryUrl(page?.searchParams.get("blog_entry_path")))
    .find(Boolean);
  const explicitMarker = getGosBlogEntryUrl(touch.blog_entry_path);
  if (urlMarker && explicitMarker && urlMarker !== explicitMarker) return null;
  const entry = urlMarker || explicitMarker;
  if (!entry) return null;

  const content = analyticsLabel(touch.utm_content);
  const source = analyticsLabel(touch.utm_source);
  const metaSource = /^(?:meta|fb|ig|th|facebook|instagram|threads)$/i.test(source || "");
  return {
    blog_entry_path: new URL(entry).pathname,
    utm_source: source,
    utm_medium: analyticsLabel(touch.utm_medium),
    utm_campaign: analyticsLabel(touch.utm_campaign),
    utm_content: content,
    campaign_id: adKey(touch.campaign_id || touch.meta_campaign_id || touch.utm_id),
    ad_id: adKey(touch.ad_id || touch.meta_ad_id || (metaSource && /^\d{8,}$/.test(content || "") ? content : null)),
  };
}

export function attachGosBlogToThankYou(
  redirect: string | null,
  blog: GosBlogAttribution | null | undefined,
) {
  if (!redirect || !blog) return redirect;
  const url = gosPage(redirect);
  const entry = getGosBlogEntryUrl(blog.blog_entry_path);
  if (!url || url.pathname.replace(/\/$/, "") !== "/thank-you" || !entry) return redirect;
  url.searchParams.set("blog_entry_path", new URL(entry).pathname);

  const fields = {
    blog_utm_source: blog.utm_source,
    blog_utm_medium: blog.utm_medium,
    blog_utm_campaign: blog.utm_campaign,
    blog_utm_content: blog.utm_content,
    blog_campaign_id: blog.campaign_id,
    blog_ad_id: blog.ad_id,
  };
  for (const [key, value] of Object.entries(fields)) {
    const label = analyticsLabel(value);
    if (label) url.searchParams.set(key, label);
  }
  return url.href;
}
