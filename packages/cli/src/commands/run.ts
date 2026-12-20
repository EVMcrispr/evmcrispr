import { createInterface } from "node:readline/promises";
import { evml } from "@evmcrispr/core";
import {
  type Address,
  createWalletClient,
  http,
  isAddress,
  keccak256,
  stringToHex,
  type Transport,
} from "viem";
import { getDefaultChainId, getRpcUrl } from "../lib/config";
import { followNotice } from "../lib/follow-notice";
import { registerAllModules } from "../lib/modules";
import { progressLine } from "../lib/progress-line";
import { readScriptSource, readStdin } from "../lib/read-source";

const USAGE = `Usage: evmcrispr run <file|-> [--wallet-rpc URL --account ADDRESS] [--approve-user-op DIGEST]

Pipe data to @fetch(stdin:) with a script file; run - reads EVML source instead.
Approve each accounts:tx review interactively or supply its printed digest.
Printed output goes to stdout; status messages go to stderr.
With a wallet, a run whose status boxes are still live after the last line
keeps following them (a Safe proposal, a TWAP order); Ctrl-C stops following.`;
export async function runScript(args: string[]) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const [file, ...rest] = args;
  if (!file) throw new Error(USAGE);
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i],
      value = rest[i + 1];
    if (
      !["--wallet-rpc", "--account", "--approve-user-op"].includes(key) ||
      !value ||
      opts[key]
    )
      throw new Error(USAGE);
    opts[key] = value;
  }
  if (!!opts["--wallet-rpc"] !== !!opts["--account"])
    throw new Error("--wallet-rpc and --account must be supplied together");
  if (opts["--account"] && !isAddress(opts["--account"]))
    throw new Error("invalid --account address");
  registerAllModules();
  const source = await readScriptSource(file);
  // The shell supplies data. `run -` reserves stdin for EVML source instead.
  const stdin =
    file !== "-" && !process.stdin.isTTY ? await readStdin() : undefined;
  const chainId = getDefaultChainId();
  const bundlerTransports: Record<number, Transport> = {};
  for (const [key, url] of Object.entries(process.env)) {
    const match = /^EVMCRISPR_BUNDLER_URL_(\d+)$/.exec(key);
    if (match && url) bundlerTransports[Number(match[1])] = http(url);
  }
  let approval: string | undefined = opts["--approve-user-op"];
  const transports: Record<number, Transport> = {};
  // Pure scripts need no RPC configuration. RPC is resolved only when used.
  for (const id of new Set([
    chainId,
    ...Object.keys(process.env)
      .filter((k) => /^EVMCRISPR_RPC_URL_\d+$/.test(k))
      .map((k) => Number(k.slice("EVMCRISPR_RPC_URL_".length))),
  ])) {
    try {
      transports[id] = http(getRpcUrl(id));
    } catch {
      /* Core uses the chain's default RPC when available. */
    }
  }
  const account = opts["--account"] as Address | undefined;
  const wallet = account
    ? createWalletClient({ account, transport: http(opts["--wallet-rpc"]) })
    : undefined;
  // Ctrl-C cancels: the run stops, live status boxes end cancelled and the
  // run rejects with "Execution cancelled" (exit code 1). After the script
  // ended (while it follows status boxes) it only stops following: the run
  // succeeded, so it exits 0.
  const controller = new AbortController();
  const progress = progressLine(process.stderr);
  const status = (line: string) => progress.print(() => console.error(line));
  const onInterrupt = () => {
    status("Cancelling…");
    controller.abort();
  };
  process.once("SIGINT", onInterrupt);
  let finished = false;
  const notice = followNotice(status);
  try {
    await evml
      .with({
        chainId,
        stdin,
        account,
        transports,
        bundlerTransports,
        onLog: status,
        onOutput: (line) =>
          progress.print(() => process.stdout.write(`${line}\n`)),
        onEntry: (entry) => {
          notice.onEntry(entry);
          progress.onEntry(entry);
        },
        onLine: notice.onLine,
      })
      .script(source)
      .execute(wallet, {
        prepareChains: false,
        handlers: {
          async module(action, ctx) {
            if (!action.description.requireReview) return ctx.next(action);
            // Bind approval to the mode, selected owners and wallet as well
            // as the operation. The EntryPoint hash alone omits those.
            const review = JSON.stringify(
              action.description,
              (_, value) => (typeof value === "bigint" ? String(value) : value),
              2,
            );
            const digest = keccak256(stringToHex(review));
            status(review);
            status(`Review digest for --approve-user-op ${digest}`);
            if (approval) {
              if (approval !== digest)
                throw Error("UserOperation review differs from approval");
              approval = undefined;
            } else {
              if (!process.stdin.isTTY || !process.stderr.isTTY || file === "-")
                throw Error(
                  "UserOperation approval required. Review the calls, then rerun with the frozen quote and approval digest.",
                );
              const terminal = createInterface({
                input: process.stdin,
                output: process.stderr,
              });
              try {
                if (
                  (await terminal.question(
                    "Approve this UserOperation? Type yes to continue. ",
                    { signal: controller.signal },
                  )) !== "yes"
                )
                  throw Error("UserOperation declined");
              } finally {
                terminal.close();
              }
            }
            if (!ctx.approveReviewed)
              throw Error("This host cannot approve a module action");
            return ctx.approveReviewed(action);
          },
        },
        signal: controller.signal,
      });
    finished = true;
    if (controller.signal.aborted) console.error("Stopped following.");
  } finally {
    process.off("SIGINT", onInterrupt);
    // A cancelled send can leave a wallet request open (a prompt nobody
    // answers, a receipt wait) that keeps the process alive: exit once
    // the cancellation has been reported. Unref'd, so a run that ends on
    // its own is never cut short.
    if (controller.signal.aborted)
      setTimeout(
        () => process.exit(finished ? 0 : (process.exitCode ?? 1)),
        100,
      ).unref();
  }
}
