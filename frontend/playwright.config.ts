import { defineConfig } from "@playwright/test"

// Real-browser tests of the built application against the real server on synthetic data
// (scripts/e2e_server.py). Run: npm run build, then npm run e2e.
//
// No browser is downloaded: the tests drive a browser already installed, Microsoft Edge by default
// (E2E_BROWSER_CHANNEL=chrome for Google Chrome). E2E_PYTHON names the Python that has the project's
// dependencies (default: python on the PATH).
const PORT = Number(process.env.E2E_PORT ?? 8123)
const PYTHON = process.env.E2E_PYTHON ?? "python"

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  // One browser, one server, one ordered journey: the tests share the server's data
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { outputFolder: "e2e/.report", open: "never" }]],
  outputDir: "e2e/.results",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: process.env.E2E_BROWSER_CHANNEL ?? "msedge",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `"${PYTHON}" ../scripts/e2e_server.py --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "ignore",
  },
})
