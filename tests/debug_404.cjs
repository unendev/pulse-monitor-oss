const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: true
  });
  const page = await browser.newPage();
  page.on('response', resp => {
    if (resp.status() >= 400) {
      console.log('HTTP', resp.status(), resp.url());
    }
  });
  await page.goto('http://localhost:3600/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  const tabs = await page.$$('#chat-pulse-tabs-bar .chat-pulse-tab');
  if (tabs.length > 1) {
    await tabs[1].click();
    await page.waitForTimeout(1000);
  }
  await browser.close();
})();
