import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { installMapStub } from "./support/mapStub";
import { SAVE_STORAGE_KEY } from "./support/app";

// Two browsers, one room: `vite preview` serves the same room API as the
// deployed function, with rooms in memory (scripts/roomApiPlugin.ts).

const POLL_TIMEOUT_MS = 15_000;
/** Inside the seeded eight-turn match (playwright.config.ts ROOM_TEST_SEED). */
const RELOAD_AT_STEP = 3;
const SHOTS = process.env.VERSUS_SHOTS;

let rooms = 0;
/** Unique per test and worker, so parallel projects never meet in one room. */
function passphrase(): string {
  rooms += 1;
  return `e2e ${process.pid} ${Date.now()} ${rooms}`;
}

interface Player {
  readonly context: BrowserContext;
  readonly page: Page;
}

async function openPlayer(browser: Browser, baseURL: string, contextOptions: object): Promise<Player> {
  const context = await browser.newContext({ ...contextOptions, baseURL, reducedMotion: "reduce", locale: "ja-JP" });
  await installMapStub(context, baseURL);
  const page = await context.newPage();
  return { context, page };
}

async function enter(page: Page, name: string, phrase?: string): Promise<void> {
  if (phrase !== undefined) await page.getByLabel("合言葉").fill(phrase);
  await page.getByLabel(/あなたの名前/).fill(name);
  await page.getByRole("button", { name: "入室する" }).click();
}

const board = (page: Page, who: "self" | "rival"): Locator => page.locator(`[data-player=${who}]`);
const rollButton = (page: Page): Locator => page.locator(".versus-panel__roll button");
const result = (page: Page): Locator => page.locator(".versus-result");

/** Both players' station, line, count and items stay in view above the adjustment sheet. */
async function expectScoreboardClear(page: Page): Promise<void> {
  const boxes = await page.evaluate(() => {
    const board = document.querySelector(".versus-board")?.getBoundingClientRect();
    const sheet = document.querySelector(".item-adjustment")?.getBoundingClientRect();
    return board && sheet && { boardTop: board.top, boardBottom: board.bottom, boardRight: board.right, sheetTop: sheet.top, sheetLeft: sheet.left };
  });
  if (!boxes) return; // The time limit closed the sheet meanwhile.
  expect(boxes.boardTop).toBeGreaterThanOrEqual(0);
  expect(boxes.boardBottom <= boxes.sheetTop + 1 || boxes.boardRight <= boxes.sheetLeft + 1).toBe(true);
}

/** One step for this page if it may act; dialogs take their first legal answer. */
async function actIfPossible(page: Page): Promise<boolean> {
  const adjust = page.getByRole("button", { name: "そのまま続ける" });
  if (await adjust.isVisible()) {
    await expectScoreboardClear(page);
    await shot(page, "adjust");
    await adjust.click({ timeout: 2_000 }).catch(() => undefined);
    return true;
  }
  const discard = page.locator(".item-discard");
  if (await discard.isVisible()) {
    await shot(page, "discard");
    await discard.getByRole("radio").last().check({ force: true, timeout: 2_000 }).catch(() => undefined);
    await discard.locator(".item-discard__confirm").click({ timeout: 2_000 }).catch(() => undefined);
    return true;
  }
  const roll = page.locator('.versus-panel__roll button[aria-disabled="false"]');
  if (!await roll.isVisible()) return false;
  await roll.click({ timeout: 2_000 }).catch(() => undefined);
  return true;
}

async function playToEnd(pages: readonly Page[], everyStep?: () => Promise<void>): Promise<void> {
  await expect(async () => {
    for (const page of pages) await actIfPossible(page);
    await everyStep?.();
    for (const page of pages) expect(await result(page).isVisible()).toBe(true);
  }).toPass({ intervals: [50], timeout: 110_000 });
}

async function boardText(page: Page, who: "self" | "rival"): Promise<string[]> {
  const player = board(page, who);
  return [
    await player.locator(".versus-player__station strong").innerText(),
    await player.locator(".versus-player__line").innerText(),
    await player.locator(".versus-player__count").innerText(),
    await player.locator(".versus-player__items").innerText(),
  ];
}

