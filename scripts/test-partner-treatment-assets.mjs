import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import sharp from "sharp";
import ts from "typescript";
import { bucket, ensurePartnerBucket } from "./partner-media-bucket.mjs";
const require = createRequire(import.meta.url);
function load(path, mocks = {}) {
  const loaded = { exports: {} };
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }}).outputText;
  new Function("require", "module", "exports", js)(name => mocks[name] ?? require(name), loaded, loaded.exports);
  return loaded.exports;
}
const library = load("src/lib/acquisition/gosTreatmentLibrary.ts");
const standard = library.gosOfficialTreatmentSections("gos-beauty", "strawberry-hydrating");
assert.deepEqual(standard.map(s => s.type), ["steps", "faq"]);
assert.equal(standard[0].items.length, 4);
assert.ok(standard[0].items.every(s => s.imageUrl.startsWith("https://static.wixstatic.com/media/")));
assert.deepEqual(library.gosOfficialTreatmentSections("ineffable", "strawberry-hydrating"), []);
assert.deepEqual(library.gosOfficialTreatmentSections("gos-beauty", "general-treatment-enquiry"), []);
assert.deepEqual(library.gosOfficialTreatmentSections("gos-beauty", "__proto__"), []);
const stale = structuredClone(standard);
stale[1].items[0].body = "HK$888";
assert.throws(() => library.designatedTreatmentSections(stale, []), /價錢/);
const legacy = library.designatedTreatmentSections([], [{ question: "點安排？", answer: "先確認時段。" }]);
assert.equal(legacy[0].type, "faq");
const chart = structuredClone(standard[0]);
chart.items[0].ctaText = "old partner";
chart.items[0].ctaUrl = "https://example.test";
assert.equal(library.designatedTreatmentSections([chart], [])[0].items[0].ctaUrl, "");
let settings = null, writes = 0;
const admin = {
  async getBucket() { return settings ? { data: settings } : { error: { message: "Bucket not found" } }; },
  async createBucket(id, options) { writes++; settings = { id, public: options.public, file_size_limit: options.fileSizeLimit, allowed_mime_types: options.allowedMimeTypes }; return {}; },
  async updateBucket(id, options) { return this.createBucket(id, options); },
};
assert.equal(await ensurePartnerBucket(admin), "missing");
assert.equal(writes, 0);
assert.equal(await ensurePartnerBucket(admin, true), "ready");
assert.equal(await ensurePartnerBucket(admin, true), "ready");
assert.equal(writes, 1);
settings.public = true;
assert.equal(await ensurePartnerBucket(admin), "settings differ");
await ensurePartnerBucket(admin, true);
assert.equal(settings.public, false);

