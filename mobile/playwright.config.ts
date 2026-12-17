import { defineConfig } from '@playwright/test';

export default defineConfig({
  use: { hasTouch: true, isMobile: true },
  projects: [
    { name: 'iphone', use: { browserName: 'webkit', viewport: { width: 390, height: 844 } } },
    { name: 'android', use: { browserName: 'chromium', viewport: { width: 360, height: 740 } } },
  ],
});
