import "../setup";
import { afterEach, describe, expect, it } from "bun:test";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import { TWAP_CREATION_CHAINS, TWAP_NETWORKS } from "../../src/twap/networks";
import { checkTwapService } from "../../src/twap/serviceCheck";
import { SOME_ADDRESS } from "../fixtures";
import { server } from "../setup";

afterEach(() => server.resetHandlers());
describe("TWAP > explicit read-only release service check", () => {
  const txHash = `0x${"ab".repeat(32)}` as const;
  const uid =
    `0x${"cd".repeat(32)}${SOME_ADDRESS.slice(2).toLowerCase()}12345678` as const;
  function fixtures(
    chainId: number,
    age = 0,
    scheme = "eip1271",
    overrides: {
      parent?: Record<string, unknown>;
      orderOwner?: unknown;
      partUid?: string;
    } = {},
  ) {
    const partUid = overrides.partUid ?? uid;
    let partRequests = 0;
    server.use(
      http.post(
        "https://programmatic-orders.cow.fi/graphql",
        async ({ request }) => {
          const body = (await request.json()) as { query: string };
          if (body.query.includes("query Parts")) partRequests++;
          return HttpResponse.json({
            data: body.query.includes("query Parts")
              ? {
                  partOrders: {
                    items: [{ orderUid: partUid, status: "fulfilled" }],
                    totalCount: 1,
                  },
                }
              : {
                  programmaticOrders: {
                    items: [
                      {
                        chainId,
                        eventId: "fixture",
                        owner: SOME_ADDRESS,
                        txHash,
                        creationDate: String(
                          Math.floor(Date.now() / 1000) - age,
                        ),
                        ...overrides.parent,
                      },
                    ],
                    totalCount: 1,
                  },
                },
          });
        },
      ),
      http.post(
        `https://api.cow.fi/${TWAP_NETWORKS[chainId].slug}/api/v1/orders/by_uids`,
        () =>
          HttpResponse.json([
            {
              order: {
                uid: partUid,
                owner: overrides.orderOwner ?? SOME_ADDRESS,
                status: "fulfilled",
                signingScheme: scheme,
              },
            },
          ]),
      ),
    );
    return () => partRequests;
  }
  it.each([...TWAP_CREATION_CHAINS])(
    "checks recent parent and child service observations on chain %s",
    async (chain) => {
      fixtures(chain);
      const evidence = await checkTwapService(chain);
      expect(evidence.chainId).toBe(chain);
      expect(evidence.partUid).toBe(uid);
      expect(evidence.registrationTx).toBe(txHash);
      expect(evidence.upstream.frontend).toHaveLength(40);
    },
  );
  for (const [label, overrides] of [
    ["blank event id", { parent: { eventId: " " } }],
    [
      "array timestamp",
      { parent: { creationDate: [Math.floor(Date.now() / 1000)] } },
    ],
    [
      "malformed owner",
      { parent: { owner: "invalid" }, orderOwner: "invalid" },
    ],
    ["array order owner", { orderOwner: [SOME_ADDRESS] }],
    ["different owner inside the UID", { partUid: `0x${"cd".repeat(56)}` }],
    ["truncated UID", { partUid: uid.slice(0, -1) }],
  ] as const) {
    it(`rejects invalid service evidence (${label})`, async () => {
      const partRequests = fixtures(100, 0, "eip1271", overrides);
      await expect(checkTwapService(100)).rejects.toThrow(
        "support not confirmed",
      );
      if ("parent" in overrides) expect(partRequests()).toBe(0);
    });
  }

  it("rejects stale records, wrong signing schemes and an unavailable indexer", async () => {
    fixtures(100, 8 * 86400);
    await expect(checkTwapService(100)).rejects.toThrow("seven days");
    fixtures(100, 0, "eip712");
    await expect(checkTwapService(100)).rejects.toThrow(
      "support not confirmed",
    );
    server.use(
      http.post(
        "https://programmatic-orders.cow.fi/graphql",
        () => new HttpResponse(null, { status: 503 }),
      ),
    );
    await expect(checkTwapService(100)).rejects.toThrow("503");
  });
});
