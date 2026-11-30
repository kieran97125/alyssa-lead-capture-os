// Price-free material transcribed from the brand's public treatment pages.
// Each entry is bound to an exact treatment catalogue slug within GOS only.
import type { LandingPageContentSection, LandingPageContentSectionItem } from "@/lib/data/landingPages";

export const GOS_SHARED_TEMPLATE = "gos-reviewed-treatment-content-v1";
const wix = "https://static.wixstatic.com/media/";
type Item = { title: string; body: string; image?: string; caption?: string };
type Source = { page: string; title: string; subtitle?: string; steps: Item[]; faq: Item[] };

const btlPage = "btl-exilis-ultra-360";
const sources: Record<string, Source> = {
  "strawberry-hydrating": {
    page: "strawberry-hydrating-facial", title: "由潔面到補水", subtitle: "剖面圖放大咗皮膚表面，幫你了解儀器點樣做清潔。",
    steps: [
      { title: "潔面及軟化", body: "治療師先了解鼻側同兩頰嘅膚況，再清潔皮膚表面。", image: "b38dff_a293d004b19e461f95ee935a17ed48b0~mv2.webp", caption: "毛孔開口附近嘅皮膚剖面示意" },
      { title: "分區角質護理", body: "按當日膚況，治療師可用震動鏟頭處理較粗糙嘅位置。", image: "b38dff_541f5f8d3db14bb4ab88c8d671646478~mv2.webp", caption: "震動鏟頭沿皮膚表面清潔示意" },
      { title: "螺旋吸頭清潔", body: "吸頭以水流同吸力帶走表面已鬆動嘅角質、油脂同污垢。", image: "b38dff_9d55bf9762514d4481502e5f04756a20~mv2.webp", caption: "螺旋吸頭嘅水流方向示意" },
      { title: "舒緩補水", body: "完成清潔後抹拭皮膚，再用精華同補水面膜護理。", image: "b38dff_71a96b3208924cf39467cfaea1ce931d~mv2.webp", caption: "清潔後表層補水示意" },
    ],
    faq: [
      { title: "第一次到店，要預幾耐？", body: "護理約 45 分鐘。首次會先了解膚況，有離店時間要求可以喺預約時話畀客服知。" },
      { title: "兩次之間相隔幾耐？", body: "按鼻翼出油程度、觸感同護理後嘅反應，由治療師同你安排下次時間。" },
    ],
  },
  "btl-waist-abdomen": {
    page: btlPage, title: "腰腹護理用咩儀器？", steps: [
      { title: "按部位選擇儀器", body: "先指出介意嘅腰側或小腹範圍，治療師會同你商量使用貼膚機頭、隔空射頻或兩者配合。", image: "b38dff_269d1f2d8f23411b8935f1d5614502c8~mv2.jpg", caption: "GOS 腰腹護理用嘅隔空射頻儀器及可調節面板" },
    ], faq: [{ title: "每次都要用兩款機？", body: "治療師會按你想照顧嘅位置同需要決定。確認預約時，可以講低你最想集中處理嘅範圍。" }],
  },
  "peach-bust-care": {
    page: btlPage, title: "蜜桃胸護理範圍", steps: [
      { title: "鎖骨下方至衣領之間", body: "到店可先指出想照顧嘅上胸肌膚位置，同治療師確認護理範圍。", image: "b38dff_0ba2ffa731ad4628bdbfd8c9d6a98ee4~mv2.webp", caption: "上胸護理位置穿搭示意" },
    ], faq: [{ title: "呢個護理會照顧邊方面？", body: "主要照顧鎖骨下方肌膚嘅紋理同緊緻感。如果你關心胸形或承托，可先向治療師了解是否切合需要。" }],
  },
  "longan-eye-care": {
    page: btlPage, title: "龍眼 UP! 眼周護理", steps: [
      { title: "了解想照顧嘅位置", body: "先指出眼下同眼尾最在意嘅紋理，治療師會同你了解護理範圍。" },
    ], faq: [{ title: "近期做過其他眼周療程，要講啲咩？", body: "預約前講低做過嘅項目、位置同日期。如相關部位仍由醫生跟進，請先向醫生了解。" }],
  },
  "laser-hair-removal": {
    page: "laser-hair-removal", title: "三波長冰感脫毛點安排？", steps: [
      { title: "了解膚況同毛髮", body: "治療師了解過往脫毛方式同想護理嘅位置，按部位、膚色及毛髮粗幼調節設定。" },
      { title: "冰感接觸護理", body: "療程期間可同治療師講返感受，方便即時調整。完成後會交代護理安排。" },
    ], faq: [{ title: "到店前要點準備？", body: "預約時先確認部位，並按店方指示剃短毛髮。下次安排會視乎部位同生長情況。" }],
  },
  "pigmentation-skin-brightening": {
    page: "pigmentation-skin-brightening", title: "去斑嫩膚點安排？", steps: [
      { title: "先了解膚況", body: "治療師會了解在意嘅色素位置、暗沉或粗糙感，同你平日嘅護理習慣。" },
      { title: "確認護理範圍", body: "按需要安排全臉及重點位置護理，之後做舒緩。" },
    ], faq: [{ title: "唔肯定自己屬於邊類色斑，點安排？", body: "外觀相似嘅斑點可以有唔同成因。預約前先講低介意嘅位置，到店再按膚況確認適用安排。" }],
  },
  "wart-mole-removal": {
    page: "wart-mole-removal", title: "到店前先了解適用範圍", steps: [
      { title: "核對位置、大小同數量", body: "店方先了解想處理嘅位置及範圍，到店再確認可行安排。" },
    ], faq: [
      { title: "眼周或較大嘅粒粒，點樣安排？", body: "店方會按位置、尺寸同外觀另行評估，再確認適用範圍同收費。" },
      { title: "會唔會要分幾次？", body: "次數要按位置、數量同到店評估結果確認。" },
    ],
  },
};

