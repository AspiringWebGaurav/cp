import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ARTIFACT_DIR = path.resolve('test-results');

function captureErrors(page: Page) {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (
        !text.includes('favicon.ico') &&
        !text.includes('net::ERR_FAILED') &&
        !text.includes('net::ERR_CONNECTION_REFUSED')
      ) {
        errors.push(`[Console] ${text}`);
      }
    }
  });
  page.on('pageerror', (err) => {
    errors.push(`[PageError] ${err.message}`);
  });
  return errors;
}

async function assertVersionGeometryNonOverlapping(page: Page) {
  await page.waitForTimeout(380);
  const metrics = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="cp-app-version"]') as HTMLElement | null;
    const badge = document.querySelector('[data-testid="cp-version-badge"]') as HTMLElement | null;
    const stage = document.querySelector('[data-testid="cp-version-stage"]') as HTMLElement | null;
    const stageSpan = stage?.querySelector('span') as HTMLElement | null;
    if (!row || !badge || !stage) {
      return { ready: false, fitsRow: false, noOverlap: false, notTruncated: false };
    }
    const rowRect = row.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    return {
      ready: true,
      fitsRow:
        badgeRect.left >= rowRect.left &&
        stageRect.right <= rowRect.right + 1 &&
        badgeRect.top >= rowRect.top - 1 &&
        stageRect.bottom <= rowRect.bottom + 1,
      noOverlap: badgeRect.right + 4 <= stageRect.left,
      notTruncated: stageSpan ? stageSpan.scrollWidth <= stageSpan.clientWidth + 1 : true,
      badgeLeftOffset: badgeRect.left - rowRect.left,
    };
  });

  expect(metrics.ready).toBe(true);
  expect(metrics.fitsRow).toBe(true);
  expect(metrics.noOverlap).toBe(true);
  expect(metrics.notTruncated).toBe(true);
  expect(metrics.badgeLeftOffset).toBeLessThanOrEqual(24);
}

