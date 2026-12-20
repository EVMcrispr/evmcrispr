import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from "bun:test";
import { toast } from "@repo/ui";
import {
  buildFileRef,
  collectDroppedUploads,
  dragHasFiles,
  extractPastedImages,
  flattenEntry,
  interceptImagePaste,
  isFileTooLarge,
  MAX_UPLOAD_BYTES,
  type UploadItem,
  uploadAt,
} from "../../src/editor/file-upload";

describe("buildFileRef", () => {
  test("wraps the CID in an @ipfs.get call", () => {
    expect(buildFileRef("QmXyz")).toBe('@ipfs.get("QmXyz")');
  });
});

describe("dragHasFiles", () => {
  test("accepts a drag carrying files", () => {
    expect(dragHasFiles({ types: ["Files"] } as unknown as DataTransfer)).toBe(
      true,
    );
    expect(
      dragHasFiles({
        types: ["text/plain", "Files"],
      } as unknown as DataTransfer),
    ).toBe(true);
  });

  test("rejects text-only drags and null", () => {
    expect(
      dragHasFiles({ types: ["text/plain"] } as unknown as DataTransfer),
    ).toBe(false);
    expect(dragHasFiles({ types: [] } as unknown as DataTransfer)).toBe(false);
    expect(dragHasFiles(null)).toBe(false);
  });
});

describe("extractPastedImages", () => {
  const item = (kind: string, type: string, file: File | null) => ({
    kind,
    type,
    getAsFile: () => file,
  });

  test("keeps only image file items", () => {
    const png = new File(["x"], "shot.png", { type: "image/png" });
    const dt = {
      items: [
        item("string", "text/plain", null),
        item("file", "image/png", png),
        item("file", "application/pdf", new File(["y"], "doc.pdf")),
      ],
    } as unknown as DataTransfer;
    expect(extractPastedImages(dt)).toEqual([png]);
  });

  test("drops items whose file is unavailable", () => {
    const dt = {
      items: [item("file", "image/png", null)],
    } as unknown as DataTransfer;
    expect(extractPastedImages(dt)).toEqual([]);
  });

  test("handles a null clipboard", () => {
    expect(extractPastedImages(null)).toEqual([]);
  });
});

describe("flattenEntry", () => {
  const fileEntry = (fullPath: string, file: File): FileSystemFileEntry =>
    ({
      isFile: true,
      isDirectory: false,
      fullPath,
      name: fullPath.split("/").pop(),
      file: (resolve: (f: File) => void) => resolve(file),
    }) as unknown as FileSystemFileEntry;

  const dirEntry = (
    fullPath: string,
    children: FileSystemEntry[],
  ): FileSystemDirectoryEntry => {
    // readEntries drains in batches: return everything once, then [].
    let drained = false;
    return {
      isFile: false,
      isDirectory: true,
      fullPath,
      name: fullPath.split("/").pop(),
      createReader: () => ({
        readEntries: (resolve: (entries: FileSystemEntry[]) => void) => {
          const batch = drained ? [] : children;
          drained = true;
          resolve(batch);
        },
      }),
    } as unknown as FileSystemDirectoryEntry;
  };

  test("collects nested files with root-relative paths", async () => {
    const a = new File(["a"], "a.txt");
    const b = new File(["b"], "b.sol");
    const root = dirEntry("/pkg", [
      fileEntry("/pkg/a.txt", a),
      dirEntry("/pkg/src", [fileEntry("/pkg/src/b.sol", b)]),
    ]);

    const out: { file: File; path: string }[] = [];
    await flattenEntry(root, out);
    expect(out).toEqual([
      { file: a, path: "pkg/a.txt" },
      { file: b, path: "pkg/src/b.sol" },
    ]);
  });

  test("a lone file entry keeps its name as the path", async () => {
    const f = new File(["x"], "x.txt");
    const out: { file: File; path: string }[] = [];
    await flattenEntry(fileEntry("/x.txt", f), out);
    expect(out).toEqual([{ file: f, path: "x.txt" }]);
  });
});

describe("isFileTooLarge", () => {
  test("boundary at MAX_UPLOAD_BYTES", () => {
    expect(isFileTooLarge({ size: MAX_UPLOAD_BYTES })).toBe(false);
    expect(isFileTooLarge({ size: MAX_UPLOAD_BYTES + 1 })).toBe(true);
    expect(isFileTooLarge({ size: 0 })).toBe(false);
  });
});

