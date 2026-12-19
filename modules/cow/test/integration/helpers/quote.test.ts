import "../../setup";
import { beforeEach } from "bun:test";
import { expect, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { GNO, WXDAI, ZERO_ADDRESS } from "../../fixtures";
import { COW_MOCK_BUY_AMOUNT, cowState } from "../../fixtures/msw-handlers";

beforeEach(() => cowState.reset());

describeHelper("@cow:quote", {
  describeName: "Cow > helpers > @quote(amountIn, tokenIn, tokenOut)",
  module: "cow",
  cases: [
    {
      name: "answers what the orderbook quotes for the amount sold",
      input: `@cow:quote(100e18 ${WXDAI} ${GNO})`,
      validate: (result) => {
        expect(String(result)).to.equal(String(COW_MOCK_BUY_AMOUNT));
        const [request] = cowState.quoteRequests;
        expect(request.kind).to.equal("sell");
        expect(request.sellAmountBeforeFee).to.equal(String(100n * 10n ** 18n));
        expect(request.sellToken).to.equal(WXDAI);
        expect(request.buyToken).to.equal(GNO);
        expect(request.from).to.equal(TEST_ACCOUNT_ADDRESS);
      },
    },
    {
      name: "prices the native token as its wrapped one, and buys it as native",
      input: `@cow:quote(100e18 ${GNO} ${ZERO_ADDRESS})`,
      validate: () => {
        expect(cowState.quoteRequests[0].buyToken.toLowerCase()).to.equal(
          "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        );
      },
    },
  ],
  errorCases: [
    {
      name: "refuses to quote nothing",
      input: `@cow:quote(0 ${WXDAI} ${GNO})`,
      error: "<amountIn> must be greater than zero",
    },
  ],
});