const identityTools = load("src/lib/acquisition/partnerPromotion.ts");
const brand = "10000000-0000-4000-8000-000000000000", id = "20000000-0000-4000-8000-000000000000";
const formId = "30000000-0000-4000-8000-000000000000", pageId = "40000000-0000-4000-8000-000000000000";
const identity = {version:1, promotionId:id, partnerId:id, kind:"koc", displayName:"Fixture", showPartnerName:true, templatePageId:null};
const blobs = new Map(), order = [];
let accepted, rpcFailure = false, uploadFailure = false, pageStatus = "draft", publishedBrand = brand;
const storage = {
  getBucket: () => admin.getBucket(bucket),
  from() { return {
    async upload(path, bytes, options) { order.push("upload"); assert.equal(options.upsert, false);
      if (uploadFailure || blobs.has(path)) return {error: new Error("busy or duplicate")};
      blobs.set(path, new Blob([bytes])); return {error:null}; },
    async download(path) { return blobs.has(path) ? { data:blobs.get(path) } : {error:new Error("missing")}; },
  }; },
};
const backend = { storage, from() { const query = {select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{id:pageId,brand_id:brand,form_id:formId,status:pageStatus}})};return query; },
  async rpc(_name, args) { order.push("receipt");
    if (rpcFailure) return { error: new Error("rpc failed") };
    const input = args.p_payload;
    accepted = {page:{id:pageId,brand_id:brand,form_id:formId,...input.page},form:{id:formId,brand_id:brand,public_form_token:identityTools.partnerTokenBase("koc")+"-"+id.replaceAll("-","")}};
    return {data:accepted}; }
};
const store = load("src/lib/data/partnerPromotionStore.ts", {
  "server-only":{}, "@/lib/supabase/admin":{createSupabaseAdminClient:()=>backend},
  "@/lib/acquisition/gosTreatmentLibrary":library, "@/lib/acquisition/partnerPromotion":identityTools,
  "@/lib/acquisition/gosPartnerBrand":{gosPartnerTemplate:"gos-partner-offer-v1"},
  "@/lib/data/formManagement":{prepareManagedFormPayload:async()=>({ok:true,payload:{}})},
  "@/lib/data/landingPageStore":{getLandingPageEditorState:async()=>({canPersist:true,page:{formId,brandId:brand,...accepted.page.image_assets_json}}),getPublishedLandingPageBySlug:async()=>({formId,brandId:publishedBrand,...accepted.page.image_assets_json})},
  "@/lib/data/landingPages":{},
});
const config = {
  brands:[{id:brand,slug:"gos-beauty"}], treatments:[{id:"trial",brandId:brand,slug:"strawberry-hydrating",name:"Trial",status:"active"}],
  packages:[{id:"offer",treatmentId:"trial",status:"active"}], branches:[{id:"location",brandId:brand,status:"active"}],
};
const bytes = await sharp({create:{width:4,height:3,channels:3,background:"white"}}).webp().toBuffer();
const banner = new File([bytes], "banner.webp", {type:"image/webp"});
const input = {config,identity,brandId:brand,treatmentId:"trial",branchId:"location",packageIds:["offer"],officialTemplate:true,banner};
await assert.rejects(store.createPartnerPromotionDraft({...input,banner:new File([bytes.subarray(0,18)],"truncated.webp",{type:"image/webp"})}), /圖片/);
assert.deepEqual(order, []);
rpcFailure = true;
await assert.rejects(store.createPartnerPromotionDraft(input), /未能確認/);
assert.deepEqual(order, ["receipt"]);
rpcFailure = false; uploadFailure = true;
await assert.rejects(store.createPartnerPromotionDraft(input), /草稿已儲存/);
assert.deepEqual(order, ["receipt","receipt","upload"]);
const record = store.parsePartnerReceipt(id, accepted), path = accepted.page.image_assets_json.heroImageUrl;
assert.equal(await store.partnerBannerIsAvailable(brand,id,path), false);
uploadFailure = false;
await store.restorePartnerDraftBanner(record,banner);
await store.restorePartnerDraftBanner(record,banner);
assert.equal(blobs.size,1);
assert.equal(await store.partnerBannerIsAvailable(brand,id,path),true);
assert.equal(await store.partnerBannerIsAvailable(brand,brand,path),false);
assert.equal(accepted.page.content_json.contentSections[0].items.length,4);
assert.equal(await store.canReadPartnerMedia(record,path,false),false);
assert.equal(await store.canReadPartnerMedia(record,path,true),true);
pageStatus = "published";
assert.equal(await store.canReadPartnerMedia(record,path,false),true);
publishedBrand = id;
assert.equal(await store.canReadPartnerMedia(record,path,false),false);
pageStatus = "archived";
assert.equal(await store.canReadPartnerMedia(record,path,true),false);
await assert.rejects(store.restorePartnerDraftBanner(record,banner),/可編輯/);
pageStatus = "draft"; settings.public = true;
await assert.rejects(store.restorePartnerDraftBanner(record,banner),/私人圖片/);
console.log("Partner treatment library, private bucket, image decoding, receipt ordering, idempotent retries and editor recovery passed.");


