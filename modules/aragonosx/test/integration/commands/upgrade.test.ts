import "../../setup";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import { DAO_ADDRESS, PREAMBLE } from "../../fixtures";

// What it does to a DAO runs on a mainnet fork, in lifecycle.test.ts.
describeCommand("upgrade", {
  module: "aragonosx",
  preamble: PREAMBLE,
  errorCases: [
    {
      name: "is only for the DAO itself to do",
      script: `aragonosx:connect ${DAO_ADDRESS} (
  aragonosx:upgrade multisig
)`,
      error: "only the DAO itself can apply an update",
    },
    {
      name: "fails for a plugin the DAO does not have",
      script: `aragonosx:connect ${DAO_ADDRESS} (
  aragonosx:act (
    aragonosx:upgrade 0x00000000000000000000000000000000000000ff
  )
)`,
      error: "0x00000000000000000000000000000000000000ff",
    },
  ],
});
