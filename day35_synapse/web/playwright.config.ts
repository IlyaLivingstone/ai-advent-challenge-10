import { defineConfig, devices } from '@playwright/test';

const port = process.env.DAY35_WEB_TEST_PORT ?? '41735';
const url = `http://localhost:${port}`;
export default defineConfig({
  testDir: './tests', timeout: 30_000,
  outputDir: '../.gradle-local/web-test-results',
  use: { baseURL: url, trace: 'retain-on-failure' },
  webServer: { command: `npm run preview -- --host localhost --port ${port} --strictPort`, url, reuseExistingServer: false },
  projects: [
    { name: 'Chromium', use: { ...devices['Desktop Chrome'] } },
    ...(process.env.DAY35_WEBKIT === '1' ? [{ name: 'WebKit', grep: /Synapse:/, use: { ...devices['Desktop Safari'] } }] : []),
  ],
});