// Exercise the real draft media HTTP handler with both permitted identities.
// No production session, database, network or Storage writes.
const hash = require("node:crypto").createHash("sha256").update(bytes).digest("hex");
const filename = hash + ".webp";
let mediaAllowedBrand = brand, mediaPermission = true, mediaPublic = false, mediaDraft = true, mediaDownloads = 0;
const media = load("src/app/lp/partner-media/[requestId]/[filename]/route.ts", {
  "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({ storage: { from: () => ({
    download: async () => { mediaDownloads++; return { data: new Blob([bytes]) }; },
  }) } }) },
  "@/lib/data/partnerPromotionStore": { readPartnerRecord: async () => record,
    canReadPartnerMedia: async (_record, _path, allowDraft) => allowDraft ? mediaDraft : mediaPublic },
  "@/lib/acquisition/partnerPromotion": identityTools,
  "@/lib/security/internalAccessServer": { requireModuleAccess: async () => ({
    allowed: mediaPermission, access: { source: "shared_password", accessLevel: "master", accountScope: "customer", workspaceSlug: "alyssa" },
  }) },
  "@/lib/security/gosAffiliateAccess": { getGosAffiliateBrandId: async () => mediaAllowedBrand },
});
const mediaRequest = () => media.GET(new Request("https://app.example.test/lp/partner-media/" + id + "/" + filename), {params:Promise.resolve({requestId:id,filename})});
assert.equal((await mediaRequest()).status,200, "Authorized legacy Master can preview its draft image");
mediaAllowedBrand = null;
assert.equal((await mediaRequest()).status,404, "Unqualified shared password cannot read private banner");
mediaAllowedBrand = id;
assert.equal((await mediaRequest()).status,404, "Foreign brand cannot read private banner");
mediaAllowedBrand = brand; mediaPermission = false;
assert.equal((await mediaRequest()).status,404, "Missing module permission cannot read private banner");
assert.equal(mediaDownloads,1);
mediaPublic = true;
assert.equal((await mediaRequest()).status,200, "Published images remain publicly accessible without internal authority");
mediaPublic = false; mediaPermission = true; mediaDraft = false;
assert.equal((await mediaRequest()).status,404, "Archived/unavailable draft remains inaccessible");
assert.equal(mediaDownloads,2);
console.log("PASS: real partner media HTTP handler allows verified scoped private preview and preserves public published images.");

// Actual server action boundaries: both creation and recovery use the shared
// authorization decision; only an authorized owner can reach the store.
let actionIdentity = { source:"shared_password",accessLevel:"master",accountScope:"customer",workspaceSlug:"alyssa" };
let actionBrand = brand, created = 0, restored = 0, configReads = 0;
const actions = load("src/app/campaigns/partners/actions.ts", {
  "next/cache": { revalidatePath() {}, revalidateTag() {} },
  "next/navigation": { redirect(url) { throw new Error("redirect:" + url); } },
  "@/lib/data/configuration": { getAcquisitionConfigurationData: async () => {configReads++; return {available:true,source:"supabase",config:{brands:[{id:brand,slug:"gos-beauty"}],forms:[]}};} },
  "@/lib/data/partnerPromotionStore": {
    createPartnerPromotionDraft: async (value) => {assert.equal(value.brandId,brand);created++;return {record};},
    listPartnerRecords: async () => [], PartnerBannerPendingError: store.PartnerBannerPendingError,
    readPartnerRecord: async () => record, restorePartnerDraftBanner: async () => {restored++;},
  },
  "@/lib/acquisition/partnerPromotion": identityTools,
  "@/lib/data/publicFormConfig": {PUBLIC_FORM_CONFIG_CACHE_TAG:"synthetic"},
  "@/lib/security/gosAffiliateAccess": {getGosAffiliateBrandId:async () => actionBrand},
  "@/lib/security/internalAccessServer": {
    verifyCurrentInternalAccess: async () => ({ok:true,access:actionIdentity}),
    requireModuleAccess: async () => ({allowed:true,access:actionIdentity}),
    canAccessInternalBrand: (_access, value) => value === brand,
  },
});
const data = new FormData();
for(const [key,value] of Object.entries({requestId:id,kind:"koc",displayName:"Fixture",templatePageId:"official",treatmentId:"trial",packageIds:"offer",branchId:"location",promotionId:id})) data.set(key,value);
data.set("banner",banner);
await assert.rejects(actions.createPartnerPromotionAction({error:null},data),/redirect:\/landing-pages\//);
assert.equal(created,1);
assert.match((await actions.restorePartnerBannerAction({message:""},data)).message,/已儲存/);
assert.equal(restored,1);
actionBrand=null;actionIdentity={...actionIdentity,accessLevel:"admin"};
assert.match((await actions.createPartnerPromotionAction({error:null},data)).error,/未獲授權/);
assert.match((await actions.restorePartnerBannerAction({message:""},data)).message,/未獲授權/);
assert.equal(created,1);assert.equal(restored,1);assert.equal(configReads,1);
console.log("PASS: actual Affiliate creation and banner recovery permit legacy Master, deny standard shared password before any writes.");
