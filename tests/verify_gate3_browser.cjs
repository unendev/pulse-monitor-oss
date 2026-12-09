const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

async function verify() {
  console.log('🚀 Launching headless browser to verify Gate 3 UI...');
  // Find local Chrome or Edge executable
  const possiblePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  const executablePath = possiblePaths.find(p => fs.existsSync(p));
  if (!executablePath) {
    throw new Error('No Chrome or Edge found for browser verification');
  }

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const consoleErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  await page.goto('http://localhost:3600/', { waitUntil: 'networkidle', timeout: 15000 });

  // 1. Check outage banner absence
  const outageBanner = await page.$('.ai-outage-alert-banner');
  console.log('Banner presence check:', outageBanner ? '❌ FOUND' : '✅ ABSENT (CLEAN)');

  // 2. Check health pill
  const healthPill = await page.$('.ai-health-pill');
  let pillText = '';
  if (healthPill) {
    pillText = await healthPill.textContent();
  }
  console.log('Health pill text:', pillText ? `✅ "${pillText.trim()}"` : '❌ NOT FOUND');

  // 3. Test AI Chat Drawer toggle
  const edgeTab = await page.$('#ai-chat-edge-tab');
  const drawer = await page.$('#ai-chat-drawer');
  let drawerInitiallyHidden = false;
  if (drawer) {
    drawerInitiallyHidden = await drawer.evaluate(el => el.classList.contains('hidden'));
  }
  console.log('AI drawer initially hidden:', drawerInitiallyHidden ? '✅ YES' : '❌ NO');

  if (edgeTab) {
    await edgeTab.click();
    await page.waitForTimeout(500);
    const drawerOpened = await drawer.evaluate(el => !el.classList.contains('hidden'));
    console.log('AI drawer opened after edgeTab click:', drawerOpened ? '✅ YES' : '❌ NO');

    const dockBtn = await page.$('#chat-card-dock-btn');
    if (dockBtn) {
      await dockBtn.click();
      await page.waitForTimeout(500);
      const drawerClosed = await drawer.evaluate(el => el.classList.contains('hidden'));
      console.log('AI drawer closed after dockBtn click:', drawerClosed ? '✅ YES' : '❌ NO');
    }
  }

  const screenshotPath = path.join(__dirname, '..', 'public', 'ambient_daemon_verified.png');
  await page.screenshot({ path: screenshotPath, fullPage: false });
  console.log('📸 UI verification screenshot saved to:', screenshotPath);

  console.log('Console errors count:', consoleErrors.length);
  if (consoleErrors.length > 0) {
    console.log('Errors:', consoleErrors.slice(0, 5));
  }

  await browser.close();
}

verify().catch(err => {
  console.error('Browser verification failed:', err);
  process.exit(1);
});
