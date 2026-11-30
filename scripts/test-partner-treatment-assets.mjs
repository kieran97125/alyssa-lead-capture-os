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
