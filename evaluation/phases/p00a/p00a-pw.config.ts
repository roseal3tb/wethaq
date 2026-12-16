// Phase 00A local wrapper (not committed): same as playwright.fabric.config.ts, but uses the
// system Google Chrome because the Playwright browser CDN is blocked in this sandbox.
import base from './playwright.fabric.config';
export default { ...base, use: { ...base.use, launchOptions: { executablePath: '/usr/bin/google-chrome' } } };
