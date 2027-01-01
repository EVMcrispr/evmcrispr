import { expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { ActionDetails } from "../../src/components/execution/ActionDetails";
import { actionSummary } from "../../src/runs/action-summary";

test("the sign-only warning and each risky step appear once in the review", () => {
  const address = "0x1111111111111111111111111111111111111111";
  const warning = "This signature can authorize a real operation.";
  const description = actionSummary({
    type: "module",
    module: "accounts",
    kind: "userOperation",
    from: address,
    chainId: 1,
    data: {},
    description: {
      title: "Sign only",
      detail: "Signer",
      meta: "Fee",
      warning,
      steps: [
        {
          label: "Approve",
          call: {
            to: address,
            value: 0n,
            data: `0x095ea7b3${"0".repeat(24)}${address.slice(2)}${"f".repeat(64)}`,
          },
        },
      ],
      notes: [],
    },
  });
  const { container } = render(<ActionDetails description={description} />);
  for (const text of [warning, "unlimited token spending"]) {
    expect(description.warning).toContain(text);
    expect(container.textContent?.split(text)).toHaveLength(2);
  }
});
