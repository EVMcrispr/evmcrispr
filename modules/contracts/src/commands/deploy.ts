import type { Param, TransactionAction } from "@evmcrispr/sdk";
import {
  BindingsSpace,
  chainLabel,
  defineCommand,
  ErrorException,
  encodeAction,
  encodeConstructorParams,
  fetchContractCreation,
  hasEtherscanAccess,
  resolveChainId,
  words,
} from "@evmcrispr/sdk";
import {
  getSmartCompileContext,
  hasRuntimeValue,
  isRuntimeValue,
  type RuntimeValue,
  smartAbiParameters,
  smartRawAction,
  smartRead,
} from "@evmcrispr/sdk/onchain";
import {
  concatHex,
  encodeAbiParameters,
  getAddress,
  getContractAddress,
  isAddressEqual,
  isHex,
  keccak256,
  pad,
  parseAbiItem,
  size,
  slice,
  zeroAddress,
} from "viem";
import type Contracts from "..";
import { parseCompilation } from "../utils/compilation";

const ARACHNID_CREATE2 = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
const CREATEX = "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed";
const CREATE3_PROXY_INITCODE =
  "0x67363d3d37363d34f03d5260086018f3" as `0x${string}`;
const CREATE3_PROXY_INITCODE_HASH = keccak256(CREATE3_PROXY_INITCODE);
const ZERO_ADDR_BYTES20 = pad("0x", { size: 20 });

