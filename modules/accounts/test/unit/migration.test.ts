import { expect, it } from "bun:test";
import { migrationEvidence } from "../../src/migration";
import { safeBuild } from "../../src/runtime";

const oldProxy =
  "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c";
const proxy =
  "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f";
const oldL2 =
  "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff";
const l2 = "0x180193227186ccb85316c94db1f0d156ed932b14712cfaac78901899178572dc";
const safe =
  "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2";

it("matches each Safe singleton only with the corresponding proxy", () => {
  expect(safeBuild(oldProxy, oldL2)).toBe("safel2-1.4.1-safe7579-1.0.0");
  expect(safeBuild(proxy, l2)).toBe("safel2-1.5.0-safe7579-1.0.0");
  expect(safeBuild(proxy, safe)).toBe("safe-1.5.0-safe7579-1.0.0");
  for (const [p, s] of [
    [proxy, oldL2],
    [oldProxy, safe],
    [oldProxy, l2],
    ["0x", safe],
  ] as const)
    expect(() => safeBuild(p, s)).toThrow(/proxy mismatch/);
});

it("keeps the Ethereum builds and both SafeL2 versions separate from local evidence", () => {
  for (const build of [
    "kernel-0.3.1-ethereum",
    "nexus-1.2.0-ethereum-4f43",
    "nexus-1.2.0-ethereum-383e",
    "safel2-1.4.1-safe7579-1.0.0",
    "safel2-1.5.0-safe7579-1.0.0",
  ] as const) {
    const result = migrationEvidence(build, "2", 3);
    expect(result.evidence).toMatchObject({
      localRehearsal: "untested",
      method: null,
      clientReplay: "unverified",
    });
    expect(result.framesAvailable).toBe(false);
    expect(result.nextStep).toMatch(/rehearse/i);
  }
});

it("limits modeled Safe evidence to the two owner configurations exercised locally", () => {
  for (const [threshold, count, expected] of [
    ["1", 1, "modeled"],
    ["1", 3, "untested"],
    ["2", 2, "untested"],
    ["2", 3, "modeled"],
  ] as const) {
    const { evidence } = migrationEvidence(
      "safe-1.5.0-safe7579-1.0.0",
      threshold,
      count,
    );
    expect(evidence.localRehearsal).toBe(expected);
    expect(evidence.method).toBe(
      expected === "modeled" ? "safe-singleton" : null,
    );
  }
});
