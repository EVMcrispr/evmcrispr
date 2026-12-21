import { expect, test } from "@playwright/test";
import { leanSphincsTestSigner } from "../../../modules/frames/test/eels/signer";

test.skip(
  !process.env.FRAMES_EXAMPLE,
  "Requires disposable local Anvil fixture",
);
for (const scenario of ["success", "atomic rollback", "lost acknowledgement"]) {
  const rollback = scenario === "atomic rollback";
  const interrupt = scenario === "lost acknowledgement";
  test(`simulated local Frames and reload ${scenario}`, async ({
    page,
    baseURL,
  }) => {
    const fixture = JSON.parse(process.env.FRAMES_EXAMPLE!);
    await page.route("**/*", (route) =>
      [baseURL, fixture.config.rpcUrl].includes(
        new URL(route.request().url()).origin,
      )
        ? route.continue()
        : route.abort(),
    );
    const signer = await leanSphincsTestSigner();
    let signatures = 0,
      reads = 0,
      saves = 0,
      approved = false;
    const receipts = new Map<string, string>();
    await page.exposeFunction("frameFixture", () => process.env.FRAMES_EXAMPLE);
    await page.exposeBinding("frameSign", ({ frame }, message) => {
      signatures++;
      if (
        frame !== page.mainFrame() ||
        new URL(frame.url()).origin !== baseURL ||
        !approved ||
        signatures !== 1
      )
        throw Error("Signing unavailable");
      return signer.sign(message);
    });
    await page.exposeFunction("frameVerify", signer.verify);
    await page.exposeFunction("saveReceipt", (hash, value) => {
      saves++;
      receipts.set(hash, value);
      if (interrupt) return new Promise<void>(() => {});
    });
    await page.exposeFunction("readReceipt", (hash) => {
      reads++;
      return receipts.get(hash);
    });
    await page.goto("/");
    const lines = page.locator(".monaco-editor .view-lines").first();
    await expect(lines).toContainText("Untitled");
    await lines.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText(fixture.scripts[Number(rollback)]);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const held = page.getByRole("group", { name: "Held action" });
    await expect(held).toContainText(
      `Unsigned rehearsal · ${rollback ? "reverted" : "success"}`,
    );
    await expect(held).toContainText("Review digest");
    if (rollback)
      await expect(held.getByText(/Revert expected/)).toBeInViewport({
        ratio: 1,
      });
    expect(signatures).toBe(0);
    approved = true;
    await held.getByRole("button", { name: "Approve", exact: true }).click();
    const status = page
      .getByRole("status")
      .filter({ hasText: "Frames included" });
    if (interrupt) {
      await expect.poll(() => saves).toBe(1);
      await expect(
        page.getByRole("status").filter({ hasText: "Frames submitting" }),
      ).toContainText([...receipts.keys()][0]!);
      expect(reads).toBe(0);
      approved = false;
      await page.reload();
      await page.getByRole("button", { name: /previous entr/ }).click();
    }
    await expect(status).toContainText("Frame 1 · committed");
    await expect(status).toContainText("Frame 2 · committed");
    await expect(status).toContainText(
      rollback ? "Frame 3 · rolled-back" : "Frame 3 · committed",
    );
    await expect(status).toContainText(
      rollback ? "Frame 4 · reverted" : "Frame 4 · committed",
    );
    expect(signatures).toBe(1);
    expect(saves).toBe(1);
    expect(reads).toBe(1);
    if (interrupt) return;
    const receipt = await status.innerText();
    approved = false;
    await page.reload();
    await page.getByRole("button", { name: /previous entr/ }).click();
    await expect(status).toHaveText(receipt);
    expect(signatures).toBe(1);
    expect(reads).toBe(2);
    expect(saves).toBe(1);
  });
}
