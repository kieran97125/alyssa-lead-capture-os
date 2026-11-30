import { createHash } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { canReadPartnerMedia, readPartnerRecord } from "@/lib/data/partnerPromotionStore";
import { PARTNER_MEDIA_BUCKET, bannerFileType, isPartnerMediaPath, partnerMediaPath } from "@/lib/acquisition/partnerPromotion";
import { requireModuleAccess } from "@/lib/security/internalAccessServer";
import { getGosAffiliateBrandId } from "@/lib/security/gosAffiliateAccess";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(_request: Request, { params }: { params: Promise<{requestId: string; filename: string}> }) {
  const { requestId, filename } = await params;
  const path = partnerMediaPath(requestId, filename);
  if (!isPartnerMediaPath(path)) return new Response(null, { status: 404 });
  try {
    const record = await readPartnerRecord(requestId);
    if (!record) return new Response(null, { status: 404 });
    let readable = await canReadPartnerMedia(record, path, false);
    if (!readable) {
      const access = await requireModuleAccess("landing_pages");
      readable = access.allowed && (await getGosAffiliateBrandId(access.access)) === record.brandId
        && await canReadPartnerMedia(record, path, true);
    }
    if (!readable) return new Response(null, { status: 404 });
    const result = await createSupabaseAdminClient().storage.from(PARTNER_MEDIA_BUCKET).download([record.brandId, requestId, filename].join("/"));
    if (result.error || !result.data) return new Response(null, { status: 404 });
    const bytes = new Uint8Array(await result.data.arrayBuffer());
    const type = bannerFileType(bytes);
    if (!type || filename !== createHash("sha256").update(bytes).digest("hex") + "." + type.extension) return new Response(null, { status: 404 });
    return new Response(bytes, { headers: { "Content-Type": type.mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch { return new Response(null, { status: 404 }); }
}
