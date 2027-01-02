import { HelperFunctionError } from "@evmcrispr/sdk";
import { singleBlockCid } from "@evmcrispr/sdk/host";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import { helpers } from "../../../src/_generated";
import { server } from "../../setup";

const preamble = 'set $std:ipfsJwt "fixture-jwt"';
server.use(
  http.post(
    "https://api.pinata.cloud/pinning/pinFileToIPFS",
    async ({ request }) => {
      if (request.headers.get("authorization") !== "Bearer fixture-jwt")
        return HttpResponse.json({ error: "Invalid JWT" }, { status: 401 });
      const form = await request.formData();
      const file = form.get("file");
      if (
        !file ||
        typeof file === "string" ||
        form.get("pinataOptions") !== '{"cidVersion":0}'
      )
        return HttpResponse.json({ error: "Invalid form" }, { status: 400 });
      return HttpResponse.json({
        IpfsHash: await singleBlockCid(
          new Uint8Array(await file.arrayBuffer()),
        ),
      });
    },
  ),
);

describeHelper(
  "@ipfs",
  {
    describeName: "Std > helpers > @ipfs(text)",
    onAction: async () => undefined,
    preamble,
    cases: [
      {
        name: "should upload text to IPFS and return hash",
        input: "@ipfs('This should be pinned in IPFS')",
        expected: "QmaZBp193dECwXkSZ9ZSf97ZrqfC2LqRXDGkN2YhEKxNgd",
      },
    ],
    docCases: [
      {
        description: "Upload text to IPFS",
        code: `set $cid @ipfs("hello world")`,
        preamble,
      },
    ],
    sampleArgs: ["'This should be pinned in IPFS'"],
  },
  helpers.ipfs.argDefs,
);

describeHelper("@ipfs", {
  describeName: "Std > helpers > @ipfs(text) > error: missing JWT",
  onAction: async () => undefined,
  skipArgLengthCheck: true,
  errorCases: [
    {
      name: "should fail when not setting pinata JWT variable",
      input: "@ipfs('some text')",
      error: (helperNode) =>
        new HelperFunctionError(
          helperNode,
          "$std:ipfsJwt is not defined. Go to pinata.cloud and obtain your API key, please",
        ),
    },
  ],
});

describeHelper("@ipfs", {
  describeName: "Std > helpers > @ipfs(text) > error: invalid JWT",
  onAction: async () => undefined,
  preamble: 'set $std:ipfsJwt "an invalid JWT"',
  skipArgLengthCheck: true,
  errorCases: [
    {
      name: "should fail when setting an invalid pinata JWT",
      input: '@ipfs("someText")',
      error: "Invalid JWT",
    },
  ],
});
