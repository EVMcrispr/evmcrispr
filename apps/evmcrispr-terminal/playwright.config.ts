import { defineConfig } from "@playwright/test";

// A build, as people get it: the dev server sends the app module by module,
// and on a busy machine a page then takes longer to open than a test has.
const DIST = "node_modules/.cache/e2e-dist";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: "http://127.0.0.1:4173",
    colorScheme: "dark",
    reducedMotion: "reduce",
  },
  webServer: {
    command: `bunx vite build --outDir ${DIST} --emptyOutDir && bunx vite preview --outDir ${DIST} --host 127.0.0.1 --port 4173 --strictPort`,
    env: { E2E: "1" },
    url: "http://127.0.0.1:4173",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
