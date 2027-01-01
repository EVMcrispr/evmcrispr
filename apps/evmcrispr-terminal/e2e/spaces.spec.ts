import { expect, type Page, test } from "@playwright/test";

const desktop = { width: 1440, height: 900 };
const lines = (page: Page) => page.locator(".monaco-editor .view-lines");

/** The Monaco surface: type through the keyboard, read through the DOM. */
async function typeAtEnd(page: Page, text: string) {
  await lines(page).first().click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

/** The id of the space on screen, from the address. */
const spaceId = (page: Page) => page.url().split("#/")[1].split("?")[0];

/** What storage holds for a space: its index record and its private marks. */
function stored(page: Page, id: string) {
  return page.evaluate(
    (id) =>
      new Promise<{ title?: string; approvedText?: string }>((resolve) => {
        const open = indexedDB.open("evmcrispr");
        open.onsuccess = () => {
          const tx = open.result.transaction(["spaces", "markers"]);
          const space = tx.objectStore("spaces").get(id);
          const markers = tx.objectStore("markers").get(id);
          tx.oncomplete = () =>
            resolve({
              title: space.result?.title,
              approvedText: markers.result?.approvedText,
            });
        };
      }),
    id,
  );
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(desktop);
});

test("typed text survives a reload", async ({ page }) => {
  await page.goto("/");
  await expect(lines(page)).toContainText("Untitled");
  await typeAtEnd(page, "\nprint survives");
  await expect(lines(page)).toContainText("print survives");
  // Storage is written as the person types, but not within the keystroke:
  // wait until the browser has it, as anyone reloading by hand would have.
  const id = spaceId(page);
  await expect
    .poll(async () => (await stored(page, id)).approvedText)
    .toContain("print survives");
  await page.reload();
  await expect(lines(page)).toContainText("print survives");
});

test("the first comment is the title, in the editor, the tab and the list", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.locator(".monaco-editor .evml-title-line").first(),
  ).toBeVisible();
  await expect(page.locator(".monaco-editor .evml-title-hash")).toHaveText(/#/);
  await lines(page).first().click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("End");
  await page.keyboard.type(" treasury");
  await expect(page).toHaveTitle("Untitled treasury - EVMcrispr Terminal");
  await page.getByRole("tab", { name: "Spaces" }).click();
  await page.getByRole("button", { name: "Spaces" }).click();
  await expect(page.getByRole("list", { name: "Spaces" })).toContainText(
    "Untitled treasury",
  );
});

test("what the person types stays reviewed, also after undo and redo", async ({
  page,
}) => {
  await page.goto("/");
  await expect(lines(page)).toContainText("Untitled");
  await typeAtEnd(page, "\nprint typed");
  await expect(lines(page)).toContainText("print typed");
  const id = spaceId(page);
  await expect
    .poll(async () => (await stored(page, id)).approvedText)
    .toContain("print typed");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(lines(page)).not.toContainText("print typed");
  await expect
    .poll(async () => (await stored(page, id)).approvedText)
    .not.toContain("print typed");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(lines(page)).toContainText("print typed");
  await expect
    .poll(async () => (await stored(page, id)).approvedText)
    .toContain("print typed");
});

test("typing in one tab appears in another", async ({ context }) => {
  const one = await context.newPage();
  await one.setViewportSize(desktop);
  await one.goto("/");
  await expect(lines(one)).toContainText("Untitled");
  const two = await context.newPage();
  await two.setViewportSize(desktop);
  await two.goto(one.url());
  await expect(lines(two)).toContainText("Untitled");

  await typeAtEnd(one, "\nprint from-one");
  await expect(lines(two)).toContainText("print from-one");
  await typeAtEnd(two, "\nprint from-two");
  await expect(lines(one)).toContainText("print from-two");
  // The second tab did not work the approved text out: it re-read it.
  const id = spaceId(one);
  await expect
    .poll(async () => (await stored(one, id)).approvedText)
    .toContain("print from-two");
});

