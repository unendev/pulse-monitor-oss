const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

async function runStage4AVerification() {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🧪 Starting Stage 4A: Functional & Integration Audit');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  const possiblePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  const executablePath = possiblePaths.find(p => fs.existsSync(p));
  if (!executablePath) {
    throw new Error('No Chrome or Edge found for headless verification');
  }
  console.log(`[Browser] Using executable: ${executablePath}`);

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1920,1080']
  });

  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 }
  });

  const localApiResponses = [];
  const localApiErrors = [];
  const jsRuntimeErrors = [];
  const externalResourceWarnings = [];
  const pageErrors = [];

  page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error') {
      if (
        text.includes('ERR_CONNECTION_RESET') ||
        text.includes('ERR_NAME_NOT_RESOLVED') ||
        text.includes('ERR_TIMED_OUT') ||
        text.startsWith('Failed to load resource:')
      ) {
        externalResourceWarnings.push(text);
      } else {
        jsRuntimeErrors.push(text);
      }
    }
  });

  page.on('pageerror', err => {
    pageErrors.push(err.message || String(err));
  });

  page.on('response', resp => {
    const url = resp.url();
    const status = resp.status();
    if (url.includes('localhost:3600/api/')) {
      localApiResponses.push({ url, status, ok: resp.ok() });
      if (!resp.ok() && status !== 304) {
        localApiErrors.push({ url, status });
      }
    }
  });

  console.log('[Step 1] Navigating to http://localhost:3600/ ...');
  await page.goto('http://localhost:3600/', { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForTimeout(3000); // Allow dynamic components & stores to hydrate

  // --- Network Audits ---
  console.log('\n--- 1. Network & Runtime Health Audits ---');
  console.log(`Total local API responses captured: ${localApiResponses.length}`);
  const coreEndpoints = ['/api/status', '/api/memos', '/api/directions', '/api/todos', '/api/life'];
  coreEndpoints.forEach(ep => {
    const found = localApiResponses.find(r => r.url.includes(ep));
    if (found) {
      console.log(`  ✅ Core API [${ep}]: HTTP ${found.status}`);
    } else {
      console.log(`  ℹ️ Core API [${ep}]: Secondary or loaded on demand`);
    }
  });

  if (localApiErrors.length > 0) {
    console.log(`  ❌ Local API 4xx/5xx errors detected: ${JSON.stringify(localApiErrors)}`);
  } else {
    console.log(`  ✅ 0 Local API errors detected (100% 200/201/304 OK)`);
  }

  console.log(`JS Runtime Errors: ${jsRuntimeErrors.length}, Page Crashes: ${pageErrors.length}, External/Missing Resource Warnings: ${externalResourceWarnings.length}`);
  if (jsRuntimeErrors.length > 0) {
    console.log('  ❌ JS Runtime Errors:', jsRuntimeErrors);
  } else {
    console.log('  ✅ 0 JS Runtime Errors (Clean application logic)');
  }
  if (pageErrors.length > 0) {
    console.log('  ❌ Page Unhandled Crashes:', pageErrors);
  } else {
    console.log('  ✅ 0 Page unhandled exceptions (100% Stable)');
  }

  // --- DOM Element Audits ---
  console.log('\n--- 2. DOM & Ambient De-noising Audits ---');
  const aiDigestSection = await page.$('#ai-digest-panel');
  console.log(`AI Digest Panel (#ai-digest-panel): ${aiDigestSection ? '✅ Present' : '❌ Missing'}`);

  const aiOutageBanners = await page.$$('.ai-outage-alert-banner, .ai-outage-banner, [class*="outage"]');
  console.log(`Outage Banners Count: ${aiOutageBanners.length} ${aiOutageBanners.length === 0 ? '✅ 0 Yellow/Red Panic Banners (CLEAN)' : '❌ FOUND BANNERS'}`);

  const healthPill = await page.$('.ai-health-pill');
  let healthPillText = '';
  if (healthPill) {
    healthPillText = (await healthPill.textContent()).trim();
  }
  console.log(`AI Health Pill (.ai-health-pill): ${healthPillText ? `✅ "${healthPillText}"` : '❌ Missing'}`);

  const headerActions = await page.$('.ai-header-actions');
  console.log(`AI Header Actions (.ai-header-actions): ${headerActions ? '✅ Present' : '❌ Missing'}`);

  let buttonTexts = [];
  if (headerActions) {
    const buttons = await headerActions.$$('button');
    for (const b of buttons) {
      buttonTexts.push((await b.textContent()).trim());
    }
    console.log(`  Buttons present: ${buttonTexts.join(' | ')}`);
  }

  // --- Core Interaction Audits ---
  console.log('\n--- 3. Core Interaction Audits ---');
  const edgeTab = await page.$('#ai-chat-edge-tab');
  const drawer = await page.$('#ai-chat-drawer');
  const dockBtn = await page.$('#chat-card-dock-btn');

  let drawerTogglePass = false;
  if (edgeTab && drawer) {
    const initiallyHidden = await drawer.evaluate(el => el.classList.contains('hidden'));
    console.log(`  Drawer initially hidden: ${initiallyHidden ? '✅ YES' : '❌ NO'}`);

    // Click edge tab to open
    await edgeTab.click();
    await page.waitForTimeout(600);
    const openedState = await drawer.evaluate(el => !el.classList.contains('hidden'));
    console.log(`  Drawer opened after edge tab click: ${openedState ? '✅ YES' : '❌ NO'}`);

    // Capture drawer open state snapshot
    const brainDir = 'C:\\Users\\a1634\\.gemini\\antigravity\\brain\\c3911b7b-30f8-471b-8cab-1975c986e8d0';
    if (!fs.existsSync(brainDir)) {
      fs.mkdirSync(brainDir, { recursive: true });
    }
    const drawerScreenshotPath = path.join(brainDir, 'stage4a_ambient_drawer_open.png');
    await page.screenshot({ path: drawerScreenshotPath, fullPage: false });
    console.log(`  📸 Drawer snapshot saved: ${drawerScreenshotPath}`);

    // Click dock button to close
    if (dockBtn) {
      await dockBtn.click();
      await page.waitForTimeout(600);
      const closedState = await drawer.evaluate(el => el.classList.contains('hidden'));
      console.log(`  Drawer closed after dock button click: ${closedState ? '✅ YES' : '❌ NO'}`);
      drawerTogglePass = initiallyHidden && openedState && closedState;
    }
  }

  // Test 7-Day Stories toggle
  console.log('\n--- 4. Secondary Action & Cluster Verification ---');
  const storiesBtn = await page.$('#ai-stories-toggle-btn');
  let storiesTogglePass = false;
  if (storiesBtn) {
    await storiesBtn.click();
    await page.waitForTimeout(800);
    const storiesPanel = await page.$('#ai-stories-cluster-panel');
    const isExpanded = await storiesPanel.evaluate(el => !el.classList.contains('collapsed'));
    console.log(`  7-Day Stories Panel expanded: ${isExpanded ? '✅ YES' : '❌ NO'}`);
    // collapse it back
    await storiesBtn.click();
    await page.waitForTimeout(400);
    storiesTogglePass = isExpanded;
  }

  // Test Chat Pulse Tab Bar
  let tabsPass = false;
  const chatPulseTabs = await page.$$('#chat-pulse-tabs-bar .chat-pulse-tab');
  console.log(`  Chat Pulse Tabs count: ${chatPulseTabs.length}`);
  if (chatPulseTabs.length > 1) {
    await chatPulseTabs[1].click(); // click second tab (e.g. dev)
    await page.waitForTimeout(400);
    const tab1Active = await chatPulseTabs[1].evaluate(el => el.classList.contains('active'));
    console.log(`  Chat Pulse Tab [1] clicked & activated: ${tab1Active ? '✅ YES' : '❌ NO'}`);
    await chatPulseTabs[0].click(); // reset back to all
    await page.waitForTimeout(400);
    tabsPass = tab1Active;
  }

  // --- Step 3: Produce Primary Physical Screenshot ---
  console.log('\n--- 5. Primary Full-Page High-Res Screenshot ---');
  const targetScreenshot = 'C:\\Users\\a1634\\.gemini\\antigravity\\brain\\c3911b7b-30f8-471b-8cab-1975c986e8d0\\stage4a_ambient_verified.png';
  await page.screenshot({ path: targetScreenshot, fullPage: true });
  const stat = fs.statSync(targetScreenshot);
  console.log(`  📸 Primary screenshot written: ${targetScreenshot} (${(stat.size / 1024).toFixed(1)} KB)`);

  const pass = (
    localApiErrors.length === 0 &&
    jsRuntimeErrors.length === 0 &&
    pageErrors.length === 0 &&
    aiOutageBanners.length === 0 &&
    Boolean(healthPillText) &&
    drawerTogglePass &&
    storiesTogglePass &&
    tabsPass &&
    stat.size > 0
  );

  const summary = {
    pass,
    localApiHealth: localApiErrors.length === 0 ? '100% PASS' : 'FAIL',
    jsRuntimeHealth: jsRuntimeErrors.length === 0 ? '0 ERRORS (PASS)' : 'FAIL',
    pageCrashes: pageErrors.length === 0 ? '0 CRASHES (PASS)' : 'FAIL',
    outageBannerClean: aiOutageBanners.length === 0 ? 'CLEAN (PASS)' : 'FAIL',
    healthPillText,
    headerActionsButtons: buttonTexts,
    drawerTogglePass: drawerTogglePass ? 'PASS' : 'FAIL',
    storiesTogglePass: storiesTogglePass ? 'PASS' : 'FAIL',
    tabsPass: tabsPass ? 'PASS' : 'FAIL',
    primaryScreenshot: targetScreenshot,
    screenshotSizeKb: (stat.size / 1024).toFixed(1)
  };

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📊 Verification Summary:');
  console.log(JSON.stringify(summary, null, 2));
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  await browser.close();

  if (!pass) {
    process.exit(1);
  }
}

runStage4AVerification().catch(err => {
  console.error('Audit execution error:', err);
  process.exit(1);
});
