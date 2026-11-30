import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import type { CSSProperties } from "react";
import { publicThemeStyle, resolvePublicBrandTheme } from "@/lib/brandThemes";
import { GosPartnerHero } from "./GosPartnerHero";

const meta = {
  component: GosPartnerHero,
  title: "Acquisition/GOS partner registration",
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => <div style={publicThemeStyle(resolvePublicBrandTheme({ brandSlug: "gos-beauty" })) as CSSProperties}><Story /></div>],
  args: {
    title: "療程體驗預約",
    description: "登記後由 GOS Beauty 團隊確認預約安排。",
    badge: "合作人專屬體驗",
    branch: "測試分店",
    offer: "HK$588 三次體驗",
    cta: "立即登記預約",
    banner: "/gos-beauty/studio.webp",
    mobileBanner: "/gos-beauty/studio.webp",
  },
} satisfies Meta<typeof GosPartnerHero>;
export default meta;
export const Registration: StoryObj<typeof meta> = {};
