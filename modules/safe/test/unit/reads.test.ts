import { describe, it } from "bun:test";
import type { NodesInterpreters } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import type { PublicClient } from "viem";
import type Safe from "../../src";
import { MODULE_PROXY_FACTORY, SENTINEL } from "../../src/addresses";
import { resolveOwnerPath } from "../../src/utils/nested";
import {
  pendingForRead,
  recordApproval,
  recordExecution,
} from "../../src/utils/pending";
import {
  assertSafeVersion,
  findListPredecessor,
  getModules,
} from "../../src/utils/reads";
import { pickDeployedMastercopy } from "../../src/utils/zodiac";

const A = "0x1111111111111111111111111111111111111111" as const;
const B = "0x2222222222222222222222222222222222222222" as const;
const C = "0x3333333333333333333333333333333333333333" as const;

it("follows only the executions recorded for this Safe and batch", async () => {
  const module = { getChainId: async () => 1 } as Safe;
  const batch = () =>
    ({
      batchContext: { name: "batch", hasActions: true },
    }) as NodesInterpreters;
  const context = batch();
  const read = (ctx = context) =>
    pendingForRead(module, ctx, "safe:nonce", A).catch((e: Error) => e.message);
  recordExecution(module, context, 1, B);
  expect(await read()).to.include("cannot observe");
  recordExecution(module, context, 1, A);
  recordApproval(module, context, 1, A, B, "0xab");
  const pending = await pendingForRead(module, context, "safe:nonce", A);
  expect(pending.executions).to.equal(1n);
  expect(pending.approvals.size).to.equal(1);
  expect(await read(batch())).to.include("cannot observe");
});

it("does not turn a cycle back to the parent into an owner path", async () => {
  const client = {
    getCode: async () => "0x60",
    readContract: async ({
      address,
      functionName,
    }: {
      address: string;
      functionName: string;
    }) => (functionName === "VERSION" ? "1.4.1" : address === A ? [B, C] : [A]),
  };
  const module = { getClient: async () => client } as unknown as Safe;
  expect(await resolveOwnerPath(module, A, C)).to.eql([A]);
  const via = await resolveOwnerPath(module, A, C, B).catch(
    (e: Error) => e.message,
  );
  expect(via).to.include("does not own");
});

it("never asks an owner without code for a Safe version", async () => {
  const reads: string[] = [];
  const client = {
    getCode: async () => "0x",
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.push(functionName);
      return [B];
    },
  };
  const module = { getClient: async () => client } as unknown as Safe;
  const result = await resolveOwnerPath(module, A, C).catch(
    (e: Error) => e.message,
  );
  expect(result).to.include("not an owner");
  expect(reads).to.eql(["getOwners"]);
});

it("chooses the first deployed Zodiac mastercopy, skipping empty code", async () => {
  const client = {
    getCode: async ({ address }: { address: string }) => {
      if (address === MODULE_PROXY_FACTORY || address === C) return "0x60";
      return address === A ? undefined : "0x";
    },
  };
  expect(
    await pickDeployedMastercopy(
      client as unknown as PublicClient,
      [A, B, C],
      "Roles",
    ),
  ).to.equal(C);
});

describe("Safe > utils > getModules", () => {
  for (const [version, next] of [
    ["1.3", C],
    ["1.4+", B],
  ]) {
    it(`keeps the first module of page two on Safe ${version}`, async () => {
      const readContract = async ({ args: [start] }: { args: string[] }) => {
        if (start === SENTINEL) return [[A, B], next];
        if (start === B) return [[C], SENTINEL];
        return [[], SENTINEL];
      };
      expect(await getModules({ readContract } as any, A)).to.eql([A, B, C]);
    });
  }
  it("stops if a page repeats an enabled module", async () => {
    let calls = 0;
    const readContract = async () =>
      ++calls === 1 ? [[A, B], B] : [[A], SENTINEL];
    let error: Error | undefined;
    await getModules({ readContract } as any, A).catch((e) => {
      error = e;
    });
    expect(error?.message).to.include("repeated");
  });
});

describe("Safe > utils > findListPredecessor", () => {
  it("returns the sentinel for the first entry", () => {
    expect(findListPredecessor([A, B, C], A, "owner")).to.equal(SENTINEL);
  });

  it("returns the previous entry otherwise", () => {
    expect(findListPredecessor([A, B, C], C, "owner")).to.equal(B);
  });

  it("matches addresses case-insensitively", () => {
    expect(
      findListPredecessor(
        [A, B],
        B.toUpperCase().replace("0X", "0x") as any,
        "owner",
      ),
    ).to.equal(A);
  });

  it("throws when the entry is missing", () => {
    expect(() => findListPredecessor([A, B], C, "owner")).to.throw(
      "not found on the Safe",
    );
  });
});

describe("Safe > utils > assertSafeVersion", () => {
  const stub = (version: string | Error) =>
    ({
      readContract: async () => {
        if (version instanceof Error) throw version;
        return version;
      },
    }) as any;

  it("accepts 1.3.0 and newer", async () => {
    expect(await assertSafeVersion(stub("1.3.0"), A)).to.equal("1.3.0");
    expect(await assertSafeVersion(stub("1.4.1"), A)).to.equal("1.4.1");
  });

  it("rejects versions older than 1.3.0", async () => {
    for (const version of ["1.1.1", "1.2.0", "0.1.0"]) {
      let error: Error | undefined;
      await assertSafeVersion(stub(version), A).catch((e) => {
        error = e;
      });
      expect(error?.message).to.include("only Safe >=1.3.0 is supported");
    }
  });

  it("rejects contracts without VERSION()", async () => {
    let error: Error | undefined;
    await assertSafeVersion(stub(new Error("revert")), A).catch((e) => {
      error = e;
    });
    expect(error?.message).to.include("does not look like a Safe contract");
  });
});
