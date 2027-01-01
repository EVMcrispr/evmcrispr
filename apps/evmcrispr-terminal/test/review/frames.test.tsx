import { expect, test } from "bun:test";
import type {
  LocalFrameHost,
  LocalFrameStatus,
} from "@evmcrispr/module-frames";
import type { ModuleAction } from "@evmcrispr/sdk";
import { act, fireEvent, screen } from "@testing-library/react";
import { RunCard } from "../../src/panel/space/RunCard";
import { testBrowser } from "../helpers/app";
import { fakeEvml } from "../helpers/fake-evml";
import { settle } from "../helpers/tabs";
import { renderInSpace } from "../setup/test-utils";

test("the held review shows the checked calls and predictions, then tracks accepted and pending from the host", async () => {
  const from = "0x000000000000000000000000000000000000dEaD";
  const action: ModuleAction = {
    type: "module",
    module: "frames",
    kind: "erc8286",
    chainId: 31337,
    from,
    data: {},
    description: {
      title: "Local batch",
      detail: "Signer Alice",
      meta: "cap",
      steps: [
        { label: "atomic group", call: { to: from, value: 7n, data: "0xff" } },
      ],
      notes: ["Fee cap 100 wei"],
      requireReview: true,
    },
  };
  let report!: (status: LocalFrameStatus) => void;
  const host = {
    prepare: async () => ({
      description: action.description,
      digest: "0x11",
      estimate: {
        baseFee: 1n,
        gasPrice: 2n,
        gasUsed: 10n,
        fee: 20n,
        maxCost: 90n,
        execution: "partial",
        frames: [
          {
            status: "success",
            rolledBack: true,
            gasUsed: 3n,
            stateGasUsed: 0n,
          },
        ],
      },
    }),
    approve() {},
  } as unknown as LocalFrameHost;
  const evml = fakeEvml([{ action }], async () => {});
  const app = testBrowser().tab({
    frames: async (notify) => {
      report = notify;
      return host;
    },
    evml: () => evml,
    wallet: async () => ({ client: evml.wallet, address: from }),
  });
  const id = await app.spaces.create({ text: "print 1", source: "user" });
  const space = await app.spaces.acquire(id);
  app.spaces.show(id);
  const run = await app.runs.start(id, { mode: "real" });
  if (!run.ok) throw Error(run.reason);
  await settle();
  renderInSpace(<RunCard runId={run.runId} open />, { app, space });
  const held = screen.getByRole("group", { name: "Held action" });
  for (const label of [
    "Unsigned rehearsal",
    "Only some calls are expected to succeed",
    "Signer Alice",
    "atomic group",
    "7 wei",
    "0xff",
    "20 wei",
    "Fee cap 100 wei",
    "rolled-back",
    "0x11",
  ])
    expect(held.textContent).toContain(label);
  const shown = app.runs.store.getState()[run.runId].held!
    .action as ModuleAction;
  expect(() => {
    shown.description.notes[0] = "tampered";
  }).toThrow();
  expect(() => {
    shown.description.steps[0].call!.value = 0n;
  }).toThrow();
  const context = {
    txHash: "0x4321",
  } as unknown as LocalFrameStatus["context"];
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await run.ended;
    report({ state: "accepted", context });
  });
  expect(screen.getByText("Simulated Frames accepted 0x4321")).toBeTruthy();
  await act(async () => report({ state: "pending", context }));
  expect(screen.getByText("Simulated Frames pending 0x4321")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});
