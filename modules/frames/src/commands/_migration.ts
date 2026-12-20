import { defineCommand } from "@evmcrispr/sdk";
import type Frames from "..";

export default function command(metadata: {
  name: "migrate" | "rotate-key";
  description: string;
  smartSupport: { kind: "incompatible"; reason: string };
}) {
  return defineCommand<Frames>({
    ...metadata,
    args: [
      {
        name: "account",
        type: "address",
        description: "Configured direct ERC-8286 reference account",
      },
    ],
    async run(module, { account }, { interpreters }) {
      if (module.depth || interpreters.batchContext)
        throw Error("Run the migration rehearsal outside transaction blocks");
      if (!module.rehearseMigration)
        throw Error(
          "Expected a signed migration rehearsal host for a direct reference account. ERC-7579 upgrades and EIP-7702 delegation are unsupported",
        );
      module.context.output(
        JSON.stringify(await module.rehearseMigration(account)),
      );
    },
  });
}
