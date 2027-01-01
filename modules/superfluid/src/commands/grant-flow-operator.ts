import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  encodeAction,
  fieldItem,
  phrase,
  tokenSymbol,
  unwrap,
} from "@evmcrispr/sdk";
import type Superfluid from "..";
import { cfaForwarder } from "../addresses";
import { PERM_FULL, parsePermissions } from "../utils/acl";
import { requireCore } from "../utils/protocol";
import { INT96_MAX, parseFlowRate } from "../utils/rate";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "grant-flow-operator",
  description:
    "Let an operator manage your streams of a SuperToken. Defaults to full control (create, update, delete) with unlimited flow-rate allowance; restrict with --permissions and --allowance. The allowance is a decrementing budget consumed by creates and rate increases.",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "to", type: "keyword" },
    {
      name: "operator",
      type: "address",
      runtime: true,
      description: "Flow operator",
    },
  ],
  opts: [
    {
      name: "permissions",
      type: "string",
      description:
        '`full` (default) or a quoted comma-separated set like "create,delete"',
    },
    {
      name: "allowance",
      runtime: true,
      type: "number",
      description:
        "Flow-rate allowance in wei per second (e.g. 5000e18/mo); defaults to unlimited",
    },
  ],
  completions: {
    permissions: () => [
      fieldItem("full"),
      fieldItem('"create,update,delete"'),
      fieldItem('"create,delete"'),
    ],
  },
  async run(
    module: Superfluid,
    { token: tokenArg, operator: operatorArg },
    { opts, report },
  ) {
    const token = String(tokenArg);
    const operator = unwrap(operatorArg);

    const chainId = await requireCore(module);
    const forwarder = cfaForwarder(chainId);
    const superToken = await resolveSuperToken(module, token);
    const permissions = parsePermissions(opts.permissions?.value);
    const allowance =
      opts.allowance === undefined
        ? INT96_MAX
        : parseFlowRate(opts.allowance, "--allowance", module);
    const send = (actions: Action | Action[]) =>
      report
        .task(
          phrase("Let $operator manage your streams of $superToken", {
            operator,
            superToken: tokenSymbol(superToken),
          }),
        )
        .send("grant the permissions", actions, { noun: "grant" });

    if (permissions === PERM_FULL && allowance === INT96_MAX) {
      return send(
        encodeAction(forwarder, "grantPermissions(address,address)", [
          superToken,
          operator,
        ]),
      );
    }

    return send(
      encodeAction(
        forwarder,
        "updateFlowOperatorPermissions(address,address,uint8,int96)",
        [superToken, operator, BigInt(permissions), allowance],
      ),
    );
  },
});
