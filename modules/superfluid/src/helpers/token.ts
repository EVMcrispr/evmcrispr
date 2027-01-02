import {
  chainLabel,
  defineHelper,
  ErrorException,
  ErrorNotFound,
  address as evmlAddress,
} from "@evmcrispr/sdk";
import { getAddress, isAddress } from "viem";
import type Superfluid from "..";
import { requireCore } from "../utils/protocol";
import {
  fetchSuperTokens,
  getUnderlyingToken,
  qualifiedSuperToken,
  tokenListUrl,
} from "../utils/supertoken";

export default defineHelper({
  name: "token",
  description:
    "Resolve a SuperToken from the Superfluid token list: by SuperToken symbol (USDCx), or by underlying token address (the USDC address returns USDCx).",
  returnType: "address",
  args: [
    {
      name: "symbolOrUnderlying",
      type: "supertoken",
      description: "SuperToken symbol, or the address of the underlying token",
    },
  ],
  async run(module: Superfluid, { symbolOrUnderlying: symbolOrUnderlyingArg }) {
    const symbolOrUnderlying = String(symbolOrUnderlyingArg);

    const chainId = await requireCore(module);
    const tokens = await fetchSuperTokens(module, chainId);

    if (isAddress(symbolOrUnderlying)) {
      const wanted = getAddress(symbolOrUnderlying);
      const byUnderlying = tokens.find((t) => {
        const underlying = t.extensions?.superTokenInfo?.underlyingTokenAddress;
        return (
          typeof underlying === "string" &&
          isAddress(underlying) &&
          getAddress(underlying) === wanted
        );
      });
      if (byUnderlying) {
        const wrapper = getAddress(byUnderlying.address);
        if (getAddress(await getUnderlyingToken(module, wrapper)) !== wanted)
          throw new ErrorException(`${wrapper} does not wrap ${wanted}`);
        return evmlAddress(wrapper);
      }
      const bySelf = tokens.find(
        (t) => isAddress(t.address) && getAddress(t.address) === wanted,
      );
      if (bySelf) return evmlAddress(getAddress(bySelf.address));
      throw new ErrorNotFound(
        `no SuperToken wrapping ${wanted} found in ${tokenListUrl(module)} for ${chainLabel(chainId)}`,
      );
    }

    // A qualified completion selects the wrapper itself. A bare address
    // would instead look for a wrapper of that address first.
    const qualified = qualifiedSuperToken(symbolOrUnderlying);
    const bySymbol = tokens.find((t) =>
      qualified
        ? t.symbol === qualified.symbol &&
          isAddress(t.address) &&
          getAddress(t.address) === qualified.address
        : t.symbol === symbolOrUnderlying,
    );
    if (bySymbol) return evmlAddress(getAddress(bySymbol.address));
    throw new ErrorNotFound(
      `SuperToken ${symbolOrUnderlying} not found in ${tokenListUrl(module)} for ${chainLabel(chainId)}`,
    );
  },
});