export default defineCommand<Contracts>({
  smartSupport: {
    kind: "runtime",
    reason:
      "CREATE3 accepts runtime initialization inputs; CREATE2 address prediction requires static init code.",
  },
  name: "deploy",
  description:
    "Deploy a contract from raw creation bytecode. Binds the predicted address to <variable>. Mirror an existing deployment with --mirror-chain / --mirror-address (fetches the original creation bytecode from Etherscan).",
  batchable: (_args, opts) =>
    opts.create2 !== undefined || opts.create3 !== undefined
      ? true
      : "plain CREATE deployments cannot be batched (use --create2 or --create3)",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the deployed contract address to",
    },
    {
      name: "bytecode",
      runtime: true,
      type: ["bytes", "array"],
      optional: true,
      description:
        "Creation bytecode, or the compilation @contracts:solidity returns (runtime values require --create3). Constructor args are appended automatically when --constructor is set. Omit when using --mirror-chain / --mirror-address to mirror an existing deployment.",
    },
  ],
  opts: [
    {
      name: "mirror-chain",
      type: "chain",
      description:
        "Chain (id or viem name like `optimism`) to fetch the creation bytecode from (Etherscan V2). Defaults to the current chain when only --mirror-address is set. Requires --mirror-address.",
    },
    {
      name: "mirror-address",
      type: "address",
      description:
        "Address of an existing deployment to mirror. The original creation bytecode (with constructor args already appended) is fetched from Etherscan and used as the init code for this deployment.",
    },
    {
      name: "constructor",
      type: "string",
      description:
        "Constructor signature like `constructor(uint256,address)`. Requires --constructor-args. Mutually exclusive with --mirror-address.",
    },
    {
      name: "constructor-args",
      runtime: true,
      type: "array",
      description:
        "Constructor arguments as an array literal, e.g. [100e18 @me true]. Requires --constructor; runtime inputs require --create3.",
    },
    {
      name: "create2",
      type: "bytes32",
      description:
        "Salt for CREATE2 deployment. Defaults to the Arachnid deterministic deployer; override factory with --via.",
    },
    {
      name: "create3",
      type: "bytes32",
      description:
        "Salt for CREATE3 deployment. Defaults to the CreateX factory; override with --via.",
    },
    {
      name: "via",
      type: "address",
      description:
        "Override the default factory address used by --create2 / --create3.",
    },
    {
      name: "from",
      type: "address",
      description:
        "Deprecated: run the command inside `switch --as <address> ( … )`. Sender address. Defaults to the acting account. For plain CREATE this is also the prediction deployer.",
      deprecated: "Wrap the command in `switch --as <address> ( … )` instead.",
    },
    {
      name: "value",
      runtime: true,
      type: "number",
      description: "ETH to send with the deployment (in wei)",
    },
    { name: "gas", type: "number", description: "Gas limit" },
    {
      name: "max-fee-per-gas",
      type: "number",
      description: "Max fee per gas (EIP-1559)",
    },
    {
      name: "max-priority-fee-per-gas",
      type: "number",
      description: "Max priority fee per gas (EIP-1559)",
    },
    {
      name: "nonce",
      type: "number",
      description:
        "Transaction nonce override. For plain CREATE deployments it also pins the predicted contract address.",
    },
  ],
  async run(module, { variable, bytecode: code }, { opts, report }) {
    const bytecode = Array.isArray(code)
      ? parseCompilation("deploy: <bytecode>", code)[0]
      : code;
    const ctorSig = Object.hasOwn(opts, "constructor")
      ? // biome-ignore lint/complexity/useLiteralKeys: dot access resolves to Object.prototype.constructor (Function)
        (opts["constructor"] as string | undefined)
      : undefined;
    const ctorArgs = opts["constructor-args"] as Param[] | undefined;

    if (ctorSig && !ctorArgs) {
      throw new ErrorException(
        "deploy --constructor requires --constructor-args (use [] for zero args)",
      );
    }
    if (!ctorSig && ctorArgs) {
      throw new ErrorException(
        "deploy --constructor-args requires --constructor",
      );
    }
    if (opts.create2 && opts.create3) {
      throw new ErrorException(
        "deploy: --create2 and --create3 are mutually exclusive",
      );
    }
    if (opts.via && !opts.create2 && !opts.create3) {
      throw new ErrorException("deploy: --via requires --create2 or --create3");
    }

    const mirrorChainOptRaw = opts["mirror-chain"];
    const mirrorChainOpt =
      mirrorChainOptRaw === undefined
        ? undefined
        : resolveChainId(mirrorChainOptRaw);
    const mirrorAddressOpt = opts["mirror-address"] as
      | `0x${string}`
      | undefined;
    const isMirror =
      mirrorChainOpt !== undefined || mirrorAddressOpt !== undefined;

    if (mirrorChainOpt !== undefined && mirrorAddressOpt === undefined) {
      throw new ErrorException(
        "deploy: --mirror-chain requires --mirror-address (no implicit source contract is available before deployment)",
      );
    }
    if (isMirror && bytecode !== undefined) {
      throw new ErrorException(
        "deploy: <bytecode> and --mirror-address are mutually exclusive — mirror mode fetches the creation bytecode from Etherscan",
      );
    }
    if (isMirror && (ctorSig || ctorArgs)) {
      throw new ErrorException(
        "deploy: --constructor / --constructor-args are not allowed with --mirror-address — the fetched creation bytecode already includes the original constructor arguments",
      );
    }
    if (!isMirror && bytecode === undefined) {
      throw new ErrorException(
        "deploy: <bytecode> is required (or pass --mirror-address to mirror an existing deployment)",
      );
    }

    if (hasRuntimeValue([bytecode, ctorArgs]) && !opts.create3)
      throw new ErrorException(
        "runtime initialization inputs require --create3; CREATE2 predicts its address from the init code",
      );
    let initCode: `0x${string}` | RuntimeValue;

    if (isMirror) {
      if (!hasEtherscanAccess()) {
        throw new ErrorException(
          "deploy: mirroring an existing deployment via --mirror-address needs access to Etherscan — set the VITE_ETHERSCAN_API_KEY env var",
        );
      }

      const targetChainId = await module.getChainId();
      const mirrorChain = mirrorChainOpt ?? targetChainId;
      const mirrorAddress = getAddress(mirrorAddressOpt as `0x${string}`);

      report.busy(
        words`Fetching the creation bytecode of ${mirrorAddress} on ${words.chain(mirrorChain)}`,
      );
      const creation = await fetchContractCreation(mirrorChain, mirrorAddress);
      if (!creation) {
        throw new ErrorException(
          `deploy: no creation record on ${chainLabel(mirrorChain)} for address ${mirrorAddress}`,
        );
      }
      const fetched = creation.creationBytecode;
      if (!fetched || !isHex(fetched) || fetched === "0x") {
        throw new ErrorException(
          `deploy: Etherscan did not return creationBytecode for ${chainLabel(mirrorChain)} address ${mirrorAddress}`,
        );
      }
      initCode = fetched as `0x${string}`;
    } else {
      initCode = bytecode as `0x${string}` | RuntimeValue;
      if (ctorSig) {
        if (hasRuntimeValue([initCode, ctorArgs])) {
          const constructorAbi = parseAbiItem(ctorSig);
          if (constructorAbi.type !== "constructor")
            throw new ErrorException("expected a constructor signature");
          if (constructorAbi.inputs.length !== ctorArgs!.length)
            throw new ErrorException(
              "constructor argument count does not match signature",
            );
          const encoded = smartAbiParameters(
            module,
            constructorAbi.inputs,
            ctorArgs!,
          );
          const ctx = getSmartCompileContext(module)!;
          initCode = smartRead(
            module,
            ctx.operators,
            "concat(bytes[],bytes) returns (bytes)",
            [[initCode, encoded], "0x"],
            { type: "bytes" },
          );
        } else {
          const encoded = encodeConstructorParams(ctorSig, ctorArgs ?? []);
          initCode = concatHex([initCode as `0x${string}`, encoded]);
        }
      }
    }

    const from =
      (opts.from as `0x${string}` | undefined) ??
      (await module.getConnectedAccount());

    let action: TransactionAction;
    let predicted: `0x${string}`;

    if (opts.create2) {
      const salt = pad(opts.create2 as `0x${string}`, { size: 32 });
      const factory =
        (opts.via as `0x${string}` | undefined) ??
        (ARACHNID_CREATE2 as `0x${string}`);
      predicted = getContractAddress({
        opcode: "CREATE2",
        from: factory,
        salt,
        bytecode: initCode as `0x${string}`,
      });
      const data = concatHex([salt, initCode as `0x${string}`]);
      action = isRuntimeValue(opts.value)
        ? { ...smartRawAction(factory, data, opts.value), from }
        : { to: factory, data, from };
    } else if (opts.create3) {
      const salt = pad(opts.create3 as `0x${string}`, { size: 32 });
      const factory =
        (opts.via as `0x${string}` | undefined) ?? (CREATEX as `0x${string}`);

      // Reject CreateX-style permissioned salts so client-side prediction stays
      // deterministic. See CreateX `_guard` logic:
      //   https://github.com/pcaversaccio/createx/blob/main/src/CreateX.sol
      const saltSenderPrefix = slice(salt, 0, 20);
      const saltCrossChainByte = slice(salt, 20, 21);
      const isPermissioned = isAddressEqual(
        saltSenderPrefix as `0x${string}`,
        from,
      );
      const isZeroProtected =
        saltSenderPrefix === ZERO_ADDR_BYTES20 && saltCrossChainByte === "0x01";
      if (isPermissioned || isZeroProtected) {
        throw new ErrorException(
          "deploy --create3: permissioned salts are not supported (first 20 bytes of salt must not equal the sender, and a zero-prefixed salt must not have 0x01 in byte 20)",
        );
      }

      const guardedSalt = keccak256(
        encodeAbiParameters([{ type: "bytes32" }], [salt]),
      );
      const proxy = getContractAddress({
        opcode: "CREATE2",
        from: factory,
        salt: guardedSalt,
        bytecodeHash: CREATE3_PROXY_INITCODE_HASH,
      });
      predicted = getContractAddress({ from: proxy, nonce: 1n });

      action = encodeAction(
        factory,
        "deployCreate3(bytes32,bytes) returns (address)",
        [salt, initCode],
        {
          from,
          value:
            opts.value === undefined
              ? undefined
              : isRuntimeValue(opts.value)
                ? opts.value
                : BigInt(opts.value),
        },
      );
    } else {
      predicted = await module.reserveNextAddress(
        from,
        opts.nonce !== undefined ? { nonce: BigInt(opts.nonce) } : {},
      );
      action = { data: initCode as `0x${string}`, from };
    }

    if (opts.value !== undefined && !isRuntimeValue(opts.value)) {
      action.value = BigInt(opts.value);
    }
    if (opts.gas !== undefined) {
      action.gas = BigInt(opts.gas);
    }
    if (opts["max-fee-per-gas"] !== undefined) {
      action.maxFeePerGas = BigInt(opts["max-fee-per-gas"]);
    }
    if (opts["max-priority-fee-per-gas"] !== undefined) {
      action.maxPriorityFeePerGas = BigInt(opts["max-priority-fee-per-gas"]);
    }
    if (opts.nonce !== undefined) {
      action.nonce = Number(opts.nonce);
    }

    if (!isRuntimeValue(initCode) && size(initCode) === 0) {
      throw new ErrorException("deploy: bytecode must be non-empty");
    }

    if (predicted === zeroAddress) {
      throw new ErrorException("deploy: predicted address is zero");
    }

    module.bindingsManager.setBinding(
      variable,
      predicted,
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );

    return report
      .task(words`Deploy a contract at ${predicted}`)
      .send("deploy the contract", action, { noun: "deployment" });
  },
});
