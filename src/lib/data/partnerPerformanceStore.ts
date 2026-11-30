import "server-only";
import { z } from "zod";
import { reconcilePartnerPerformance, type PartnerDelivery, type ReportingPartner } from "@/lib/acquisition/partnerPerformance";
import { normalizeLeadDashboardFilters } from "@/lib/marketing/leadDashboardFilters";
import { readPublishedLeadDashboardSnapshot } from "@/lib/marketing/leadDashboardSnapshotStore";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const deliverySchema = z.object({ id: z.uuid(), status: z.string(), last_error_code: z.string().nullable(),
  phone: z.string(), day: z.iso.date(), campaign: z.string(), lead: z.object({ form_id: z.uuid() }) });

/** Caller must have both dashboard access and the GOS brand grant. Only aggregates leave the server. */
export async function readPartnerPerformance(brandId: string, records: ReportingPartner[]) {
  if (records.some(record => record.brandId !== brandId)) throw new Error("partner_reporting_scope_mismatch");
  const client = createSupabaseAdminClient();
  const [source, brands] = await Promise.all([
    client.from("marketing_data_sources").select("id,configuration").eq("provider_key", "google_sheets")
      .eq("configuration->>sourceProfile", "alyssa_workspace_lead_funnel").neq("status", "paused").maybeSingle(),
    client.from("brands").select("id,name,slug").order("name"),
  ]);
  if (source.error || !source.data || brands.error || !brands.data) throw new Error("partner_snapshot_unavailable");
  const snapshot = await readPublishedLeadDashboardSnapshot({ dataSourceId: source.data.id, configuration: source.data.configuration, brands: brands.data });
  const deliveries: PartnerDelivery[] = [];
  const asOf = new Date().toISOString();
  for (let i = 0; i < records.length; i += 50) {
    const formIds = records.slice(i, i + 50).map(r => r.formId);
    let cursor: string | undefined;
    for (;;) {
      let query = client.from("public_lead_delivery_outbox")
        .select("id,status,last_error_code,phone:payload_json->>phone,day:payload_json->>createdAt,campaign:payload_json->>campaignAd,lead:leads!inner(form_id)")
        .eq("brand_id", brandId).in("lead.form_id", formIds).lte("created_at", asOf).order("id").limit(500);
      if (cursor) query = query.gt("id", cursor);
      const result = await query;
      const parsed = deliverySchema.array().safeParse(result.data);
      if (result.error || !parsed.success) throw new Error("partner_deliveries_unavailable");
      for (const row of parsed.data) deliveries.push({ formId: row.lead.form_id, phone: row.phone, day: row.day, campaign: row.campaign, status: row.status, errorCode: row.last_error_code });
      if (parsed.data.length < 500) break;
      cursor = parsed.data.at(-1)!.id;
    }
  }
  const { startDate, endDate } = normalizeLeadDashboardFilters({});
  return { loadedAt: snapshot.loadedAt, startDate, endDate, totals: reconcilePartnerPerformance(records, deliveries, snapshot.groups, startDate, endDate) };
}
