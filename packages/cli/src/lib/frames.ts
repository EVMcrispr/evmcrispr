import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { createEvml } from "@evmcrispr/core";
import {
  createLocalFrameHost,
  type LocalFrameAdapter,
  type LocalFrameHost,
  type LocalFrameStatus,
  recoverLocalFrame,
} from "@evmcrispr/module-frames";
import { moduleEntries } from "@evmcrispr/modules";
import { isExperimentalEnabled } from "@evmcrispr/sdk/host";
import {
  createWalletClient,
  custom,
  http,
  type Transport,
  type WalletClient,
} from "viem";

async function loadAdapter(path: string): Promise<LocalFrameAdapter> {
  if (!isExperimentalEnabled())
    throw Error("--frames-host requires --experimental");
  // Reject UNC and device namespaces before stat, including mixed separators.
  if (
    !isAbsolute(path) ||
    /^[\\/]{2}/.test(path) ||
    (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(path))
  )
    throw Error("--frames-host requires an absolute local file path");
  try {
    if (!(await stat(path)).isFile()) throw Error();
    const factory = (await import(pathToFileURL(path).href)).default;
    return await factory();
  } catch {
    throw Error("Unable to load trusted Frames adapter");
  }
}

function display(status: LocalFrameStatus, print: (line: string) => void) {
  const { state, context, frames } = status;
  print(`Frames ${state} ${context.txHash}`);
  if (state === "submitting") print(`Frame context ${JSON.stringify(context)}`);
  for (const frame of frames ?? [])
    print(`Frame ${frame.index + 1} - ${frame.outcome}`);
}

export async function frameStatus(args: string[]) {
  const usage =
    "Usage: evmcrispr frame-status CONTEXT_FILE --experimental --frames-host /absolute/adapter.mjs\nRead-only lookup. Save the JSON after 'Frame context' in CONTEXT_FILE.";
  if (args.includes("--help")) return console.log(usage);
  const [file, key, path] = args;
  if (args.length !== 3 || !file || key !== "--frames-host" || !path)
    throw Error(usage);
  const adapter = await loadAdapter(path);
  try {
    const input = JSON.parse(await readFile(file, "utf8"));
    display(await recoverLocalFrame(adapter, input), console.error);
  } catch {
    throw Error("Local Frames status unavailable");
  }
}

export async function configureFrames(
  path: string,
  print: (line: string) => void,
): Promise<{
  host: LocalFrameHost;
  tag: ReturnType<typeof createEvml>;
  transport: Transport;
  wallet: WalletClient;
}> {
  const adapter = await loadAdapter(path);
  try {
    const host = createLocalFrameHost(adapter, (status) =>
      display(status, print),
    );
    const tag = createEvml().use(
      ...moduleEntries.map((entry) =>
        entry.name === "frames" ? host.module : entry,
      ),
    );
    const transport = http(host.config.rpcUrl, {
      retryCount: 0,
      fetchOptions: {
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      },
    });
    // Core requires a wallet client for reviewed actions. Grant only the
    // fresh chain ID check needed by Frames, even on an unlocked local node.
    const client = transport({});
    const wallet: WalletClient = createWalletClient({
      transport: custom(
        {
          async request({ method }: { method: string }) {
            if (method !== "eth_chainId") throw Error("Wallet access required");
            return client.request({ method: "eth_chainId" });
          },
        },
        { retryCount: 0 },
      ),
    });
    return { host, tag, transport, wallet };
  } catch {
    throw Error("Invalid local Frames host");
  }
}
