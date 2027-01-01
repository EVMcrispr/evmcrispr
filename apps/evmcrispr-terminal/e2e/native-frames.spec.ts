import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { NativeAdapter, NativeInfo } from "@evmcrispr/module-accounts";
import { expect, test } from "@playwright/test";
import {
  type Authority,
  authorities,
  payment,
  profiles,
} from "../../../modules/frames/test/session/host-cases";

// Playwright runs independently of Turbo. Only the test process reads the adapter.
const kernel = process.env.FRAMES_NATIVE_ADAPTER;
const mode = process.env.FRAMES_NATIVE_CASE;
test.describe.configure({ mode: "serial" });
const shared = mode === "shared" || mode === "matrix";
test.skip(!kernel, "Requires a running, disposable Frames session");

const cases: {
  profile: string;
  authority: Authority;
  scenario: string | undefined;
}[] = [];
for (const scenario of shared ? ["reverted", "cancel", "success"] : [mode])
  cases.push({ profile: "kernel", authority: "owners", scenario });
if (mode === "matrix")
  for (const profile of profiles)
    for (const authority of authorities(profile))
      for (const scenario of ["success", "reverted"])
        cases.push({ profile, authority, scenario });

for (const { profile, authority, scenario } of cases) {
  const file =
    kernel && profile !== "kernel"
      ? join(dirname(kernel), profile, "adapter.mjs")
      : kernel;
  const denial = profile === "protected" && scenario === "reverted";
  const title = `native ${profile} · ${authority} · ${denial ? "policy denial" : scenario}`;
  test(title, async ({ page, baseURL }) => {
    test.setTimeout(90_000);
    if (
      !file ||
      !isAbsolute(file) ||
      !["cancel", "success", "reverted"].includes(scenario ?? "")
    )
      throw Error("Set FRAMES_NATIVE_ADAPTER and FRAMES_NATIVE_CASE");
    const { default: load, account } = await import(pathToFileURL(file).href);
    const adapter: NativeAdapter = await load();
    const { sessionId, rpcUrl } = adapter.config;
    if (
      !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(rpcUrl) ||
      !/^0x[0-9a-f]{40}$/i.test(account)
    )
      throw Error("Expected a local Frames fixture");
    async function info(): Promise<NativeInfo> {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "native_info",
          params: [sessionId],
        }),
      });
      const data = await response.json();
      return data.result;
    }
    const before = await info();
    expect(before.sessionId).toBe(sessionId);
    expect(before.profile).toBe(profile);
    expect(before.account).toBe(account);
    let commits = 0;
    const methods = new Set<string>();
    let approved = false;
    await page.route("**/*", (route) => {
      const request = route.request();
      const origin = new URL(request.url()).origin;
      if (origin === baseURL) return route.continue();
      if (origin !== new URL(rpcUrl).origin) return route.abort();
      const method =
        request.method() === "POST" && request.postDataJSON().method;
      if (method) methods.add(method);
      if (method === "native_commit") {
        commits++;
        if (!approved || commits > 1) return route.abort();
      }
      return route.continue();
    });
    async function connect() {
      const dialog = page.getByRole("dialog", {
        name: "Open local Frames session",
      });
      await dialog
        .getByLabel("Operator file")
        .setInputFiles(join(dirname(file!), "operator.json"));
      await dialog.getByRole("button", { name: "Connect" }).click();
    }
    await page.goto("/");
    const lines = page.locator(".monaco-editor .view-lines").first();
    await expect(lines).toContainText("Untitled");
    await lines.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.insertText(
      payment(before, authority, scenario === "reverted"),
    );
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await connect();
    const held = page.getByRole("group", { name: "Held action" });
    const label = `Local Frames ${sessionId.slice(0, 10)}`;
    await expect(held).toContainText(label, { timeout: 30_000 });
    expect(methods.has("eth_getTransactionCount")).toBe(true);
    expect(methods.has("eth_getBalance")).toBe(true);
    await expect(held).toContainText("Review digest");
    await expect(held).toContainText("7 wei");
    if (denial) {
      await expect(held).toContainText(
        "0x0000000000000000000000000000000000009992",
      );
      await expect(held).toContainText("12 wei");
    }
    await expect(held).toContainText("fee cap");
    const signers =
      authority === "K1"
        ? [before.validatorSigner]
        : before.owners.slice(0, before.threshold);
    for (const signer of signers)
      await expect(held).toContainText(`Signer ${signer}`);
    if (authority === "K1")
      await expect(held).toContainText(`Validator ${before.validator}`);
    await expect(held).toContainText(
      `Unsigned rehearsal · ${scenario === "reverted" ? "reverted" : "success"}`,
    );
    await expect(held).toContainText(
      `nonce ${before.nonce} · revision ${before.revision}`,
    );
    if (scenario === "reverted")
      await expect(held).toContainText(/rollback.*charges gas/i);
    expect(commits).toBe(0);
    if (scenario === "cancel") {
      await held.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(
        page.getByText("Cancelled", { exact: true }).first(),
      ).toBeVisible();
      expect(commits).toBe(0);
      expect(await info()).toEqual(before);
      return;
    }
    approved = true;
    await held.getByRole("button", { name: "Approve", exact: true }).click();
    const status = page.getByRole("status").filter({ hasText: label });
    await expect(status).toContainText("included", { timeout: 30_000 });
    await expect(status).toContainText(`Client receipt · ${scenario}`);
    await expect(status).toContainText(/gas \d+ · charged \d+ wei/);
    const receipt = await status.innerText();
    approved = false;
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
      "revision",
      "sessionId",
      "txHash",
    ]);
    expect(contexts[0].sessionId).toBe(sessionId);
    expect(contexts[0].revision).toBe(before.revision);
    if (shared) {
      const saved = test.info().outputPath("context.json");
      await writeFile(saved, JSON.stringify(contexts[0]));
      const { stderr } = await promisify(execFile)(process.execPath, [
        join(process.cwd(), "../../packages/cli/dist/bin.js"),
        "frame-status",
        saved,
        "--experimental",
        "--frames-host",
        file,
      ]);
      expect(stderr).toContain(`included ${contexts[0].txHash}`);
      const clientReceipt = stderr.match(/Client receipt · .+/)?.[0];
      expect(clientReceipt).toContain(`Client receipt · ${scenario}`);
      expect(receipt).toContain(clientReceipt);
    }
    const after = await info();
    const charged = BigInt(receipt.match(/charged (\d+) wei/)![1]);
    expect(after.revision).toBe(before.revision + 1);
    expect(BigInt(after.nonce)).toBe(BigInt(before.nonce) + 1n);
    expect(BigInt(before.balance) - BigInt(after.balance)).toBe(
      charged + (scenario === "success" ? 19n : 0n),
    );
    console.log(`Frame context ${JSON.stringify(contexts[0])}`);
    expect(receipt).toContain(contexts[0].txHash);
    await page.reload();
    await connect();
    await page.getByRole("button", { name: /previous entr/ }).click();
    await expect(status).toHaveText(receipt);
    expect(commits).toBe(1);
    expect(JSON.stringify(await page.context().storageState())).not.toContain(
      adapter.token,
    );
  });
}