test("scripts stored before spaces are listed after the update", async ({
  page,
}) => {
  const id = "5b0c1e0e-1111-4111-8111-111111111111";
  await page.addInitScript((id) => {
    if (localStorage.getItem("evmcrispr:scripts")) return;
    localStorage.setItem("evmcrispr:migrated", "1");
    localStorage.setItem(
      "evmcrispr:scripts",
      JSON.stringify({
        [id]: {
          id,
          title: "Pay the team",
          script: "print 1",
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-03-04T00:00:00.000Z",
        },
      }),
    );
  }, id);
  await page.goto(`/#/${id}`);
  await expect(lines(page)).toContainText("# Pay the team");
  await expect(lines(page)).toContainText("print 1");
  await page.getByRole("tab", { name: "Spaces" }).click();
  await page.getByRole("button", { name: "Spaces" }).click();
  await expect(page.getByRole("list", { name: "Spaces" })).toContainText(
    "Pay the team",
  );
  expect(
    await page.evaluate(() => localStorage.getItem("evmcrispr:scripts")),
  ).toContain("Pay the team");
  expect((await stored(page, id)).approvedText).toBe("# Pay the team\nprint 1");
});

test("view mode shows the title as a heading too", async ({ page }) => {
  await page.goto("/#/?mode=view");
  await expect(
    page.locator(".evml-viewer .line.evml-title-line"),
  ).toContainText("Untitled");
  await expect(page.locator(".evml-viewer .evml-title-hash")).toHaveText(/#/);
});

test("running a script prints to its run's card", async ({ page }) => {
  await page.goto("/");
  await expect(lines(page)).toContainText("Untitled");
  await typeAtEnd(page, "\nprint 42");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("42", { exact: true })).toBeVisible();
});

test("a browser that refuses storage still works and says nothing will be saved", async ({
  page,
}) => {
  // What a private window or a blocked frame does.
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", {
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await expect(page.getByRole("status").first()).toContainText(
    "Nothing will be saved",
  );
  await typeAtEnd(page, "\nprint kept in memory");
  await expect(lines(page)).toContainText("print kept in memory");
});

test("text inserted all at once, however long, raises no error in the editor", async ({
  page,
}) => {
  // Inserted as typing, a character per edit: the editor's decorations
  // used to be set inside each edit's report, nesting until the stack
  // ran out at a few hundred characters.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await lines(page).first().click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(
    `# Long\n${Array.from({ length: 60 }, (_, i) => `print "line ${i + 1} of the log"`).join("\n")}`,
  );
  await expect(lines(page)).toContainText("line 60 of the log");
  // The first comment is still drawn as the title.
  await page.keyboard.press("ControlOrMeta+Home");
  await expect(page.locator(".monaco-editor .evml-title-line")).not.toHaveCount(
    0,
  );
  expect(errors).toEqual([]);
});

test("a signature between quotes is written as a list, and described", async ({
  page,
}) => {
  await page.goto("/");
  await expect(lines(page)).toContainText("Untitled");
  await typeAtEnd(
    page,
    '\n\n# Twice a number.\ndef @double "$n: number -> number" @num($n * 2)',
  );
  await page.keyboard.press("Escape");
  const rewrite = page.getByText("Write the signature as a list");
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+.");
    await expect(rewrite).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.keyboard.press("Enter");
  await expect(lines(page)).toContainText(
    "def @double [n: number] number @num",
  );

  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\nprint @dou");
  const suggested = page.locator(".suggest-widget .monaco-list-row");
  await expect(suggested.first()).toContainText("Twice a number.");
});

test("a missing ! is added where a live variable is written", async ({
  page,
}) => {
  const contract = "0x2222222222222222222222222222222222222222";
  await page.goto("/");
  await expect(lines(page)).toContainText("Untitled");
  await typeAtEnd(
    page,
    `\nbatch !(\nset $live ${contract}::!{n()(uint256)}\nexec ${contract} "f(uint256)" $live\n)`,
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  const fix = page.getByText("Write $live! in its 2 places");
  // The script is checked a moment after the last key.
  await expect(async () => {
    await page.keyboard.press("ControlOrMeta+.");
    await expect(fix).toBeVisible({ timeout: 1000 });
  }).toPass();
  await page.keyboard.press("Enter");
  await expect(lines(page)).toContainText("set $live! 0x");
  await expect(lines(page)).toContainText('"f(uint256)" $live!');

  // It is suggested with its `!` from here on.
  await page.keyboard.press("End");
  await page.keyboard.type(" $li");
  const suggested = page.locator(".suggest-widget .monaco-list-row");
  await expect(suggested.first()).toContainText("$live!");
  await page.keyboard.press("Enter");
  // The line wraps, and the page may hold its rows in another order.
  await expect
    .poll(async () => (await lines(page).innerText()).split("$live!").length)
    .toBe(4);
});
