#!/usr/bin/env node
/**
 * Full Playwright E2E + Multi-Viewport (375/390/414px) + 150% Font Zoom + 10s Offline Drop
 * Verification Suite for Task 2 (#1807): Candidate H5.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pwRoot = process.env.PW_NODE_MODULES || path.resolve(process.cwd(), ".cache/pw_tools/node_modules");
const { chromium } = require(path.join(pwRoot, "playwright"));

const BASE_URL = process.env.H5_BASE_URL || "http://127.0.0.1:28070";
const OUT_DIR = process.env.E2E_OUT_DIR || path.resolve("tasks/rider_1807_candidate_h5/e2e_playwright/artifacts");
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

fs.mkdirSync(OUT_DIR, { recursive: true });

async function assertAiBannerVisible(page, label) {
  const banner = page.getByTestId("ai-disclosure-banner");
  await banner.waitFor({ state: "visible", timeout: 5000 });
  const text = (await banner.innerText()).trim();
  if (!text.includes("本服务由 AI 提供") || !text.includes("转人工")) {
    throw new Error(`[${label}] AI banner missing mandatory text: ${text}`);
  }
}

async function assertZeroHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }));
  if (metrics.scrollWidth > metrics.clientWidth + 1) {
    throw new Error(`[${label}] Horizontal overflow detected: ${JSON.stringify(metrics)}`);
  }
  return metrics;
}

async function main() {
  const launchOpts = { headless: true };
  if (fs.existsSync(CHROME_PATH)) launchOpts.executablePath = CHROME_PATH;
  const browser = await chromium.launch(launchOpts);
  const report = { base_url: BASE_URL, checks: [], screenshots: [], passed: true };

  try {
    // 1. Multi-viewport (375, 390, 414) + 150% font zoom check on Consent screen (AC 5)
    for (const width of [375, 390, 414]) {
      const ctx = await browser.newContext({ viewport: { width, height: 812 } });
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/?source_channel=boss_zhipin`, { waitUntil: "networkidle" });
      await assertAiBannerVisible(page, `consent_${width}px`);
      const m = await assertZeroHorizontalOverflow(page, `consent_${width}px`);
      const shot = path.join(OUT_DIR, `consent_${width}px.png`);
      await page.screenshot({ path: shot, fullPage: true });
      report.screenshots.push(path.basename(shot));
      report.checks.push({ name: `viewport_${width}px_zero_overflow`, passed: true, metrics: m });

      if (width === 375) {
        // Test 150% font scaling overflow resistance (AC 5)
        await page.addStyleTag({ content: "html { font-size: 150% !important; }" });
        await page.waitForTimeout(150);
        const mZoom = await assertZeroHorizontalOverflow(page, "consent_375px_zoom150");
        const zoomShot = path.join(OUT_DIR, "consent_375px_zoom150.png");
        await page.screenshot({ path: zoomShot, fullPage: true });
        report.screenshots.push(path.basename(zoomShot));
        report.checks.push({ name: "font_zoom_150pct_zero_overflow", passed: true, metrics: mZoom });
      }
      await ctx.close();
    }

    // 2. Main end-to-end journey: blocked start without consent -> refusal exit -> consent -> 7 slots
    //    -> 10s offline drop + reconnect replay -> policy citation -> station booking -> result -> withdraw wipes localStorage!
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE_URL}/?source_channel=kuaishou_ad`, { waitUntil: "networkidle" });

    // 2a. Blocked start without consent checkbox (AC 1)
    await page.getByTestId("btn-start-apply").click();
    await page.getByTestId("consent-error").waitFor({ state: "visible" });
    report.checks.push({ name: "ac1_blocked_without_consent", passed: true });

    // 2b. Refusal phone exit (AC 1)
    await page.getByTestId("btn-refuse-consent").click();
    await page.getByTestId("refusal-phone-view").waitFor({ state: "visible" });
    await assertAiBannerVisible(page, "refusal_screen");
    await page.getByRole("button", { name: "返回上一步" }).click();
    report.checks.push({ name: "ac1_refusal_phone_exit", passed: true });

    // 2c. Accept consent & enter chat (AC 1 & AC 2)
    await page.getByTestId("consent-checkbox").check();
    await page.getByTestId("btn-start-apply").click();
    await page.getByTestId("chat-input").waitFor({ state: "visible" });
    await assertAiBannerVisible(page, "chat_screen");

    // 2d. Policy Q&A citation card (AC 3)
    await page.getByTestId("chat-input").fill("请问上海健康证和保险政策怎么算？");
    await page.getByTestId("btn-send").click();
    await page.getByTestId("policy-citation-card").waitFor({ state: "visible" });
    report.checks.push({ name: "ac3_policy_citation_card", passed: true });

    // 2e. Partial enrollment (3 slots)
    await page.getByTestId("chat-input").fill("我叫陈志强，手机号 13812345678，1996-05 出生");
    await page.getByTestId("btn-send").click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="progress-text"]')?.textContent || "").includes("3 / 7"));
    const chatShot = path.join(OUT_DIR, "chat_progress_390px.png");
    await page.screenshot({ path: chatShot, fullPage: true });
    report.screenshots.push(path.basename(chatShot));

    // 2f. 10-second offline drop -> user sends remaining 4 slots offline -> queued -> reconnect replays -> 7/7 (AC 6)
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.getByTestId("offline-banner").waitFor({ state: "visible" });
    await page.getByTestId("chat-input").fill("我想在上海浦东新区做全职专送，自带电动车");
    await page.getByTestId("btn-send").click();
    // Wait full 10 seconds while offline (strict AC 6 proof)
    await page.waitForTimeout(10100);
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.getByTestId("station-list-view").waitFor({ state: "visible", timeout: 10000 });
    await assertAiBannerVisible(page, "stations_screen");
    report.checks.push({ name: "ac6_10s_offline_drop_and_reconnect_replay", passed: true });

    // 2g. Station booking -> confirmation result page (AC 4)
    const stationsShot = path.join(OUT_DIR, "stations_390px.png");
    await page.screenshot({ path: stationsShot, fullPage: true });
    report.screenshots.push(path.basename(stationsShot));
    await page.getByTestId("btn-book-st_sh_pd_01").click();
    await page.getByTestId("booking-result-view").waitFor({ state: "visible" });
    await assertAiBannerVisible(page, "result_screen");
    const resultShot = path.join(OUT_DIR, "result_390px.png");
    await page.screenshot({ path: resultShot, fullPage: true });
    report.screenshots.push(path.basename(resultShot));
    report.checks.push({ name: "ac4_station_booking_and_result", passed: true });

    // 2h. Privacy center 4 self-service rights -> withdraw wipes localStorage & resets session (AC 4)
    await page.getByTestId("btn-result-privacy").click();
    await page.getByTestId("privacy-center-view").waitFor({ state: "visible" });
    await assertAiBannerVisible(page, "privacy_screen");
    await page.getByTestId("btn-dsr-access").click();
    await page.getByTestId("my-data-json").waitFor({ state: "visible" });
    await page.getByTestId("btn-dsr-withdraw").click();
    await page.getByTestId("consent-checkbox").waitFor({ state: "visible" });
    const storedAfterWithdraw = await page.evaluate(() => window.localStorage.getItem("rider_h5_session_v1"));
    if (storedAfterWithdraw !== null) {
      throw new Error(`localStorage was NOT cleared after withdraw: ${storedAfterWithdraw}`);
    }
    report.checks.push({ name: "ac4_privacy_withdraw_clears_localstorage", passed: true });

    await ctx.close();
  } catch (err) {
    report.passed = false;
    report.error = String(err?.stack || err);
    throw err;
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(OUT_DIR, "e2e_1807_report.json"), JSON.stringify(report, null, 2) + "\n", "utf-8");
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
