import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { PartnerPromotionCreator } from "./PartnerPromotionCreator";
const meta = { title: "Acquisition/PartnerPromotionCreator", component: PartnerPromotionCreator } satisfies Meta<typeof PartnerPromotionCreator>;
export default meta;
type Story = StoryObj<typeof meta>;
const treatment={id:"fixture-treatment",brandId:"fixture-gos",name:"深層清潔護理",slug:"deep-clean",description:null,status:"active"};
export const Default: Story = { args: { requestId:"12345678-1234-4234-8234-123456789abc", treatments:[treatment],
  packages:[{id:"fixture-offer",treatmentId:treatment.id,name:"體驗 1 次",groupName:null,originalPrice:null,promoPrice:228,currency:"HKD",paymentRequired:true,status:"active",displayOrder:0}],
  branches:[{id:"fixture-branch",brandId:"fixture-gos",name:"荔枝角",slug:"lai-chi-kok",address:null,openingHours:null,status:"active"}],
  templates:[{id:"fixture-template",treatmentId:treatment.id,title:"共用療程內容"}], partners:[], action:async()=>({error:"此為預覽，不會建立正式記錄。"}) } };

export const OfficialTreatment: Story = { args: { ...Default.args,
  treatments: [{...treatment, name: "士多啤梨皇牌水漾淨肌", slug: "strawberry-hydrating"}], templates: [],
} };
