import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 4177);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node --import tsx tests/support/e2e-server.ts',
    url: baseURL + '/api/health',
    timeout: 30_000,
    reuseExistingServer: false,
    env: { E2E_PORT: String(port) },
  },
});
