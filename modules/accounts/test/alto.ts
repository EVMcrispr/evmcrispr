/** Optional inclusion test. Only disposable local accounts and loopback RPCs. */
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { LocalNode } from "@evmcrispr/test-utils";
import { bytesToHex, createPublicClient, http } from "viem";
import { entryPoint07Address } from "viem/account-abstraction";
import { mnemonicToAccount } from "viem/accounts";

export async function startAlto(node: LocalNode) {
  if (
    node.url !== `http://127.0.0.1:${node.port}` ||
    (await createPublicClient({ transport: http(node.url) }).getChainId()) !==
      31337
  )
    throw Error("Expected a disposable local Anvil chain");
  const bin = Bun.which("alto");
  if (!bin) throw Error("Add loopback-only Alto 0.0.17 to PATH");
  const entry = realpathSync(bin);
  const root = resolve(dirname(entry), "../..");
  const pkg = await Bun.file(resolve(root, "package.json")).json();
  const server = await Bun.file(resolve(root, "esm/rpc/server.js")).text();
  // Upstream listens on all interfaces. Refuse that configuration before
  // starting a server with publicly known test keys.
  if (
    pkg.name !== "@pimlico/alto" ||
    pkg.version !== "0.0.17" ||
    !server.includes(
      'this.fastify.listen({ port: this.config.port, host: "127.0.0.1" })',
    )
  )
    throw Error(
      "Use Alto 0.0.17 with its listener restricted to loopback (see the smart accounts guide)",
    );
  const key = (addressIndex: number) =>
    bytesToHex(
      mnemonicToAccount(
        "test test test test test test test test test test test junk",
        { addressIndex },
      ).getHdKey().privateKey!,
    );
  const probe = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const { port } = probe;
  probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const proc = Bun.spawn(
    [
      "node",
      entry,
      "--entrypoints",
      entryPoint07Address,
      "--port",
      String(port),
      "--rpc-url",
      node.url,
      "--executor-private-keys",
      key(8),
      "--utility-private-key",
      key(9),
      "--refilling-wallets=false",
      "--log-level",
      "warn",
      "--block-time",
      "100",
    ],
    {
      env: { PATH: process.env.PATH, DOTENV_CONFIG_PATH: "/dev/null" },
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  const stop = () => proc.kill();
  for (let i = 0; i < 120 && proc.exitCode === null; i++) {
    try {
      const res = await fetch(`${url}/health`, {
        redirect: "error",
        signal: AbortSignal.timeout(500),
      });
      if (res.ok && (await res.text()) === "OK") return { url, stop };
    } catch {
      /* Wait for the loopback listener. */
    }
    await Bun.sleep(125);
  }
  stop();
  throw Error("Alto did not start");
}
