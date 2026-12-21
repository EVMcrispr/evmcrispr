import { expect, type Frame, test } from "@playwright/test";
import { leanSphincsTestSigner } from "../../../modules/frames/test/eels/signer";

test.skip(
  !process.env.FRAMES_EXAMPLE,
  "Requires disposable local Anvil fixture",
);
for (const scenario of [
  "success",
  "atomic rollback",
  "lost acknowledgement",
  "confirmed drop",
  "cancel",
]) {
  const retry = scenario === "confirmed drop";
  const attempts = retry ? 2 : 1;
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
    function requireMainFrame(frame: Frame) {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== baseURL)
        throw Error("Not the local test page");
    }
    await page.exposeBinding("frameFixture", ({ frame }) => {
      requireMainFrame(frame);
      return JSON.stringify({ ...fixture, retry });
    });
    await page.exposeBinding("frameSign", ({ frame }, message) => {
      requireMainFrame(frame);
      signatures++;
      if (!approved || signatures !== 1) throw Error("Signing unavailable");
      return signer.sign(message);
    });
    await page.exposeBinding(
      "frameVerify",
      ({ frame }, key, message, signature) => {
        requireMainFrame(frame);
        return signer.verify(key, message, signature);
      },
    );
    await page.exposeBinding("saveReceipt", ({ frame }, hash, value) => {
      requireMainFrame(frame);
      saves++;
      receipts.set(hash, value);
      if (interrupt) return new Promise<void>(() => {});
    });
    await page.exposeBinding("readReceipt", ({ frame }, hash) => {
      requireMainFrame(frame);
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
    if (fixture.config.format) {
      await expect(held).toContainText(/signing hash/i);
      await expect(held).not.toContainText(/Transaction hash/);
    }
    if (rollback)
      await expect(held.getByText(/Revert expected/)).toBeInViewport({
        ratio: 1,
      });
    expect(signatures).toBe(0);
    await expect(held).toContainText(/simulated/i);
    if (scenario === "cancel") {
      await held.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(held).toHaveCount(0);
      await expect(
        page.getByText("Cancelled", { exact: true }).first(),
      ).toBeVisible();
      expect([signatures, saves, reads]).toEqual([0, 0, 0]);
      return;
    }
    approved = true;
    await held.getByRole("button", { name: "Approve", exact: true }).click();
    const status = page
      .getByRole("status")
      .filter({ hasText: "Simulated Frames included" });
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
    expect(saves).toBe(attempts);
    expect(reads).toBe(attempts);
    expect(receipts.size).toBe(1);
    if (fixture.config.format) {
      const contexts = await page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith("evmcrispr.frames."))
          .flatMap(([, value]) => JSON.parse(value)),
      );
      expect(contexts).toHaveLength(1);
      expect(Object.keys(contexts[0]).sort()).toEqual([
        "chainId",
        "format",
        "genesisHash",
        "payer",
        "txHash",
      ]);
      expect(contexts[0].txHash).toBe([...receipts.keys()][0]);
    }
    if (interrupt) return;
    const receipt = await status.innerText();
    approved = false;
    await page.reload();
    await page.getByRole("button", { name: /previous entr/ }).click();
    await expect(status).toHaveText(receipt);
    expect(signatures).toBe(1);
    expect(reads).toBe(attempts + 1);
    expect(saves).toBe(attempts);
  });
}
