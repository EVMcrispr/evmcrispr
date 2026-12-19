/**
 * Run a command under one anvil of its own: claim a port, start an anvil
 * there, export the port to the command (and so to every test process it
 * starts, turbo's included), then stop the anvil and release the port.
 *
 *   bun scripts/with-anvil.ts turbo run test:unit --continue
 *
 * A run's processes share its anvil; parallel runs, in this checkout or in
 * a worktree, never share one.
 */
import {
  claimAnvilPort,
  ensureAnvil,
  getEndpoint,
  loadEnv,
  resetAnvil,
} from "./anvil-config";
import { cacheChainReads } from "./rpc-cache";

export async function runWithAnvilPort(
  argv: string[],
  { startAnvil = true }: { startAnvil?: boolean } = {},
): Promise<number> {
  const release = claimAnvilPort();
  let anvil: Awaited<ReturnType<typeof ensureAnvil>>;
  let stopCache: (() => void) | undefined;
  const cleanUp = () => {
    anvil?.kill();
    anvil = undefined;
    stopCache?.();
    stopCache = undefined;
    release?.();
  };
  let child: ReturnType<typeof Bun.spawn> | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    // Not asked but stopped: a test in an endless loop answers no signal.
    child?.kill("SIGKILL");
    cleanUp();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    if (startAnvil) {
      await loadEnv();
      stopCache = await cacheChainReads();
      anvil = await ensureAnvil();
      // A left-over anvil of a run that died on this port: start pristine.
      const endpoint = getEndpoint();
      if (release && !anvil && endpoint) await resetAnvil(endpoint);
    }
    child = Bun.spawn(argv, {
      stdio: ["inherit", "inherit", "inherit"],
      env: process.env,
    });
    return await child.exited;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanUp();
  }
}

if (import.meta.main) {
  process.exit(await runWithAnvilPort(process.argv.slice(2)));
}
