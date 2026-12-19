import { describe, expect, it } from "bun:test";
import type { ProgressAmount } from "../../src/types/progress";
import { downloadProgress, readBytes } from "../../src/utils/artifacts";
import { progressAmount } from "../../src/utils/format";

const body = (...chunks: number[][]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });

describe("readBytes", () => {
  it("reads the whole body and says how much of it has arrived", async () => {
    const seen: [number, number | undefined][] = [];
    const bytes = await readBytes(
      new Response(body([1, 2], [3]), { headers: { "content-length": "3" } }),
      (done, total) => seen.push([done, total]),
    );
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(seen).toEqual([
      [0, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it("drops a length the body turns out to be longer than", async () => {
    const seen: [number, number | undefined][] = [];
    await readBytes(
      new Response(body([1, 2], [3, 4]), {
        headers: { "content-length": "3" },
      }),
      (done, total) => seen.push([done, total]),
    );
    expect(seen.at(-1)).toEqual([4, undefined]);
  });

  it("reads a body nobody follows", async () => {
    expect([...(await readBytes(new Response(body([1], [2]))))]).toEqual([
      1, 2,
    ]);
  });
});

describe("downloadProgress", () => {
  const follow = () => {
    const seen: (ProgressAmount | undefined)[] = [];
    const download = downloadProgress(
      {
        busy: (text, amount) => {
          expect(text).toBe("Fetching" as never);
          seen.push(amount);
        },
      },
      "Fetching",
    );
    return { seen, download };
  };

  it("adds up the downloads going on at once", () => {
    const { seen, download } = follow();
    const [a, b] = [download(), download()];
    a(1, 10);
    b(0, 30);
    b(19, 30);
    expect(seen).toEqual([
      undefined,
      { done: 1, total: 10, unit: "bytes" },
      { done: 1, total: 40, unit: "bytes" },
      { done: 20, total: 40, unit: "bytes" },
    ]);
  });

  it("gives no total while one of them has no known size", () => {
    const { seen, download } = follow();
    download()(1, 10);
    download()(5);
    expect(seen.at(-1)).toEqual({ done: 6, total: undefined, unit: "bytes" });
  });
});

describe("progressAmount", () => {
  it("reads bytes and counts, with and without a total", () => {
    const bytes = (done: number, total?: number) =>
      progressAmount({ done, total, unit: "bytes" });
    expect(bytes(3_200_000, 12_000_000)).toBe("3.2 / 12.0 MB");
    expect(bytes(0, 340_000)).toBe("0 / 340 kB");
    expect(bytes(3_200_000)).toBe("3.2 MB");
    expect(bytes(45_000)).toBe("45 kB");
    expect(bytes(0)).toBeUndefined();
    expect(progressAmount({ done: 340, total: 1200 })).toBe("340 / 1,200");
    expect(progressAmount({})).toBeUndefined();
  });
});