export function getGosTreatmentSource(brandSlug: string, treatmentSlug: string) {
  if (brandSlug !== "gos-beauty" || !Object.hasOwn(sources, treatmentSlug)) return null;
  const source = sources[treatmentSlug];
  return { url: "https://www.gosbeauty.com/" + source.page, version: "2026-11-30", source };
}

function section(id: string, type: "steps" | "faq", title: string, items: Item[], subtitle = ""): LandingPageContentSection {
  return {
    id, name: title, label: type === "faq" ? "常見問題" : "療程介紹", title, subtitle, type, layout: type,
    columns: type === "faq" || items.length === 1 ? 1 : 2, itemImageMode: type === "faq" ? "none" : "optional",
    items: items.map((item, index): LandingPageContentSectionItem => ({
      id: id + "-" + (index + 1), title: item.title, body: item.body, caption: item.caption ?? "",
      imageUrl: item.image ? wix + item.image : "", ctaText: "", ctaUrl: "",
    })),
  };
}
export function gosOfficialTreatmentSections(brandSlug: string, treatmentSlug: string): LandingPageContentSection[] {
  const entry = getGosTreatmentSource(brandSlug, treatmentSlug);
  if (!entry) return [];
  const { steps, faq, title, subtitle } = entry.source;
  return [section("gos-treatment", "steps", title, steps, subtitle), section("gos-treatment-faq", "faq", "預約前想了解", faq)];
}
export function designatedTreatmentSections(sections: LandingPageContentSection[], faqs: { question: string; answer: string }[]) {
  const selected = sections.filter(s => s.type === "steps" || s.type === "image_grid" || s.type === "faq")
    .map(s => ({ ...s, items: s.items.map(i => ({ ...i, ctaText: "", ctaUrl: "" })) }));
  if (!selected.some(s => s.type === "faq") && faqs.length) {
    selected.push(section("shared-faq", "faq", "常見問題", faqs.map(f => ({ title: f.question, body: f.answer }))));
  }
  // Do not import stale campaign prices even if the source was marked reusable.
  const price = /(?:[$＄]|\bHKD\s*\d|\d[\d,.]*\s*(?:港元|元正|折))/i;
  if (selected.some(s => [s.title, s.label, s.subtitle, ...s.items.flatMap(i => [i.title, i.body, i.caption])].some(v => price.test(v)))) {
    throw new Error("共用療程內容含價錢或折扣。請先喺模板移除推廣價，再建立合作頁。");
  }
  return selected;
}
