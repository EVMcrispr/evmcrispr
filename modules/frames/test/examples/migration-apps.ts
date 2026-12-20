import assert from "node:assert/strict";
import type { ModuleActionSimCtx } from "@evmcrispr/sdk";
import {
  type Address,
  concatHex,
  encodeErrorResult,
  encodeFunctionData,
  type Hex,
  keccak256,
  numberToHex,
  padHex,
  parseAbi,
  parseSignature,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { contracts } from "../../../../packages/test-utils/src/onchain/fixtures/safe7579.json";
import { compileFrameContract } from "../../scripts/compile";
import { encodeValidatorChange } from "../../src";
import type { MigrationHost } from "./migration-host";

const safeAbi = parseAbi([
  "function setup(address[],uint256,address,bytes,address,address,uint256,address)",
  "function checkSignatures(address,bytes32,bytes) view",
  "function isOwner(address) view returns (bool)",
]);
const asset = compileFrameContract(
  "TestAsset",
  `
pragma solidity 0.8.28;
import "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
contract TestAsset is ERC20Permit {
 constructor() ERC20("TestAsset","TEST") ERC20Permit("TestAsset") {}
}`,
);

export async function applications(
  { ref: { account, validator }, payer: caller, seed }: MigrationHost,
  old: PrivateKeyAccount,
) {
  const singleton = await seed(contracts.Safe.bytecode as Hex);
  assert(singleton);
  async function safe(owner: Address) {
    const proxy = await seed(
      concatHex([contracts.SafeProxy.bytecode as Hex, padHex(singleton!)]),
    );
    assert(proxy);
    await seed(
      encodeFunctionData({
        abi: safeAbi,
        functionName: "setup",
        args: [
          [owner],
          1n,
          zeroAddress,
          "0x",
          zeroAddress,
          zeroAddress,
          0n,
          zeroAddress,
        ],
      }),
      proxy,
    );
    return proxy;
  }
  const ownerSafe = await safe(old.address);
  const accountSafe = await safe(account);
  const token = await seed(asset.bytecode);
  assert(token);
  const hash = keccak256(toHex("Local rehearsal only"));
  const signature = await old.sign({ hash });
  // Safe v=0: contract owner, offset of dynamic signature, length, payload.
  const word = numberToHex(65n, { size: 32 });
  const contractSignature = concatHex([
    padHex(account),
    word,
    "0x00",
    word,
    signature,
  ]);
  const check = (sig: Hex) =>
    encodeFunctionData({
      abi: safeAbi,
      functionName: "checkSignatures",
      args: [caller, hash, sig],
    });
  const valid = encodeFunctionData({
    abi: parseAbi([
      "function isValidSignature(bytes32,bytes) view returns (bytes4)",
    ]),
    functionName: "isValidSignature",
    args: [hash, signature],
  });
  const uninstall = encodeValidatorChange({ kind: "uninstall", validator });
  const permit = async (owner: Address) => {
    const deadline = 2100000000n;
    const { v, r, s } = parseSignature(
      await old.signTypedData({
        domain: {
          name: "TestAsset",
          version: "1",
          chainId: 31337,
          verifyingContract: token,
        },
        types: {
          Permit: [
            { name: "owner", type: "address" },
            { name: "spender", type: "address" },
            { name: "value", type: "uint256" },
            { name: "nonce", type: "uint256" },
            { name: "deadline", type: "uint256" },
          ],
        },
        primaryType: "Permit",
        message: { owner, spender: caller, value: 123n, nonce: 0n, deadline },
      }),
    );
    return encodeFunctionData({
      abi: asset.abi,
      functionName: "permit",
      args: [owner, caller, 123n, deadline, Number(v), r, s],
    });
  };
  const externalPermit = await permit(old.address);
  const accountPermit = await permit(account);
  const invalidSigner = encodeErrorResult({
    abi: asset.abi,
    errorName: "ERC2612InvalidSigner",
    args: [old.address, account],
  });

  return async (sim: ModuleActionSimCtx) => {
    const call = async (
      to: Address,
      data: Hex,
      isStatic = true,
      revert?: Hex,
    ) => {
      const result = await sim.call({
        caller,
        to,
        data,
        gas: 1200000n,
        stateGas: 1000000n,
        isStatic,
        observe: to === accountSafe && revert === "0x" ? [0xfa] : undefined,
        value: 0n,
      });
      if (to === accountSafe && revert === "0x") {
        assert(
          result.steps?.some(
            (step) => step.opcode === 0xfa && step.stack[1] === BigInt(account),
          ),
          "Missing Safe STATICCALL to the frame account",
        );
      }
      assert.equal(
        result.success,
        revert === undefined,
        result.error ?? "unexpected success",
      );
      if (revert !== undefined) {
        if (revert === "0x") assert.match(result.error ?? "", /revert/i);
        assert.equal(result.returnData, revert);
      }
      return result.returnData;
    };
    await sim.checkpoint();
    try {
      for (const [proxy, owner] of [
        [ownerSafe, old.address],
        [accountSafe, account],
      ] as const)
        assert.equal(
          await call(
            proxy,
            encodeFunctionData({
              abi: safeAbi,
              functionName: "isOwner",
              args: [owner],
            }),
          ),
          padHex("0x01"),
        );
      assert.equal(await call(ownerSafe, check(signature)), "0x");
      await call(accountSafe, check(contractSignature), true, "0x");
      await call(account, valid, true, "0x");
      await call(
        account,
        uninstall,
        false,
        toFunctionSelector("Unauthorized()"),
      );
      await call(token, accountPermit, false, invalidSigner);
      await call(token, externalPermit, false);
      const allowance = await call(
        token,
        encodeFunctionData({
          abi: asset.abi,
          functionName: "allowance",
          args: [old.address, caller],
        }),
      );
      return {
        externalOwner: {
          safe: "accepted",
          permitAllowance: String(BigInt(allowance)),
        },
        frameAccount: {
          safe: "empty revert",
          erc1271: "empty revert",
          permit: "ERC2612InvalidSigner",
          foreignUninstall: "Unauthorized",
        },
      };
    } finally {
      await sim.revert();
    }
  };
}
