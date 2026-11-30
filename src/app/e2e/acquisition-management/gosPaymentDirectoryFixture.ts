import type { ComponentProps } from "react";
import type { GosPaymentDirectory } from "@/components/acquisition/GosPaymentDirectory";

const strawberry = {
  id: "fixture-strawberry-3", name: "士多啤梨皇牌水漾淨肌｜3次", price: "HK$588", ambiguous: false,
  link: { rowNumber: 3, name: "士多啤梨皇牌水漾淨肌｜3次", paymentUrl: "https://example.test/kpay/strawberry-3", reference: "測試 001", expiresAt: "2027-11-23T04:32:00.000Z" },
};
const waist = { id: "fixture-waist-1", name: "BTL 腰腹緊緻護理｜1次", price: "HK$268", link: null, ambiguous: false };
const expired = { id: "fixture-strawberry-1", name: "士多啤梨皇牌水漾淨肌｜1次", price: "HK$228", ambiguous: false,
  link: { rowNumber: 4, name: "士多啤梨皇牌水漾淨肌｜1次", paymentUrl: "https://example.test/kpay/strawberry-1", reference: "測試 002", expiresAt: "2026-11-23T04:28:00.000Z" },
};

export const gosPaymentDirectoryFixture = {
  directory: {
    treatments: [
      { name: "士多啤梨皇牌水漾淨肌", offers: [strawberry, expired] },
      { name: "BTL 腰腹緊緻護理", offers: [waist] },
    ],
    partners: [
      { id: "fixture-chloe", name: "Chloe（示範）", kind: "kol", promotions: [
        { id: "fixture-promotion-1", title: "士多啤梨體驗優惠", status: "草稿", offers: [strawberry] },
        { id: "fixture-promotion-2", title: "腰腹體驗優惠", status: "草稿", offers: [waist] },
      ] },
    ],
    unmatched: [],
  },
  sourceUrl: "https://example.test/lead-sheet#gid=123",
  readAt: "2026-11-30T08:30:00.000Z",
} satisfies ComponentProps<typeof GosPaymentDirectory>;
