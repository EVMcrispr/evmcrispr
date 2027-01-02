import { expect, type Page, test } from "@playwright/test";
import { installWallet, wallet } from "./helpers/wallet";

const desktop = { width: 1440, height: 900 };
// The burn address: checksummed, never called (the wallet is a stub).
const TARGET = "0x000000000000000000000000000000000000dEaD";
const TWO_TRANSACTIONS = `# Two steps\nexec ${TARGET} "ping()"\nexec ${TARGET} "pong()"`;

async function setScript(page: Page, script: string) {
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(script);
}

const card = (page: Page) => page.locator('[id^="run-"]').last();
const pinned = (page: Page) =>
  page.getByRole("list", { name: "Unfinished runs" });
const execute = (page: Page) =>
  page.getByRole("button", { name: "Run", exact: true });

/** Opens another space in this tab, and comes back to `id`. */
async function leave(page: Page) {
  // A new space is made from the list of spaces.
  await page.getByRole("tab", { name: "Spaces" }).click();
  await page.getByRole("button", { name: "Back to Spaces" }).click();
  await page.getByRole("button", { name: "New space", exact: true }).click();
  await expect(page.locator(".monaco-editor .view-lines")).toContainText(
    "Example",
  );
}
async function comeBack(page: Page, title: string) {
  await page.getByRole("tab", { name: "Spaces" }).click();
  await page.getByRole("button", { name: "Spaces" }).click();
  await page
    .getByRole("list", { name: "Spaces" })
    .getByRole("button", { name: new RegExp(`^${title}`) })
    .click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(desktop);
});

test("a run is a card that survives a reload", async ({ page }) => {
  await page.goto("/");
  await setScript(page, "# Card\nprint hello-from-run");
  await execute(page).click();
  await expect(card(page)).toContainText("hello-from-run");
  await expect(card(page)).toContainText("Done");
  await page.reload();
  await page.getByRole("tab", { name: "Spaces" }).click();
  // The page starts with a clean timeline: the run is asked for.
  await page.getByRole("button", { name: /previous entr/ }).click();
  await expect(card(page)).toContainText("Run");
  await expect(card(page)).toContainText("hello-from-run");
  await card(page).getByRole("button", { name: "View script" }).click();
  await expect(page.getByRole("status").first()).toContainText(
    "Viewing a revision",
  );
});

