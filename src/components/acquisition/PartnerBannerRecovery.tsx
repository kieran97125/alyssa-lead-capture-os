"use client";
import { useActionState } from "react";
import { restorePartnerBannerAction } from "@/app/campaigns/partners/actions";
import { preparePartnerBanner } from "@/lib/acquisition/preparePartnerBanner";
import { SystemSubmitButton } from "@/components/system/SystemSubmitButton";
import { acquisitionFieldClass } from "./managedFormUi";

export function PartnerBannerRecovery({ promotionId }: { promotionId: string }) {
  const [state, action, pending] = useActionState(async (_: { message: string }, data: FormData) => {
    const file = data.get("original");
    if (!(file instanceof File) || !file.size) return { message: "請選擇原來的圖片。" };
    try {
      const payload = new FormData();
      payload.set("promotionId", promotionId);
      payload.set("banner", await preparePartnerBanner(file));
      return await restorePartnerBannerAction({ message: "" }, payload);
    } catch {
      return { message: "未能處理原圖，請重新選擇。" };
    }
  }, { message: "" });
  return <details className="rounded-[var(--radius-panel)] border border-system-border bg-system-card p-4">
    <summary className="cursor-pointer font-medium">重新上載未完成的合作 Banner</summary>
    <form action={action} className="mt-3 grid gap-3">
      <label className="text-sm">選取建立草稿時的同一張原圖<input type="file" required name="original" accept="image/png,image/jpeg,image/webp" className={acquisitionFieldClass}/></label>
      <div><SystemSubmitButton disabled={pending} pendingLabel="正在核對圖片…">核對並重新上載</SystemSubmitButton></div>
      {state.message && <p role="status" className="text-sm">{state.message}</p>}
    </form>
  </details>;
}
