import { defineConfig, devices } from '@playwright/test';

const port = process.env.BRAIN_TEST_PORT ?? '41731';
const url = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: './tests', timeout: 30_000,
  outputDir: '../.gradle-local/web-test-results',
  use: { baseURL: url, trace: 'retain-on-failure' },
  webServer: { command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort`, url, reuseExistingServer: false },
  projects: [{ name: 'Chromium', use: { ...devices['Desktop Chrome'] } }],
});
