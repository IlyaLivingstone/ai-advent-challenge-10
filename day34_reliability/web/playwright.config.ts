import { defineConfig, devices } from '@playwright/test';

const port = process.env.DAY34_WEB_TEST_PORT ?? '41734';
const url = `http://localhost:${port}`;
export default defineConfig({
  testDir: './tests', timeout: 30_000,
  outputDir: '../.gradle-local/web-test-results',
  use: { baseURL: url, trace: 'retain-on-failure' },
  webServer: { command: `npm run preview -- --host localhost --port ${port} --strictPort`, url, reuseExistingServer: false },
  projects: [{ name: 'Chromium', use: { ...devices['Desktop Chrome'] } }],
});
