import "../../setup";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";

const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
const SPENDER = "0x44fA8E6f47987339850636F88629646662444217";

describeHelper("@gas.estimate", {
  describeName: "Std > helpers > @gas.estimate(address, signature, params?)",
  cases: [
    {
      name: "answers the gas a call takes",
      input: `@gas.estimate(${WXDAI} "approve(address,uint256)" ${SPENDER} 1)`,
      validate: (result) => {
        // A transaction, its calldata and one new slot.
        expect(Number(result)).to.be.greaterThan(41_000);
        expect(Number(result)).to.be.lessThan(100_000);
      },
    },
  ],
  errorCases: [
    {
      name: "says so when the call would revert",
      input: `@gas.estimate(${WXDAI} "transfer(address,uint256)" ${SPENDER} 1000000000000e18)`,
      error: "gas estimation failed",
    },
  ],
});