/** Self-contained: Playwright serializes the callback into the page. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (value ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.describe("two-player match", () => {
  test.use({ actionTimeout: 10_000 });

  test("plays together to the end on two phones, through reload, sleep and a rematch @layout", async ({ page: ana, browser, baseURL, contextOptions }) => {
    test.setTimeout(150_000);
    const phrase = passphrase();
    await ana.goto("/");
    const soloSave = await ana.evaluate((key) => localStorage.getItem(key), SAVE_STORAGE_KEY);
    await shot(ana, "title");
    await ana.getByRole("button", { name: "2人で対戦" }).click();
    await shot(ana, "entry");
    await enter(ana, "あな", phrase);
    await expect(ana.getByRole("heading", { name: "対戦の準備" })).toBeVisible();
    await shot(ana, "lobby");

    // The invite link fills in the passphrase and then leaves the address bar.
    const ben = await openPlayer(browser, baseURL!, { ...contextOptions, viewport: ana.viewportSize() });
    await ben.page.goto(`/#versus=${encodeURIComponent(phrase)}`);
    await expect(ben.page.getByLabel("合言葉")).toHaveValue(phrase);
    expect(new URL(ben.page.url()).hash).toBe("");
    await enter(ben.page, "べん");
    await expect(ana.getByText("べん", { exact: true })).toBeVisible({ timeout: POLL_TIMEOUT_MS });

    const cat = await openPlayer(browser, baseURL!, contextOptions);
    await cat.page.goto(`/#versus=${encodeURIComponent(phrase)}`);
    await enter(cat.page, "3人目");
    await expect(cat.page.getByRole("alert")).toContainText("すでに2人います");
    await cat.context.close();

    await expect(ben.page.getByRole("radio", { name: "30区間" })).toBeChecked();
    await ana.getByRole("button", { name: "準備OK" }).click();
    await ben.page.getByRole("button", { name: "準備OK" }).click();
    for (const page of [ana, ben.page]) await expect(rollButton(page)).toHaveAttribute("aria-disabled", "false", { timeout: POLL_TIMEOUT_MS });

    // Nothing moves until both have rolled.
    await rollButton(ana).click();
    await expect(ana.getByText("が振るのを待っています")).toBeVisible();
    await expect(board(ana, "self")).toHaveAttribute("data-turn", "0");
    await ben.page.reload();
    await rollButton(ben.page).click();
    for (const page of [ana, ben.page]) {
      await expect(board(page, "self")).toHaveAttribute("data-turn", "1", { timeout: POLL_TIMEOUT_MS });
      await expect(board(page, "rival")).toHaveAttribute("data-turn", "1", { timeout: POLL_TIMEOUT_MS });
      await expect(page.locator(".map-opponent")).toBeAttached();
    }

    // A dropped connection only delays the turn.
    await ben.context.setOffline(true);
    await expect(async () => { await actIfPossible(ana); await expect(ben.page.getByText("通信が切れました")).toBeVisible({ timeout: 500 }); })
      .toPass({ timeout: POLL_TIMEOUT_MS });
    await ben.context.setOffline(false);

    // A sleeping phone stops asking; on waking it shows the game as it stands.
    await setHidden(ben.page, true);
    const asleepAt = await board(ben.page, "self").getAttribute("data-turn");
    await expect(async () => { await actIfPossible(ana); expect(await ana.getByText("が振るのを待っています").isVisible()).toBe(true); })
      .toPass({ timeout: POLL_TIMEOUT_MS });
    await expect(board(ben.page, "self")).toHaveAttribute("data-turn", asleepAt!);
    await setHidden(ben.page, false);

    let steps = 0;
    await playToEnd([ana, ben.page], async () => {
      steps += 1;
      if (steps !== RELOAD_AT_STEP) return;
      await shot(ana, "match");
      const before = Number(await board(ana, "self").getAttribute("data-turn"));
      await ana.reload();
      await expect(board(ana, "self")).toBeVisible({ timeout: POLL_TIMEOUT_MS });
      expect(Number(await board(ana, "self").getAttribute("data-turn"))).toBeGreaterThanOrEqual(before);
    });
    expect(steps).toBeGreaterThan(RELOAD_AT_STEP);
    await shot(ana, "result");
    // Both screens agree on every fact of both players.
    expect(await boardText(ana, "self")).toEqual(await boardText(ben.page, "rival"));
    expect(await boardText(ana, "rival")).toEqual(await boardText(ben.page, "self"));
    await expect(board(ana, "self").locator(".versus-player__count strong")).toHaveText("30");
    await expect(board(ana, "self").locator(".versus-player__station strong")).toHaveText("新橋");
    await expect(ana.getByRole("heading", { name: "あなたの勝ち！" })).toBeVisible();
    const winners = await Promise.all([ana, ben.page].map((page) => result(page).getAttribute("data-winner")));
    expect(winners[0]).toBe(winners[1]);
    expect(await board(ana, "self").getAttribute("data-turn")).toBe(await board(ana, "rival").getAttribute("data-turn"));

    await ana.getByRole("button", { name: "もう一度" }).click();
    await expect(ben.page.getByText("再戦を待っています")).toBeVisible({ timeout: POLL_TIMEOUT_MS });
    await ben.page.getByRole("button", { name: "もう一度" }).click();
    for (const page of [ana, ben.page]) {
      await expect(board(page, "self")).toHaveAttribute("data-turn", "0", { timeout: POLL_TIMEOUT_MS });
      await expect(rollButton(page)).toHaveAttribute("aria-disabled", "false", { timeout: POLL_TIMEOUT_MS });
    }
    expect(await ana.evaluate((key) => localStorage.getItem(key), SAVE_STORAGE_KEY)).toBe(soloSave);

    // Nobody presses anything: the time limit rolls for both.
    for (const page of [ana, ben.page]) await expect(board(page, "self")).toHaveAttribute("data-turn", "1", { timeout: 40_000 });
    await ben.context.close();
  });

  test("races without waiting for the other player @layout", async ({ page: ana, browser, baseURL, contextOptions }) => {
    test.setTimeout(150_000);
    const phrase = passphrase();
    const ben = await openPlayer(browser, baseURL!, { ...contextOptions, viewport: ana.viewportSize() });
    for (const [page, name] of [[ana, "あな"], [ben.page, "べん"]] as const) {
      await page.goto("/");
      await page.getByRole("button", { name: "2人で対戦" }).click();
      await enter(page, name, phrase);
    }
    await ana.getByRole("radio", { name: "早い者勝ち" }).click();
    await expect(ben.page.getByRole("radio", { name: "早い者勝ち" })).toBeChecked({ timeout: POLL_TIMEOUT_MS });
    await ana.getByRole("radio", { name: "10区間" }).click();
    await expect(ben.page.getByRole("radio", { name: "10区間" })).toBeChecked({ timeout: POLL_TIMEOUT_MS });
    await ana.getByRole("button", { name: "準備OK" }).click();
    await ben.page.getByRole("button", { name: "準備OK" }).click();
    await expect(rollButton(ana)).toHaveAttribute("aria-disabled", "false", { timeout: POLL_TIMEOUT_MS });
    // Ben never rolls, and Ana still finishes.
    await expect(async () => {
      await actIfPossible(ana);
      expect(await result(ana).isVisible()).toBe(true);
    }).toPass({ intervals: [50], timeout: 110_000 });
    await expect(ana.getByRole("heading", { name: "あなたの勝ち！" })).toBeVisible();
    await expect(ben.page.getByRole("heading", { name: "あなさんの勝ち" })).toBeVisible({ timeout: POLL_TIMEOUT_MS });
    await expect(board(ben.page, "self")).toHaveAttribute("data-turn", "0");
    await ben.context.close();
  });
});
