import { gosBrandLogo, gosBrandName } from "@/lib/acquisition/gosPartnerBrand";

export type GosPartnerHeroProps = {
  title: string;
  description: string;
  badge: string;
  branch: string;
  offer: string;
  cta: string;
  banner: string;
  mobileBanner: string;
};

export function GosPartnerHero({ title, description, badge, branch, offer, cta, banner, mobileBanner }: GosPartnerHeroProps) {
  return (
    <header id="hero" className="border-b border-[var(--public-border)] bg-[var(--public-soft-bg)]">
      <div className="mx-auto max-w-7xl px-5 py-5 sm:px-8">
        <img src={gosBrandLogo} alt={gosBrandName} width={124} height={50} className="h-9 w-auto sm:h-12" />
      </div>
      <div className="mx-auto grid max-w-7xl gap-6 px-5 pb-9 sm:px-8 sm:pb-12 lg:grid-cols-2 lg:items-center lg:gap-12">
        {(banner || mobileBanner) && (
          <picture className="overflow-hidden rounded-2xl bg-white lg:order-2">
            {mobileBanner && <source media="(max-width: 639px)" srcSet={mobileBanner} />}
            <img src={banner || mobileBanner} alt={title + "專屬推廣海報"} fetchPriority="high" className="block h-auto w-full object-contain" />
          </picture>
        )}
        <div className="max-w-2xl">
          <p className="text-sm font-semibold text-[var(--public-muted)]">{badge}</p>
          <h1 className="mt-3 text-3xl font-bold leading-tight text-[var(--public-heading)] sm:text-5xl">{title}</h1>
          <p className="mt-4 text-base leading-7 text-[var(--public-text)]">{description}</p>
          <p className="mt-5 text-sm font-semibold">{[branch, offer].filter(Boolean).join(" · ")}</p>
          <a href="#lead-form" className="mt-6 inline-flex items-center justify-center rounded-full bg-[var(--public-dark)] px-6 py-3 font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-4">{cta}</a>
        </div>
      </div>
    </header>
  );
}
