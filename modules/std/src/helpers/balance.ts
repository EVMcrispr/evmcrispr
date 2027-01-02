import { defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  callReadOperand,
  coreCall,
  encodeOpRead,
  isLiveArg,
  liveRead,
  OP_SELECTORS,
  operandNode,
  readTarget,
  tokenRead,
} from "@evmcrispr/sdk/onchain";
import { balanceParam } from "@evmcrispr/sdk/onchain/compiler";
import type { AbiFunction } from "viem";
import { getAddress, isAddress, parseAbiItem, zeroAddress } from "viem";
import type Std from "..";
import { resolveToken } from "./token";

const BALANCE_OF_ABI = parseAbiItem(
  "function balanceOf(address) view returns (uint256)",
) as AbiFunction;

export default defineHelper({
  name: "balance",
  inTitles: true,
  batchable: false,
  description:
    "Balance in base units: the native balance for ETH, or an ERC-20 balanceOf for any token symbol or address.",
  compileDescription:
    "The token and the holder may each be a `::!` call resolving to an address.",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "token-symbol",
      description:
        "ETH (native) or a token symbol/address resolved like @token",
    },
    {
      name: "holder",
      type: "address",
      description: "Account address",
    },
  ],
  async run(module: Std, { token: tokenArg, holder: { value: holder } }) {
    const token = String(tokenArg);

    const tokenAddr = await resolveToken(module, token);
    const client = await module.getClient();

    if (tokenAddr === zeroAddress) {
      const balance = await client.getBalance({ address: holder });
      return Num.fromBigInt(balance);
    }

    const balance = await client.readContract({
      address: tokenAddr,
      abi: [
        parseAbiItem("function balanceOf(address owner) view returns (uint)"),
      ],
      functionName: "balanceOf",
      args: [holder],
    });

    return Num.fromBigInt(balance);
  },
  compile: async (ctx, node): Promise<Scalar> => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@balance! expects (token account), e.g. @balance!(ETH @me) or @balance!(WETH @me)",
      );
    }
    const [tokenNode, accountNode] = node.args;
    const token = await readTarget(ctx, "balance!", tokenNode, (value) =>
      resolveToken(ctx.module, String(value)),
    );
    const native = token === zeroAddress;

    // The BALANCE fetcher takes both addresses as literals.
    if (typeof token === "string" && !native && isLiveArg(ctx, accountNode)) {
      return callReadOperand(ctx, token, BALANCE_OF_ABI, [accountNode]);
    }
    const account = await readTarget(ctx, "balance!", accountNode, (value) => {
      if (typeof value !== "string" || !isAddress(value)) {
        throw new ErrorException(
          `@balance! account must resolve to an address, got ${value}`,
        );
      }
      return getAddress(value);
    });
    if (typeof token === "string" && typeof account === "string")
      return liveRead(balanceParam(token, account), "uint256");

    const balance =
      typeof account === "string"
        ? liveRead(balanceParam(zeroAddress, account), "uint256")
        : coreCall(
            ctx,
            encodeOpRead(ctx.operators, OP_SELECTORS.balance, [account]),
            "uint256",
          );
    if (typeof token === "string") return balance;
    const erc20 = await callReadOperand(ctx, token, BALANCE_OF_ABI, [
      typeof account === "string"
        ? { value: account }
        : operandNode(liveRead(account, "address")),
    ]);
    return tokenRead(ctx, token, balance.param, erc20.param);
  },
});