// The CIDs `ipfs add` gives these: the upload checks a small file's.
const HELLO = new File(["hello world\n"], "hello.txt", { type: "image/png" });
const HELLO_CID = "QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o";
const EMPTY = new File([], "empty.txt");
const EMPTY_CID = "QmbFMke1KXqnYyBBWxB74N4c5SBnJMVAiMNRcGu6x1AwQH";
const FOLDER_CID = "QmUNLLsPACCz1vLxQVkXqqLX5R1X345qqfHbsf67hvA3Nn";
const big = { size: MAX_UPLOAD_BYTES + 1, name: "big.bin" } as File;
const one = (file: File): UploadItem => ({ kind: "file", file });

/** An editor that keeps what is inserted, and follows the place to insert
 *  at as Monaco's decorations do. */
function fakeEditor() {
  const inserted: { at: [number, number]; text: string }[] = [];
  const state = { disposed: false, marks: 0, line: 0, column: 0, lost: false };
  const node = document.createElement("div");
  const dispose: (() => void)[] = [];
  const model = {
    isDisposed: () => state.disposed,
    pushStackElement() {},
    deltaDecorations(old: string[], next: any[]) {
      state.marks += next.length - old.length;
      if (next[0]) {
        state.line = next[0].range.startLineNumber;
        state.column = next[0].range.startColumn;
      }
      return next.map(() => "mark");
    },
    getDecorationRange: () =>
      state.lost
        ? null
        : { endLineNumber: state.line, endColumn: state.column },
  };
  const editor = {
    getModel: () => model,
    getContainerDomNode: () => node,
    getPosition: () => ({ lineNumber: 7, column: 2 }),
    onDidDispose: (f: () => void) => dispose.push(f),
    executeEdits: (_: string, edits: any[]) =>
      inserted.push(
        ...edits.map(({ range, text }) => ({
          at: [range.startLineNumber, range.startColumn] as [number, number],
          text,
        })),
      ),
  } as any;
  return { editor, inserted, state, node, dispose: () => dispose[0]?.() };
}

