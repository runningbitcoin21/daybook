import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  retries: 0,
  use: { baseURL: 'http://127.0.0.1:4173', viewport: { width: 412, height: 915 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', url: 'http://127.0.0.1:4173', reuseExistingServer: true, timeout: 30_000 },
});