test("a run keeps its end when the page is reloaded the moment it says Done", async ({
  page,
}) => {
  await page.goto("/");
  await setScript(page, "# Card\nprint hello-from-run");
  await page.evaluate(() => {
    const look = new MutationObserver(() => {
      const cards = document.querySelectorAll('[id^="run-"]');
      if (/Done/.test(cards[cards.length - 1]?.textContent ?? "")) {
        look.disconnect();
        sessionStorage.setItem("reloaded", "1");
        location.reload();
      }
    });
    look.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await execute(page).click();
  await page.waitForFunction(() => sessionStorage.getItem("reloaded") === "1");
  await page.waitForLoadState("load");
  await page.getByRole("tab", { name: "Spaces" }).click();
  await page.getByRole("button", { name: /previous entr/ }).click();
  await expect(card(page)).toContainText("hello-from-run");
  await expect(card(page)).toContainText("Done");
});

test("a second tab shows the run and refuses to start one; closing the first interrupts it", async ({
  context,
}) => {
  await installWallet(context);
  const first = await context.newPage();
  await first.setViewportSize(desktop);
  await first.goto("/");
  await wallet(first).connected();
  await setScript(first, TWO_TRANSACTIONS);
  await execute(first).click();
  await expect.poll(() => wallet(first).waiting()).toBe(1);

  const second = await context.newPage();
  await second.setViewportSize(desktop);
  await second.goto(first.url());
  await expect(pinned(second)).toContainText("in another tab");
  await expect(execute(second)).toBeDisabled();
  await expect(card(second)).toContainText("Waiting for wallet…");

  // The tab running it goes away: the browser releases its locks.
  await first.close();
  await expect(card(second)).toContainText("Interrupted");
  await expect(card(second)).toContainText("Stopped following");
  await expect(execute(second)).toBeEnabled();
});

test("leaving the space holds the next wallet request; declining pauses; Resume asks again; Cancel ends", async ({
  context,
  page,
}) => {
  await installWallet(context);
  await page.goto("/");
  await wallet(page).connected();
  await setScript(page, TWO_TRANSACTIONS);
  await execute(page).click();
  await expect.poll(() => wallet(page).waiting()).toBe(1);
  await expect(card(page)).toContainText("Waiting for wallet…");

  // The prompt of the first step is open; the user goes to another space
  // and confirms it there.
  await leave(page);
  await wallet(page).confirm();
  await comeBack(page, "Two steps");
  await expect(card(page)).toContainText("Paused: you opened another space");
  await expect(card(page)).toContainText("Confirmed in block 16");
  // Before Resume is pressed: what it will send, and to whom.
  const held = card(page).getByRole("group", { name: "Held action" });
  await expect(held).toContainText("Contract call");
  await expect(held).toContainText(TARGET);
  await expect(held).toContainText("Ethereum");
  await expect(held.getByRole("button", { name: "Resume" })).toBeVisible();
  // The second step is held: its box says so, and the wallet saw nothing.
  await expect(
    card(page).getByText("Paused", { exact: true }).first(),
  ).toBeVisible();
  expect(await wallet(page).prompts()).toBe(1);
  // It never resumes by itself.
  await page.waitForTimeout(500);
  expect(await wallet(page).prompts()).toBe(1);
  await expect(pinned(page)).toContainText("Run Paused");

  await card(page).getByRole("button", { name: "Resume" }).click();
  await expect.poll(() => wallet(page).prompts()).toBe(2);
  await expect(card(page)).toContainText("Waiting for wallet…");

  await wallet(page).decline();
  await expect(card(page)).toContainText("Paused: you declined in your wallet");
  await expect(card(page)).toContainText("Declined in wallet");
  await expect(
    page.getByRole("button", { name: "Resume" }).first(),
  ).toBeVisible();

  // Resume shows the same request again.
  await card(page).getByRole("button", { name: "Resume" }).click();
  await expect.poll(() => wallet(page).prompts()).toBe(3);
  await wallet(page).decline();
  await expect(card(page)).toContainText("Paused: you declined in your wallet");

  // Cancel hands the refusal to the script and ends the run.
  await card(page).getByRole("button", { name: "Cancel" }).click();
  await expect(card(page)).toContainText("Cancelled");
  await expect(card(page)).toContainText("Rejected in wallet");
  await expect(pinned(page)).toHaveCount(0);
  await expect(execute(page)).toBeVisible();
  expect(await wallet(page).prompts()).toBe(3);
});

test("the list of spaces marks a space whose run is paused", async ({
  context,
  page,
}) => {
  await installWallet(context);
  await page.goto("/");
  await wallet(page).connected();
  await setScript(page, TWO_TRANSACTIONS);
  await execute(page).click();
  await expect.poll(() => wallet(page).waiting()).toBe(1);
  await wallet(page).decline();
  await expect(card(page)).toContainText("Paused: you declined in your wallet");
  await page.getByRole("button", { name: "Spaces" }).click();
  await expect(page.getByRole("list", { name: "Spaces" })).toContainText(
    "run paused",
  );
});

test("hovering over a command shows the boxes of its run, and none once the script changed", async ({
  context,
  page,
}) => {
  await installWallet(context);
  await page.goto("/");
  await wallet(page).connected();
  await setScript(
    page,
    `# Hover\nloop $i of [1 2] (\nexec ${TARGET} "ping()"\n)`,
  );
  await execute(page).click();
  for (const _ of [1, 2]) {
    await expect.poll(() => wallet(page).waiting()).toBe(1);
    await wallet(page).confirm();
  }
  await expect(card(page)).toContainText("Done");

  const line = page
    .locator(".monaco-editor .view-line")
    .filter({ hasText: "ping()" });
  const point = () => line.hover({ position: { x: 12, y: 8 } });
  const hover = page.locator("[widgetid='evmcrispr.taskHover']");
  await point();
  await expect(hover.locator("[data-entry-state=done]")).toBeVisible();
  await expect(hover).toContainText("2 of 2");
  await hover.getByRole("button", { name: "Previous" }).click();
  await expect(hover).toContainText("1 of 2");
  // It stays for as long as the pointer is on it.
  await page.waitForTimeout(800);
  // All of it is in sight, on the first lines too.
  const [shown, area] = await Promise.all([
    hover.boundingBox(),
    page.locator(".monaco-editor").first().boundingBox(),
  ]);
  expect(shown!.y).toBeGreaterThanOrEqual(area!.y);
  expect(shown!.x + shown!.width).toBeLessThanOrEqual(area!.x + area!.width);
  await expect(hover).toContainText("1 of 2");
  if (process.env.HOVER_SHOT)
    await page.screenshot({ path: process.env.HOVER_SHOT });

  // Another text than the one that ran: its lines are not the run's.
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" --value 1");
  await page.mouse.move(0, 0);
  await point();
  // Its documentation is shown, in Monaco's own hover.
  await expect(page.locator(".monaco-hover:visible").first()).toBeVisible();
  await expect(hover).toHaveCount(0);
});

test("the read-only script, on a phone too, shows the boxes of its run with what a command does", async ({
  context,
  page,
}) => {
  await installWallet(context);
  await page.goto("/");
  await wallet(page).connected();
  await setScript(
    page,
    `# Tap\nloop $i of [1 2] (\nexec ${TARGET} "ping()"\n)\nprint done`,
  );
  await execute(page).click();
  for (const _ of [1, 2]) {
    await expect.poll(() => wallet(page).waiting()).toBe(1);
    await wallet(page).confirm();
  }
  await expect(card(page)).toContainText("Done");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open space" }).click();
  await page.getByRole("button", { name: /Updated/ }).click();
  const word = (text: string) =>
    page
      .locator(".evml-viewer .evml-hover-target")
      .filter({ hasText: new RegExp(`^${text}$`) });
  const hover = page.locator(".evml-hover-popover");

  await word("exec").click();
  await expect(hover.locator("[data-entry-state=done]")).toBeVisible();
  await expect(hover).toContainText("2 of 2");
  // Its documentation comes after it.
  await expect(hover).toContainText("Open in docs");
  await hover.getByRole("button", { name: "Previous" }).click();
  await expect(hover).toContainText("1 of 2");
  const shown = (await hover.boundingBox())!;
  expect(shown.x).toBeGreaterThanOrEqual(0);
  expect(shown.x + shown.width).toBeLessThanOrEqual(390);
  if (process.env.HOVER_SHOT)
    await page.screenshot({ path: process.env.HOVER_SHOT });

  // A command that made no box has its documentation alone.
  await page.keyboard.press("Escape");
  await expect(hover).toHaveCount(0);
  await word("loop").click();
  await expect(hover).toContainText("Open in docs");
  await expect(hover.locator("[data-entry-state]")).toHaveCount(0);
});
