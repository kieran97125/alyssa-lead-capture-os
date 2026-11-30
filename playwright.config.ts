import { defineConfig, devices } from "@playwright/test";

const externalBaseUrl = process.env.PLAYWRIGHT_BASE_URL?.replace(/\/+$/, "");
const baseURL = externalBaseUrl || "http://127.0.0.1:3000";
const ciPassword = process.env.E2E_ADMIN_PASSWORD || "playwright-ci-password";
const ciMasterPassword =
  process.env.E2E_MASTER_PASSWORD || "playwright-ci-master-password";
const ciSessionSecret =
  process.env.LAUNCHHUB_ADMIN_SESSION_SECRET ||
  "playwright-ci-session-secret-at-least-32-characters";

export default defineConfig({
  testDir: "./e2e",
  testIgnore: "report-layout.spec.ts",
  fullyParallel: false,
  timeout: 30_000,
  expect: {
    timeout: 5_000,
    toHaveScreenshot: {
      animations: "disabled",
      maxDiffPixelRatio: 0.01,
    },
  },
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI
    ? [["line"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    viewport: { width: 1920, height: 1080 },
    screenshot: "only-on-failure",
    video: process.env.PLAYWRIGHT_NO_VIDEO === "1" ? "off" : "retain-on-failure",
    launchOptions: {
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
      // Deterministic WebGL in isolated, credential-free CI runners only.
      ...(process.env.CI ? { args: ["--use-gl=angle", "--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] } : {}),
    },
    trace: "on-first-retry",
  },
  webServer: externalBaseUrl
    ? undefined
    : {
        command: "npm run build && npm run start -- --hostname 127.0.0.1",
        url: `${baseURL}/login`,
        reuseExistingServer: !process.env.CI,
        // CI must finish the complete contract checks and production build before browser tests.
        // Keep the build and all browser assertions mandatory; do not treat startup timeout as a pass.
        timeout: process.env.CI ? 360_000 : 120_000,
        env: {
          ...process.env,
          ALYSSA_E2E_FIXTURES: "1",
          LAUNCHHUB_ADMIN_PASSWORD: ciPassword,
          LAUNCHHUB_MASTER_PASSWORD: ciMasterPassword,
          LAUNCHHUB_ADMIN_SESSION_SECRET: ciSessionSecret,
        },
      },
  projects: [
    {
      name: "setup",
      testMatch: /.*\.setup\.ts/,
    },
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1920, height: 1080 },
        storageState: "playwright/.auth/admin.json",
      },
      dependencies: ["setup"],
    },
  ],
});
