import { PARTNER_BANNER_MAX_BYTES } from "./partnerPromotion";
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
export async function preparePartnerBanner(file: File) {
  if (!imageTypes.includes(file.type) || file.size > 25_000_000) throw new Error("請選擇 25MB 以內的 JPG、PNG 或 WebP。");
  const image = await createImageBitmap(file);
  try {
    if (!image.width || !image.height) throw new Error("未能讀取圖片。");
    // Preserve the banner's original aspect ratio, never crop the approved creative.
    const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
    if (!context) throw new Error("未能處理圖片。");
    const initialScale = Math.min(1, 2000 / Math.max(image.width, image.height));
    for (const scale of [initialScale, initialScale * .85, initialScale * .70, initialScale * .55]) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [.92, .84, .75, .65]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", quality));
        if (blob && blob.type === "image/webp" && blob.size <= PARTNER_BANNER_MAX_BYTES) return new File([blob], "partner-banner.webp", { type: blob.type });
      }
    }
    throw new Error("圖片未能壓縮至上載限制，請改用較細的 Banner。");
  } finally { image.close(); }
}
