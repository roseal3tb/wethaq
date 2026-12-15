import { defineConfig } from '@playwright/test';

// GP2 portal browser tests (P0-19) against a running Wethaq API (npm run dev in wethaq-api, LEDGER_MODE=local
// or fabric; set GP2_PASSWORD to the demo password and GP2_STUCK to operation ids in unknown state).
// axe is installed only for the run, as in GP1: npm i --no-save @axe-core/playwright@4 (PW_CHANNEL=chrome for system Chrome).
export default defineConfig({
  testDir: './e2e-gp2',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4175', trace: 'retain-on-failure', screenshot: 'only-on-failure', viewport: { width: 1440, height: 900 },
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}) },
  webServer: [{ command: 'npm run dev:live -- --host 127.0.0.1 --port 4175', url: 'http://127.0.0.1:4175', reuseExistingServer: true, timeout: 60_000 }]
});
