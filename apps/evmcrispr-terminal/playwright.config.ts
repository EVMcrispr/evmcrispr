import { defineConfig } from "@playwright/test";

// A build, as people get it: the dev server sends the app module by module,
// and on a busy machine a page then takes longer to open than a test has.
const localFrames = !!(
  process.env.FRAMES_EXAMPLE || process.env.FRAMES_NATIVE_ADAPTER
);
const port = localFrames ? 4174 : 4173;
const baseURL = `http://127.0.0.1:${port}`;
const DIST = localFrames
  ? "node_modules/.cache/frames-dist"
  : "node_modules/.cache/e2e-dist";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    colorScheme: "dark",
    reducedMotion: "reduce",
  },
  webServer: {
    command: `bunx vite build --outDir ${DIST} --emptyOutDir && bunx vite preview --outDir ${DIST} --host 127.0.0.1 --port ${port} --strictPort`,
    env: { E2E: "1" },
    url: baseURL,
    reuseExistingServer: !localFrames,
    timeout: 120_000,
  },
});
