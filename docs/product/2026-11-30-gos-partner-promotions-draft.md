# GOS partner promotions — isolated draft, not released

## Scope
Guest, KOC and KOL use one GOS-branded registration framework with distinct, server-issued form identities. A partner can have multiple promotions. No public promo codes, manual retrospective attribution, commission payouts or 15% + 5% ledger in this delivery. Only a dedicated published page may use its partner form. Existing traffic UTMs remain in the source snapshot; the server writes a distinct campaign marker to the existing Lead Sheet delivery payload.

The existing atomic acquisition operation receipt stores immutable partner / promotion identity and the initial form/page relationship. This is a reuse of the established accepted creation transaction; do not infer identity from a mutable form name, UTM or page title. Future settlement needs a dedicated partner account/promotion registry and audited receipt migration, trial and sales eligibility and refund ledger. No production database migration is included or applied.

## Treatment content and banners

New draft pages can use a dated snapshot of the matching GOS treatment page. The 2026-11-30 selection covers seven active treatments under five official website pages. The strawberry facial uses four labelled process illustrations; waist care uses the GOS radiofrequency console photo and upper-chest care uses the annotated treatment-area illustration. Eye care, laser hair removal, pigmentation and wart/mole enquiries use matching text and FAQ. General enquiry has no treatment template. The creator shows the official source link. Catalogue offers supply prices and branches independently.

For team-maintained material, open an ordinary GOS page for the treatment, edit the steps / image gallery / FAQ blocks, select the reviewed shared-content option in section 4 and save. The partner creator lists designated pages for the same treatment and rechecks scope on the server. New promotions take a snapshot at creation. Existing drafts and published versions are independently editable. To retire a shared template from new drafts, remove its shared designation or archive the source.

The browser compresses each individual banner to WebP under 700,000 bytes. The server decodes the pixels and accepts the draft receipt before uploading its content-addressed banner. An interrupted transfer can be resumed from the original editor using the same source image and browser. A failed or ambiguous creation cannot write an unbound banner. Archiving the page closes the media route. Check the private bucket with `node scripts/partner-media-bucket.mjs`; the check is read-only. To provision an authorized target, pass `--apply` and its exact Supabase origin with the target URL and service key in the environment. The command only manages the named private bucket through the Storage API. The live bucket did not exist during read-only qualification.

## Operating the draft

Go to Campaigns → 合作人專屬優惠. Choose an existing partner or enter a Guest, KOC or KOL, choose the treatment, approved offer and branch, select the treatment content and upload the promotion banner. Use 內部預覽 to inspect the saved version. When a page is published and its form is active on the branded host, 複製專屬登記連結 copies the shareable URL. Archiving stops new partner capture and public media delivery while keeping the original receipt and reporting history.

The public registration, social preview, favicon, legal pages and branded-domain routing use GOS Beauty. Draft creation works before a domain is configured. Publication requires the configured HTTPS GOS subdomain and banner. Earlier partner drafts inherit the active branded host when validated. Ordinary form editors cannot duplicate or repurpose a dedicated form, and generic pages cannot connect to it. Offer prices come from the catalogue at render time. Editorial copy and illustrations are snapshotted for each approved promotion.

## Attribution and qualification

The current GOS source tab was inspected read-only. Phone is in J, email in N, Campaign / 廣告 in O, Account in U, Omni Lead ID in Z and Appointment ID in AA. The master lead formula retains the campaign field. Cross-check the immutable form identity and its confirmed delivery against the account, first-touch phone/date and exact campaign marker in the saved source. The monthly count uses the Hong Kong lead, booking or authoritative show event date independently. An accepted request waiting for Sheet synchronization and rows requiring reconciliation are shown separately. Missing reporting data displays a dash.

The local review exercised the actual creator, form preparation, banner decode and SQL creation transaction, a repeated creation, draft refusal, publication inside a disposable transaction, wrong-page refusal, HTTP submission / replay, atomic lead, source snapshot and outbox, leased delivery, a single native Sheets append and its acknowledged destination row. A second worker claimed zero rows. The isolated PostgreSQL 17 instance rolled back the fixture. Google transport and image storage used controlled adapters. The live workbook, existing customer records, hosting and domain were read-only. Mobile/desktop browser checks cover the banner, keyboard submission, required GOS fields and the compact form. Additional checks cover the official six images, archive/recovery, exact template scope, brand title, legal links and preview mode.

Build, TypeScript, Storybook and GOS-specific tests passed. In the cross-product design suite, the two mobile visual baselines for appointment status and settings differed from their stored reference images. The actual images were pixel-identical on the original draft commit and on this revision under the same isolated Chromium runtime. Their stored references were preserved.

## Before a live launch

- Connect an approved GOS registration subdomain to the existing OS. Configure the verified origin, DNS and TLS, then test canonical links, social previews and the full form on the actual host. At review time the hosting project had only BeautyTrial and hosting-provider domains.
- Provision the named private media bucket and verify upload, authenticated draft preview, published access, archival and recovery with that service. The draft includes the readback-based provisioning command above.
- After release approval, use one controlled test registration to reconcile the server receipt, the native Google acknowledgement and the subsequently refreshed report. Keep the initial partner invitation and first reviewed offer as separate business approvals.
- The proposed trial and sale commission rules stay in the commercial plan. Settlement, POS eligibility, refunds and payouts are outside this registration release.

## Affiliate Management — partner-level rollup

The dashboard groups every promotion by brand and immutable partner ID, not by a mutable display name. The existing authoritative first-touch reconciliation produces mutually exclusive counts per promotion. Group totals sum those counts once per promotion, including archived offers for historical reporting. Missing member counts yield an unknown group total rather than an incomplete number. Pending deliveries and unverified rows remain visible separately; the detailed offers retain editing, preview and share actions. This phase is strictly Lead / Book / Show, with no commission calculation or payout. The local targeted rollup test covers nine assertions; full application and browser regression acceptance remain required for this revision.

Recommended future branded origin: https://go.gosbeauty.com. Read-only project inspection confirms Wix authoritative nameservers, no current A/CNAME for this hostname, and a project-recommended CNAME ce23627b95cc4d10.vercel-dns-017.com. Recheck the exact record after adding the hostname to Vercel, preserve all apex/www/mail records, set GOS_PARTNER_PUBLIC_ORIGIN only at controlled release, and verify TLS and the public-only routing. This update does not modify DNS, production environment variables, storage or deploy.
