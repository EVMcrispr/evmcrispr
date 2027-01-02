import { expect, it } from "bun:test";
import { mockAttesters } from "../../src/adapters/lib/cctpAttesters";

it("gives as many as the transmitter asks for, in the order it wants", () => {
  const all = mockAttesters(3n);
  expect(all).toHaveLength(3);
  expect(all.map(({ address }) => address.toLowerCase())).toEqual(
    all.map(({ address }) => address.toLowerCase()).sort(),
  );
  expect(mockAttesters(3n)).toEqual(all);
});

it("refuses a threshold no transmitter has before making any", () => {
  expect(() => mockAttesters(2n ** 200n)).toThrow("signatures");
});
