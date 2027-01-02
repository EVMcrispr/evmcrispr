import {
  chainLabel,
  defineCommand,
  ErrorException,
  encodeAction,
  Num,
  phrase,
  rethrowUnanswered,
  tokenAmount,
} from "@evmcrispr/sdk";
import type { Address, PublicClient } from "viem";
import {
  hashDomain,
  isAddressEqual,
  isHex,
  maxUint256,
  parseAbi,
  parseSignature,
  verifyTypedData,
} from "viem";
import type Token from "..";

const PERMIT_ABI = parseAbi([
  "function nonces(address owner) view returns (uint256)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);

const DOMAIN_TYPE = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
] as const;

const PERMIT_TYPE = [
  { name: "owner", type: "address" },
  { name: "spender", type: "address" },
  { name: "value", type: "uint256" },
  { name: "nonce", type: "uint256" },
  { name: "deadline", type: "uint256" },
] as const;

/** Reconstruct the token's EIP-712 domain: eip712Domain() (EIP-5267) when
 *  available, otherwise name() plus version(), defaulting version to "1". */
async function resolveDomain(
  client: PublicClient,
  token: Address,
  chainId: number,
) {
  try {
    const [, name, version, domainChainId, verifyingContract] =
      await client.readContract({
        address: token,
        abi: PERMIT_ABI,
        functionName: "eip712Domain",
      });
    return {
      name,
      version,
      chainId: Number(domainChainId),
      verifyingContract,
    };
  } catch (err) {
    rethrowUnanswered(err);
    // pre-EIP-5267 token
  }

  let name: string;
  try {
    name = await client.readContract({
      address: token,
      abi: PERMIT_ABI,
      functionName: "name",
    });
  } catch (err) {
    rethrowUnanswered(err);
    throw new ErrorException(
      "could not read the token name to build the EIP-712 domain",
    );
  }

  let version = "1";
  try {
    version = await client.readContract({
      address: token,
      abi: PERMIT_ABI,
      functionName: "version",
    });
  } catch (err) {
    rethrowUnanswered(err);
    // tokens without version() almost always use "1"
  }

  return { name, version, chainId, verifyingContract: token };
}

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Typed-data signatures bind concrete owners, spenders, amounts, nonces and deadlines.",
  },
  name: "permit",
  description:
    "Approve a spender through an EIP-2612 permit signed by the connected wallet, encoded as a permit() call anyone can submit.",
  args: [
    {
      name: "amount",
      type: "number",
      description: "Allowance in token units (wei)",
    },
    { name: "token", type: "address", description: "Token address" },
    { name: "for", type: "keyword" },
    { name: "spender", type: "address", description: "Spender address" },
  ],
  opts: [
    {
      name: "deadline",
      type: "number",
      description: "Permit expiry as a Unix timestamp (defaults to no expiry)",
    },
  ],
  async run(
    module: Token,
    { amount, token: { value: token }, spender: { value: spender } },
    { opts, interpreters, report },
  ) {
    const { actionCallback, dispatch } = interpreters;
    if (!actionCallback || !dispatch) {
      throw new ErrorException(
        "token:permit requires an execution context with wallet access",
      );
    }

    const value = Num(amount).toBigInt();
    const deadline =
      opts.deadline !== undefined ? Num(opts.deadline).toBigInt() : maxUint256;
    if (value < 0n || value > maxUint256)
      throw new ErrorException("<amount> must fit in a uint256");
    if (deadline < 0n || deadline > maxUint256)
      throw new ErrorException("--deadline must fit in a uint256");

    const owner = await module.getConnectedAccount(true);
    const client = await module.getClient();
    const chainId = await module.getChainId();
    const checkDeadline = async (at: typeof client) => {
      if (deadline !== maxUint256 && deadline < (await at.getBlock()).timestamp)
        throw new ErrorException("--deadline has already passed");
    };
    const readNonce = (at: typeof client) =>
      at.readContract({
        address: token,
        abi: PERMIT_ABI,
        functionName: "nonces",
        args: [owner],
      });

    let nonce: bigint;
    let separator: `0x${string}`;
    try {
      [nonce, separator] = await Promise.all([
        readNonce(client),
        client.readContract({
          address: token,
          abi: PERMIT_ABI,
          functionName: "DOMAIN_SEPARATOR",
        }),
      ]);
    } catch (err) {
      rethrowUnanswered(err);
      throw new ErrorException(
        "token does not support EIP-2612 permit (missing nonces(address) or DOMAIN_SEPARATOR())",
      );
    }

    const domain = await resolveDomain(client, token, chainId);
    // A token says its own domain: one that names another contract or chain
    // would have the wallet sign a permit for that one instead.
    if (
      !isAddressEqual(domain.verifyingContract, token) ||
      domain.chainId !== chainId
    )
      throw new ErrorException(
        `the token's signing domain is of ${domain.verifyingContract} on ${chainLabel(domain.chainId)}, not of ${token} on ${chainLabel(chainId)}; the permit was not signed`,
      );
    const domainHash = hashDomain({
      domain: { ...domain, chainId: BigInt(domain.chainId) },
      types: { EIP712Domain: DOMAIN_TYPE },
    });
    if (domainHash !== separator) {
      throw new ErrorException(
        "could not reproduce the token DOMAIN_SEPARATOR; nonstandard permit implementations (e.g. DAI-style) are not supported",
      );
    }

    await checkDeadline(await module.getLiveClient());
    const permit = {
      types: { EIP712Domain: DOMAIN_TYPE, Permit: PERMIT_TYPE },
      primaryType: "Permit",
      domain,
      message: { owner, spender, value, nonce, deadline },
    } as const;
    const typedData = JSON.stringify(permit, (_, field) =>
      typeof field === "bigint" ? field.toString() : field,
    );

    const task = report.task(
      phrase("Permit $amount to $spender", {
        amount: tokenAmount(token, value),
        spender,
      }),
    );
    // Signed first, then submitted as a transaction.
    task.plan([{ title: "sign the permit" }, { title: "submit the permit" }]);
    const answer = await task.ask(
      "sign the permit",
      {
        type: "wallet",
        method: "eth_signTypedData_v4",
        params: [owner, typedData],
      },
      {
        say: (status) =>
          phrase("Signature: $status\n\nToken `$token`", { status, token }),
      },
    );
    if (
      !isHex(answer) ||
      answer.length !== 132 ||
      !(await verifyTypedData({
        ...permit,
        domain: { ...domain, chainId: BigInt(domain.chainId) },
        address: owner,
        signature: answer,
      }).catch(() => false))
    )
      throw new ErrorException(`Invalid permit signature for ${owner}`);
    task.note("Signed");
    const { r, s, v, yParity } = parseSignature(answer);

    // The wallet prompt can outlive the deadline or overlap another permit.
    const live = await module.getLiveClient();
    await checkDeadline(live);
    if ((await readNonce(live)) !== nonce)
      throw new ErrorException(
        "The permit nonce changed while signing. Check the current allowance before retrying.",
      );

    const action = encodeAction(
      token,
      "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
      [
        owner,
        spender,
        Num.fromBigInt(value),
        Num.fromBigInt(deadline),
        Num.fromBigInt(v ?? BigInt(yParity) + 27n),
        r,
        s,
      ],
    );
    return task
      .send("submit the permit", action, { noun: "permit" })
      .done("Permitted");
  },
});
