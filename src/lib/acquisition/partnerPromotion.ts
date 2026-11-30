/** A promotion is a dedicated capture identity, not a coupon or editable UTM. */
export const PARTNER_TOKEN_PREFIX = "gos-partner-registry-v1-";
export const PARTNER_MEDIA_BUCKET = "partner-promotion-assets";
export const PARTNER_BANNER_MAX_BYTES = 700_000;
export const partnerKinds = ["guest", "koc", "kol"] as const;
export type PartnerKind = typeof partnerKinds[number];
export type PartnerIdentity = {
  version: 1; promotionId: string; partnerId: string; kind: PartnerKind;
  displayName: string; showPartnerName: boolean; templatePageId: string | null;
};
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isPartnerId = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);
export const isPartnerKind = (value: unknown): value is PartnerKind => partnerKinds.some(kind => kind === value);
export function isPartnerToken(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(PARTNER_TOKEN_PREFIX);
}
export function partnerTokenBase(kind: PartnerKind) { return PARTNER_TOKEN_PREFIX + kind; }
export function parsePartnerToken(value: unknown): { kind: PartnerKind; promotionId: string } | null {
  if (typeof value !== "string") return null;
  const m = /^gos-partner-registry-v1-(guest|koc|kol)-([0-9a-f]{32})$/.exec(value);
  if (!m || !isPartnerKind(m[1])) return null;
  const x = m[2];
  return { kind: m[1], promotionId: [x.slice(0,8),x.slice(8,12),x.slice(12,16),x.slice(16,20),x.slice(20)].join("-") };
}
export function readPartnerIdentity(value: unknown): PartnerIdentity | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 || !isPartnerId(v.promotionId) || !isPartnerId(v.partnerId) || !isPartnerKind(v.kind)
    || typeof v.displayName !== "string" || !v.displayName.trim() || v.displayName.length > 100
    || /[\r\n\t]/.test(v.displayName) || typeof v.showPartnerName !== "boolean"
    || !(v.templatePageId === null || isPartnerId(v.templatePageId))) return null;
  return { version: 1, promotionId: v.promotionId, partnerId: v.partnerId, kind: v.kind,
    displayName: v.displayName, showPartnerName: v.showPartnerName, templatePageId: v.templatePageId };
}
/** Reserved for a server-verified form. An ordinary UTM cannot mint a referral. */
export function usesPartnerCampaignNamespace(label: string) { return /^GOSPARTNER-/i.test(label.trim()); }
export function sheetPartnerKind(label: string): PartnerKind | null {
  const kind = /^GOSPARTNER-[0-9a-f]{32} · (GUEST|KOC|KOL) · .+$/.exec(label)?.[1]?.toLowerCase();
  return isPartnerKind(kind) ? kind : null;
}
export function partnerCampaignMarker(promotionId: string) { return "GOSPARTNER-" + promotionId.replace(/-/g, ""); }
export function partnerCampaignLabel(identity: PartnerIdentity) {
  return partnerCampaignMarker(identity.promotionId) + " · " + identity.kind.toUpperCase() + " · " + identity.displayName;
}
export function matchesPartnerCampaign(label: string, promotionId: string) {
  const marker = partnerCampaignMarker(promotionId);
  return label === marker || label.startsWith(marker + " · ");
}
export function isPartnerPageReferrer(value: string | null, slug: string, allowedDomains: unknown) {
  if (!value || !Array.isArray(allowedDomains)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      && allowedDomains.some(domain => { try { return new URL(String(domain)).origin === url.origin; } catch { return false; } })
      && url.pathname.replace(/\/$/, "") === "/lp/" + slug;
  } catch { return false; }
}
export function partnerMediaPath(promotionId: string, filename: string) {
  return "/lp/partner-media/" + promotionId + "/" + filename;
}
export function isPartnerMediaPath(value: unknown): value is string {
  return typeof value === "string" && /^\/lp\/partner-media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{64}\.(jpg|png|webp)$/.test(value);
}
export function bannerFileType(bytes: Uint8Array): { extension: string; mime: string } | null {
  if (bytes.length < 12 || bytes.length > PARTNER_BANNER_MAX_BYTES) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { extension: "jpg", mime: "image/jpeg" };
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return { extension: "png", mime: "image/png" };
  if (String.fromCharCode(...bytes.slice(0,4)) === "RIFF" && String.fromCharCode(...bytes.slice(8,12)) === "WEBP") return { extension: "webp", mime: "image/webp" };
  return null;
}
