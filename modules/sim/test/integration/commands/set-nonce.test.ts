import "../../setup";
import { describeCommand } from "@evmcrispr/test-utils/evml";

const addr = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";

describeCommand("set-nonce", {
  describeName: "Sim > commands > set-nonce <address> <nonce>",
  module: "sim",
  preamble: "load sim",
  docCases: [
    {
      description: "Send a transaction at a later nonce",
      code: `sim:fork (\n  sim:set-nonce @me 7\n  send 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --nonce 7\n)`,
    },
  ],
  errorCases: [
    {
      name: "should fail when used outside a fork block",
      script: `sim:set-nonce ${addr} 7`,
      error: "set-nonce can only be used inside a fork block",
    },
    {
      name: "rejects a negative nonce",
      script: `sim:fork (\n  sim:set-nonce ${addr} -1\n)`,
      error: "a nonce cannot be negative",
    },
  ],
});
