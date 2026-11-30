// Storage owns its catalogue. Use its supported API instead of mutating storage.* with SQL.
import { createClient } from "@supabase/supabase-js";
import { pathToFileURL } from "node:url";

export const bucket = "partner-promotion-assets";
const mimeTypes = ["image/jpeg", "image/png", "image/webp"];
const options = { public: false, fileSizeLimit: 700000, allowedMimeTypes: mimeTypes };
function matches(data) {
  return data?.id === bucket && data.public === false && Number(data.file_size_limit) === options.fileSizeLimit
    && [...(data.allowed_mime_types ?? [])].sort().join() === mimeTypes.join();
}

export async function ensurePartnerBucket(storage, apply = false) {
  let { data, error } = await storage.getBucket(bucket);
  if (error && !(/bucket.?not.?found/i.test(error.message) || error.statusCode === "404" || error.status === 404)) {
    throw new Error("Bucket state unavailable.");
  }
  if (matches(data)) return "ready";
  if (!apply) return data ? "settings differ" : "missing";
  const result = data ? await storage.updateBucket(bucket, options) : await storage.createBucket(bucket, options);
  // Another process may have provisioned the same bucket concurrently.
  ({ data, error } = await storage.getBucket(bucket));
  if (error || !matches(data)) throw new Error(result.error ? "Bucket provisioning failed." : "Bucket readback differs from requested settings.");
  return "ready";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Set the project's Supabase URL and service-role key.");
  const apply = args[0] === "--apply";
  if (args.length && !(apply && args.length === 2 && args[1] === new URL(url).origin)) {
    throw new Error("Use no arguments for a read-only check, or --apply followed by the exact target origin.");
  }
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const result = await ensurePartnerBucket(client.storage, apply);
  console.log(bucket + ": " + result);
  if (result !== "ready") process.exitCode = 1;
}
