import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { getSmartCompileContext } from "@evmcrispr/sdk/onchain";
import type { Abi } from "viem";
import type Superfluid from "..";
import { cfaForwarderAbi } from "../abis";
import { cfaForwarder } from "../addresses";
import { rateText } from "../utils/phrases";
import { requireCore } from "../utils/protocol";
import { parseFlowRate } from "../utils/rate";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "stream",
  description:
    "Open a money stream of a SuperToken to a receiver, or retarget an existing one to the new rate (idempotent). Rates are wei per second — use a rate literal like 1000e18/mo. Opening a stream locks a buffer deposit (hours of streaming) that is refunded when the stream stops.",
  args: [
    {
      name: "rate",
      type: "number",
      runtime: true,
      description: "Flow rate in wei per second, e.g. 1000e18/mo",
    },
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "to", type: "keyword" },
    {
      name: "receiver",
      type: "address",
      runtime: true,
      description: "Stream receiver",
    },
  ],
  opts: [
    {
      name: "from",
      type: "address",
      runtime: true,
      description:
        "Stream sender when acting as a flow operator (requires prior grant-flow-operator by the sender)",
    },
    {
      name: "user-data",
      type: "bytes",
      runtime: true,
      description: "Arbitrary user data forwarded to stream hooks",
    },
  ],
  async run(
    module: Superfluid,
    { rate, token: tokenArg, receiver: receiverArg },
    { opts, report },
  ) {
    const token = String(tokenArg);
    const receiver = unwrap(receiverArg);

    const chainId = await requireCore(module);
    const forwarder = cfaForwarder(chainId);
    const superToken = await resolveSuperToken(module, token);
    const flowRate = parseFlowRate(rate, "<rate>", module);
    const send = (action: Action) =>
      report
        .task(
          phrase("Stream $rate to $account", {
            rate: rateText(superToken, flowRate),
            account: receiver,
          }),
        )
        .send("set the stream", action, { noun: "stream" });

    const userData = unwrap(opts["user-data"]) ?? "0x";

    const account = await module.getSender();
    const sender = unwrap(opts.from) ?? account;

    // The setters create or update as the stream stands when they run. They
    // take no user data, which the explicit create/update pair carries.
    if (unwrap(opts["user-data"]) === undefined)
      return send(
        unwrap(opts.from) === undefined
          ? encodeAction(forwarder, "setFlowrate(address,address,int96)", [
              superToken,
              receiver,
              flowRate,
            ])
          : encodeAction(
              forwarder,
              "setFlowrateFrom(address,address,address,int96)",
              [superToken, sender, receiver, flowRate],
            ),
      );

    if (getSmartCompileContext(module))
      throw new ErrorException(
        "stream with --user-data chooses create/update from build-time state; use exec with an explicit createFlow or updateFlow ABI inside a smart batch",
      );
    const client = await module.getClient();
    const current = (await client.readContract({
      address: forwarder,
      abi: cfaForwarderAbi as Abi,
      functionName: "getFlowrate",
      args: [superToken, sender, receiver],
    })) as bigint;

    const fn =
      current === 0n
        ? "createFlow(address,address,address,int96,bytes)"
        : "updateFlow(address,address,address,int96,bytes)";
    return send(
      encodeAction(forwarder, fn, [
        superToken,
        sender,
        receiver,
        flowRate,
        userData,
      ]),
    );
  },
});