test.describe('CP — Downex/GPN UI-Open Only OTA Lifecycle & Dynamic App Version UI', () => {
  test.beforeAll(() => {
    if (!fs.existsSync(ARTIFACT_DIR)) {
      fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    }
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {}
    });
  });

  test('1. Compact 600x206 layout fits zero-scroll & keeps only passive APP VERSION v0.0.1 left of Settings gear (no Check updates button)', async ({
    page,
  }) => {
    const errors = captureErrors(page);
    let releaseHits = 0;

    await page.route('**/api/v1/releases/cp/latest*', async (route) => {
      releaseHits += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: '0.0.1', no_release: true }),
      });
    });

    await page.setViewportSize({ width: 600, height: 206 });
    await page.goto('/');
    await page.waitForSelector('[data-testid="cp-app-version"]', { timeout: 10000 });

    // Wait past initial silent boot check
    await expect.poll(() => releaseHits, { timeout: 4000 }).toBeGreaterThanOrEqual(1);

    // 1. Verify exact 600x206 viewport has zero scroll overflow
    const overflow = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
    }));
    expect(overflow.scrollW).toBeLessThanOrEqual(overflow.clientW);
    expect(overflow.scrollH).toBeLessThanOrEqual(overflow.clientH);

    // 2. Verify passive unclickable APP VERSION row placed cleanly in header left of Settings gear & NO Check updates button
    await expect(page.getByTestId('check-updates-btn')).toHaveCount(0);
    await expect(page.getByText(/Check updates/i)).toHaveCount(0);

    const versionRow = page.getByTestId('cp-app-version');
    await expect(versionRow).toBeVisible();
    await expect(versionRow).toHaveClass(/cursor-default/);
    const tagName = await versionRow.evaluate((el) => el.tagName.toLowerCase());
    expect(tagName).toBe('div');
    await expect(versionRow).toContainText('APP VERSION');
    await expect(versionRow).toContainText('v0.0.1');

    const headerGeometry = await page.evaluate(() => {
      const brand = document.querySelector('a[href="https://cp.apps.gauravpatil.site"]')?.getBoundingClientRect();
      const ver = document.querySelector('[data-testid="cp-app-version"]')?.getBoundingClientRect();
      const label = document.querySelector('[data-testid="cp-app-version-label"]')?.getBoundingClientRect();
      const badge = document.querySelector('[data-testid="cp-version-badge"]')?.getBoundingClientRect();
      const gear = document.querySelector('[data-testid="header-settings-btn"]')?.getBoundingClientRect();
      if (!brand || !ver || !label || !badge || !gear) return null;
      return {
        sameHeaderBand: Math.abs(ver.top - gear.top) <= 6,
        orderedLeftOfGear: brand.right < ver.left && ver.right <= gear.left,
        idleLabelToBadgeGap: badge.left - label.right,
      };
    });
    expect(headerGeometry?.sameHeaderBand).toBe(true);
    expect(headerGeometry?.orderedLeftOfGear).toBe(true);
    expect(headerGeometry?.idleLabelToBadgeGap).toBeGreaterThanOrEqual(4);
    expect(headerGeometry?.idleLabelToBadgeGap).toBeLessThanOrEqual(10);

    // Silent boot check up-to-date must NEVER show UP TO DATE or stage badge
    await expect(page.getByTestId('cp-version-stage')).toHaveCount(0);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'cp-01-idle-600x206.png') });

    // Clicking APP VERSION must trigger ZERO network calls and ZERO stage display
    const hitsBeforePassiveClick = releaseHits;
    await versionRow.click();
    await page.waitForTimeout(300);
    await versionRow.click();
    await page.waitForTimeout(200);
    expect(releaseHits).toBe(hitsBeforePassiveClick);
    await expect(page.getByTestId('cp-version-stage')).toHaveCount(0);

    // 3. Toggle Settings view inside 600x206 and ensure zero overflow + AppVersionBar stays intact
    await page.getByTestId('header-settings-btn').click();
    await expect(page.getByTestId('open-uninstall-modal-btn')).toBeVisible();
    const settingsOverflow = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      clientH: document.documentElement.clientHeight,
    }));
    expect(settingsOverflow.scrollH).toBeLessThanOrEqual(settingsOverflow.clientH);
    await expect(versionRow).toBeVisible();
    await page.getByTestId('settings-back-btn').click();

    expect(errors).toEqual([]);
  });

  test('2. Strict UI-Open Only Guard: zero checks when hidden in tray or in transfer window, checks immediately on reveal', async ({
    page,
  }) => {
    const errors = captureErrors(page);
    let releaseHits = 0;

    await page.addInitScript(() => {
      (window as any).__MOCK_CP_VISIBILITY__ = 'hidden';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (window as any).__MOCK_CP_VISIBILITY__,
      });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => (window as any).__MOCK_CP_VISIBILITY__ !== 'visible',
      });
    });

    await page.route('**/api/v1/releases/cp/latest*', async (route) => {
      releaseHits += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: '0.0.1' }),
      });
    });

    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    // Fire focus/online while hidden in tray and wait past boot timer (1200ms)
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForTimeout(2400);

    // Strictly ZERO network calls when UI is hidden in tray
    expect(releaseHits).toBe(0);
    await expect(page.getByTestId('cp-version-stage')).toHaveCount(0);

    // User opens UI from tray (visibility changes to 'visible')
    await page.evaluate(() => {
      (window as any).__MOCK_CP_VISIBILITY__ = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect.poll(() => releaseHits, { timeout: 4000 }).toBe(1);
    // Same version -> stays completely silent (never shows UP TO DATE on UI-open check)
    await page.waitForTimeout(600);
    await expect(page.getByTestId('cp-version-stage')).toHaveCount(0);

    // Verify Transfer window context (?mode=transfer) skips update checks even when visible
    releaseHits = 0;
    await page.addInitScript(() => {
      (window as any).__MOCK_CP_VISIBILITY__ = 'visible';
    });
    await page.goto('/?mode=transfer');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(2000);
    expect(releaseHits).toBe(0);
    await expect(page.getByTestId('cp-app-version')).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test('3. End-to-End UI-open auto-update pipeline: 3s UPDATE AVAILABLE hold -> Downloading % + GPU bar -> VERIFYING -> QUEUED -> PATCHING -> WORKING -> RESTARTING', async ({
    page,
  }) => {
    const errors = captureErrors(page);

    await page.route('**/api/v1/releases/cp/latest*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: '0.0.2',
          notes: 'v0.0.2 performance release',
          pub_date: new Date().toISOString(),
          platforms: {
            'windows-x86_64': {
              url: 'https://gphost.eu.cc/raw/cp-dynamic-update/update0.0.2.cp.bin',
              size: 600 * 1024,
            },
          },
        }),
      });
    });

    await page.route('**/raw/cp-dynamic-update/update0.0.2.cp.bin*', async (route) => {
      await new Promise((r) => setTimeout(r, 900));
      const payload = Buffer.alloc(600 * 1024);
      payload[0] = 0x4d; // 'M'
      payload[1] = 0x5a; // 'Z'
      await route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: payload,
      });
    });

    await page.setViewportSize({ width: 600, height: 206 });
    await page.goto('/');
    await page.waitForSelector('[data-testid="cp-app-version"]', { timeout: 10000 });

    // Record observed stages & attach an active transfer hold for QUEUED testing
    await page.evaluate(() => {
      const svc = (window as any).__CP_UPDATE_SERVICE__;
      (window as any).__OBSERVED_CP_STAGES__ = [];
      (window as any).__SIMULATED_TRANSFER_ACTIVE__ = true;
      svc.setTransferBusyChecker(() => Boolean((window as any).__SIMULATED_TRANSFER_ACTIVE__));
      svc.subscribe((st: any) => {
        const list = (window as any).__OBSERVED_CP_STAGES__;
        if (list[list.length - 1] !== st.state) {
          list.push(st.state);
        }
      });
    });

    const stageEl = page.getByTestId('cp-version-stage');
    const versionRow = page.getByTestId('cp-app-version');

    // 1. UI opens -> boot check triggers -> displays UPDATE AVAILABLE cleanly without clicks
    await expect(stageEl).toHaveText('UPDATE AVAILABLE', { timeout: 5000 });
    await assertVersionGeometryNonOverlapping(page);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'cp-02-update-available.png') });

    // Holds cleanly through the 3s hold window before downloading
    await page.waitForTimeout(1400);
    await expect(stageEl).toHaveText('UPDATE AVAILABLE');

    // 2. Enters downloading % + GPU bottom progress bar
    await expect(stageEl).toHaveText(/^\d+%$/, { timeout: 5000 });
    await expect(versionRow.locator('.ota-progress-active')).toHaveCount(1);
    await expect(versionRow.locator('.ota-progress-track')).toHaveCSS('opacity', '1');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'cp-03-downloading.png') });

    // 3. Verifies FIRST, then holds in QUEUED because simulated copy/paste transfer is running
    await expect(stageEl).toHaveText('QUEUED', { timeout: 6000 });
    await assertVersionGeometryNonOverlapping(page);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'cp-04-queued.png') });

    // Confirm download + verify occurred BEFORE QUEUED
    const preQueueStates = await page.evaluate(() => (window as any).__OBSERVED_CP_STAGES__ || []);
    const availIdx = preQueueStates.indexOf('available');
    const dlIdx = preQueueStates.indexOf('downloading');
    const verIdx = preQueueStates.indexOf('verifying');
    const qIdx = preQueueStates.indexOf('queued');
    expect(availIdx).toBeGreaterThanOrEqual(0);
    expect(dlIdx).toBeGreaterThan(availIdx);
    expect(verIdx).toBeGreaterThan(dlIdx);
    expect(qIdx).toBeGreaterThan(verIdx);

    // 4. Finish active transfer -> auto-resumes into PATCHING -> WORKING -> RESTARTING
    await page.evaluate(() => {
      (window as any).__SIMULATED_TRANSFER_ACTIVE__ = false;
    });

    await expect(stageEl).toHaveText('RESTARTING', { timeout: 8000 });
    await assertVersionGeometryNonOverlapping(page);

    const finalStates = await page.evaluate(() => (window as any).__OBSERVED_CP_STAGES__ || []);
    expect(finalStates).toContain('patching');
    expect(finalStates).toContain('installing');
    expect(finalStates).toContain('restarting');

    expect(errors).toEqual([]);
  });

  test('4. All dynamic stage animations, colors, slide transforms, and GPU scaleX bars render cleanly without clipping', async ({
    page,
  }) => {
    const errors = captureErrors(page);

    // Keep automatic boot network silent so we can deterministically step every stage
    await page.route('**/api/v1/releases/cp/latest*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ version: '0.0.1' }),
      });
    });

    await page.setViewportSize({ width: 600, height: 206 });
    await page.goto('/');
    await page.waitForSelector('[data-testid="cp-app-version"]', { timeout: 10000 });

    const stageEl = page.getByTestId('cp-version-stage');
    const versionRow = page.getByTestId('cp-app-version');
    const progressFill = versionRow.locator('.ota-progress-fill');

    const stages: Array<{
      state: string;
      text: string;
      toneClass: RegExp;
      progressPct?: number;
      expectedScale?: string;
      isManualCheck?: boolean;
      shot?: string;
    }> = [
      { state: 'checking', text: 'CHECKING', toneClass: /text-zinc-600/, isManualCheck: true },
      { state: 'available', text: 'UPDATE AVAILABLE', toneClass: /text-emerald-600/ },
      { state: 'downloading', text: '45%', toneClass: /text-emerald-600/, progressPct: 45, shot: 'cp-05-45pct.png' },
      { state: 'downloading', text: '85%', toneClass: /text-emerald-600/, progressPct: 85, shot: 'cp-06-85pct.png' },
      { state: 'verifying', text: 'VERIFYING', toneClass: /text-indigo-600/, expectedScale: 'matrix(1, 0, 0, 1, 0, 0)' },
      { state: 'queued', text: 'QUEUED', toneClass: /text-amber-600/ },
      { state: 'patching', text: 'PATCHING', toneClass: /text-violet-600/, shot: 'cp-07-patching.png' },
      { state: 'installing', text: 'WORKING', toneClass: /text-sky-600/, shot: 'cp-08-working.png' },
      { state: 'restarting', text: 'RESTARTING', toneClass: /text-purple-600/, shot: 'cp-09-restarting.png' },
      { state: 'up-to-date', text: 'UP TO DATE', toneClass: /text-emerald-600/, isManualCheck: true },
      { state: 'error', text: 'FAILED', toneClass: /text-rose-600/, isManualCheck: true },
    ];

    for (const s of stages) {
      await page.evaluate((cfg) => {
        const svc = (window as any).__CP_UPDATE_SERVICE__;
        svc.setStateForTest({
          state: cfg.state,
          targetVersion: '0.0.2',
          isManualCheck: Boolean(cfg.isManualCheck),
          isSilentSync: false,
          progress: cfg.progressPct
            ? {
                downloadedBytes: cfg.progressPct * 10000,
                totalBytes: 1000000,
                percentage: cfg.progressPct,
              }
            : undefined,
        });
      }, s);

      await expect(stageEl).toHaveText(s.text, { timeout: 2000 });
      await expect(stageEl).toHaveClass(s.toneClass);
      await assertVersionGeometryNonOverlapping(page);

      if (s.progressPct !== undefined) {
        const transform = await progressFill.evaluate((el) => getComputedStyle(el).transform);
        expect(transform).not.toBe('none');
      }
      if (s.expectedScale) {
        await expect(progressFill).toHaveCSS('transform', s.expectedScale);
      }
      if (s.shot) {
        await page.screenshot({ path: path.join(ARTIFACT_DIR, s.shot) });
      }
    }

    // Reset back to idle and confirm v0.0.1 returns cleanly right and APP VERSION is visible again
    await page.evaluate(() => {
      (window as any).__CP_UPDATE_SERVICE__.resetForTest();
    });
    await expect(stageEl).toHaveCount(0, { timeout: 2000 });
    await page.waitForTimeout(350);
    await expect(page.getByTestId('cp-app-version-label')).toHaveCSS('opacity', '1');
    const returnedTransform = await page
      .getByTestId('cp-version-badge')
      .evaluate((el) => getComputedStyle(el).transform);
    expect(returnedTransform === 'none' || returnedTransform === 'matrix(1, 0, 0, 1, 0, 0)').toBe(true);

    expect(errors).toEqual([]);
  });
});
