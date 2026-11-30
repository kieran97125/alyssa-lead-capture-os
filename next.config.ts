import type { NextConfig } from "next";

// sharp 0.35 uses native libraries dynamically loaded by its Linux addon.
// Next tracing can omit libvips despite a successful build; keep it on the two upload-action routes.
const partnerImageRuntimeFiles = [
  "./node_modules/sharp/**/*",
  "./node_modules/@img/sharp-linux-x64/**/*",
  "./node_modules/@img/sharp-libvips-linux-x64/**/*",
];

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/api/internal/reports/export": ["./assets/report-templates/*.pptx"],
    "/campaigns/partners": partnerImageRuntimeFiles,
    "/landing-pages/*": partnerImageRuntimeFiles,
  },
  async headers() {
    return [
      {
        source: "/embed/alyssa-form.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, max-age=0",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
        ],
      },
      {
        source: "/:path*",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