describe("uploading at a place in the script", () => {
  const { fetch } = globalThis;
  const at = { lineNumber: 3, column: 5 };
  const ref = buildFileRef;
  let error: Mock<typeof toast.error>;
  let success: Mock<typeof toast.success>;
  /** CIDs the pin service answers with, in order; null fails. */
  let cids: (string | null)[];
  let onPin: () => void;

  beforeEach(() => {
    error = spyOn(toast, "error").mockReturnValue("t" as never);
    success = spyOn(toast, "success").mockReturnValue("t" as never);
    spyOn(toast, "loading").mockReturnValue("t" as never);
    onPin = () => {};
    globalThis.fetch = (async () => {
      onPin();
      const cid = cids.shift();
      return cid
        ? Response.json({ IpfsHash: cid })
        : new Response("", { status: 500 });
    }) as unknown as typeof globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = fetch;
    error.mockRestore();
    success.mockRestore();
    (toast.loading as Mock<typeof toast.loading>).mockRestore();
  });
  const errors = () => error.mock.calls.map(([message]) => String(message));

  test("inserts a reference to each, where they were dropped", async () => {
    const { editor, inserted, state } = fakeEditor();
    cids = [HELLO_CID, EMPTY_CID, FOLDER_CID];
    // Someone types above while it uploads: the place moves down.
    onPin = () => {
      state.line = 4;
    };
    await uploadAt(
      [
        one(HELLO),
        one(EMPTY),
        {
          kind: "directory",
          name: "docs",
          files: [{ file: HELLO, path: "docs/hello.txt" }],
        },
      ],
      at,
      editor,
    );
    expect(inserted).toEqual([
      {
        at: [4, 5],
        text: [HELLO_CID, EMPTY_CID, FOLDER_CID].map(ref).join(" "),
      },
    ]);
    expect(success.mock.calls[0][0]).toBe("Pinned 3 items to IPFS");
    expect(state.marks).toBe(0);
  });

  test("keeps what was pinned before one failed, and names that one", async () => {
    const { editor, inserted, state } = fakeEditor();
    cids = [HELLO_CID, null, EMPTY_CID];
    await uploadAt([one(HELLO), one(EMPTY), one(EMPTY)], at, editor);
    expect(inserted.map((i) => i.text)).toEqual([ref(HELLO_CID)]);
    expect(errors()).toEqual(['"empty.txt" could not be pinned to IPFS']);
    expect(success).not.toHaveBeenCalled();
    expect(state.marks).toBe(0);
  });

  test("leaves out what is too large or empty, and uploads the rest", async () => {
    const { editor, inserted } = fakeEditor();
    cids = [HELLO_CID];
    await uploadAt(
      [
        one(big),
        {
          kind: "directory",
          name: "heavy",
          files: [
            { file: HELLO, path: "heavy/a" },
            { file: big, path: "heavy/b" },
          ],
        },
        { kind: "directory", name: "bare", files: [] },
        one(HELLO),
      ],
      at,
      editor,
    );
    expect(errors()).toEqual([
      '"big.bin" exceeds the 10 MB upload limit',
      '"heavy" contains a file exceeding the 10 MB upload limit',
      '"bare" is empty',
    ]);
    expect(inserted.map((i) => i.text)).toEqual([ref(HELLO_CID)]);
  });

  test("starts no upload when there is nothing it can take", async () => {
    const { editor, state } = fakeEditor();
    cids = [];
    await uploadAt([], at, editor);
    await uploadAt([one(big)], at, editor);
    expect(toast.loading).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(state.marks).toBe(0);
  });

  test("inserts nothing in a script that is no longer open", async () => {
    for (const [change, said] of [
      ["disposed", "The editor changed before the upload finished"],
      ["lost", "The drop position was lost before the upload finished"],
    ] as const) {
      const { editor, inserted, state } = fakeEditor();
      cids = [HELLO_CID];
      onPin = () => {
        state[change] = true;
      };
      await uploadAt([one(HELLO)], at, editor);
      expect(inserted).toEqual([]);
      expect(errors().at(-1)).toBe(said);
    }
  });

  test("takes pasted images and leaves pasted text to the editor", async () => {
    const { editor, inserted, node, dispose } = fakeEditor();
    interceptImagePaste(editor);
    const paste = (items: object[]) => {
      const event = Object.assign(
        new Event("paste", { cancelable: true, bubbles: true }),
        { clipboardData: { items } },
      );
      node.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const image = { kind: "file", type: "image/png", getAsFile: () => HELLO };
    cids = [HELLO_CID];
    expect(paste([{ kind: "string", type: "text/plain" }])).toBe(false);
    expect(paste([image])).toBe(true);
    for (let i = 0; i < 100 && inserted.length === 0; i++) await Bun.sleep(1);
    expect(inserted).toEqual([{ at: [7, 2], text: ref(HELLO_CID) }]);
    dispose();
    expect(paste([image])).toBe(false);
  });
});

describe("collectDroppedUploads", () => {
  test("tells files from folders, and reads a folder to its end", async () => {
    const file = (path: string) => ({
      isFile: true,
      isDirectory: false,
      fullPath: path,
      file: (done: (f: File) => void) => done(HELLO),
    });
    // A reader gives a folder's entries in batches, the last one empty.
    const batches = [[file("/docs/a")], [file("/docs/b")], []];
    const folder = {
      isFile: false,
      isDirectory: true,
      name: "docs",
      createReader: () => ({
        readEntries: (done: (e: unknown[]) => void) => done(batches.shift()!),
      }),
    };
    const item = (entry: unknown, f: File | null = null, kind = "file") => ({
      kind,
      webkitGetAsEntry: () => entry,
      getAsFile: () => f,
    });
    const dropped = await collectDroppedUploads({
      items: [
        item(file("/hello.txt")),
        item(folder),
        item(null, EMPTY),
        item(null, EMPTY, "string"),
        item(null),
      ],
    } as unknown as DataTransfer);
    expect(dropped).toEqual([
      one(HELLO),
      {
        kind: "directory",
        name: "docs",
        files: [
          { file: HELLO, path: "docs/a" },
          { file: HELLO, path: "docs/b" },
        ],
      },
      one(EMPTY),
    ]);
    expect(await collectDroppedUploads(null)).toEqual([]);
  });
});
