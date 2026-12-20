import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  type ChatStorage,
  createNexusAuth,
  type NexusAuth,
  NexusBrokerClient,
} from "@evmcrispr/ai";

// "Login with Dappnode Nexus", against stand-ins for its two servers and for
// the login window.

const ORIGIN = "https://terminal.evmcrispr.com";
const config = {
  authEndpoint: "https://auth.example",
  controlPanelURL: "https://panel.example",
  clientId: "client-1",
  promoCode: "PROMO",
};
const SESSION: NexusAuth = {
  access_token: "access-0",
  refresh_token: "refresh-0",
  expires_at: 0,
  key_id: "key-0",
};

const setUrl = (url: string) => (globalThis as any).happyDOM.setURL(url);
const real = { fetch: globalThis.fetch, open: window.open, href: "" };

interface Asked {
  at: string;
  body: string;
  auth: string | null;
}
let asked: Asked[];
/** What each "METHOD url" answers; 200 and `{}` unless it is here. */
let answers: Record<string, () => Response>;
let session: NexusAuth | null;
const storage = {
  getAuth: () => session,
  saveAuth: (auth: NexusAuth) => {
    session = auth;
  },
  clearAuth: () => {
    session = null;
  },
} as ChatStorage;
const auth = () => createNexusAuth({ config, storage });

const TOKEN = "POST https://auth.example/oauth2/token";
const REVOKE = "POST https://auth.example/oauth2/revoke";
const KEYS = "POST https://panel.example/user/apikeys";
const BALANCE = "GET https://panel.example/user/balance";
const tokens =
  (n: number, more = {}) =>
  () =>
    Response.json({ access_token: `access-${n}`, expires_in: 3600, ...more });

beforeEach(() => {
  real.href = window.location.href;
  setUrl(`${ORIGIN}/`);
  asked = [];
  session = null;
  answers = {
    [TOKEN]: tokens(1, { refresh_token: "refresh-1" }),
    [KEYS]: () => Response.json({ id: "key-1", raw_key: "sk-1" }),
  };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const at = `${init.method ?? "GET"} ${url}`;
    asked.push({
      at,
      body: String(init.body ?? ""),
      auth: new Headers(init.headers).get("authorization"),
    });
    return answers[at]?.() ?? Response.json({});
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = real.fetch;
  window.open = real.open;
  setUrl(real.href);
});

/** The login window: `reply` gets the address it was opened at. */
function loginWindow(reply: (url: URL) => void) {
  const popup = {
    closed: false,
    close() {
      popup.closed = true;
    },
  };
  window.open = ((url: URL) => {
    queueMicrotask(() => reply(new URL(url)));
    return popup;
  }) as unknown as typeof window.open;
  return popup;
}
const say = (data: unknown, origin = ORIGIN) =>
  window.dispatchEvent(new MessageEvent("message", { origin, data }));
const callback = (url: URL, more: object) => ({
  type: "nexus-auth-callback",
  state: url.searchParams.get("state"),
  ...more,
});

describe("logging in with Dappnode Nexus", () => {
  test("exchanges the code and gets an API key", async () => {
    let opened!: URL;
    const popup = loginWindow((url) => {
      opened = url;
      say(callback(url, { code: "code-1" }));
    });
    expect(await auth().loginWithNexus()).toBe("sk-1");
    expect(popup.closed).toBe(true);
    expect(session).toMatchObject({
      access_token: "access-1",
      refresh_token: "refresh-1",
      key_id: "key-1",
    });
    expect(session!.expires_at).toBeGreaterThan(Date.now() + 3_500_000);

    const query = opened.searchParams;
    expect(opened.href).toStartWith("https://auth.example/oauth2/authorize?");
    expect(query.get("client_id")).toBe("client-1");
    expect(query.get("redirect_uri")).toBe(`${ORIGIN}/auth/nexus/callback`);
    expect(query.get("code_challenge_method")).toBe("S256");

    // The code is exchanged with the secret whose hash the window was given.
    const exchange = new URLSearchParams(
      asked.find((a) => a.at === TOKEN)!.body,
    );
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("code-1");
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(exchange.get("code_verifier")!),
    );
    expect(query.get("code_challenge")).toBe(
      Buffer.from(hash).toString("base64url"),
    );
    expect(asked.find((a) => a.at === KEYS)?.auth).toBe("Bearer access-1");
    const promo = "POST https://panel.example/user/promo/redeem";
    expect(asked.find((a) => a.at === promo)?.body).toBe('{"code":"PROMO"}');
  });

  test("listens to its own page only, and to this login's answer", async () => {
    loginWindow((url) => {
      say(callback(url, { code: "evil" }), "https://evil.example");
      say({ ...callback(url, { code: "stale" }), state: "another" });
      say({ ...callback(url, { code: "other" }), type: "something" });
      say(callback(url, { code: "code-1" }));
    });
    await auth().loginWithNexus();
    const exchange = asked.find((a) => a.at === TOKEN)!;
    expect(new URLSearchParams(exchange.body).get("code")).toBe("code-1");
  });

  test("says why it failed, and keeps no session", async () => {
    loginWindow((url) =>
      say(
        callback(url, {
          error: "access_denied",
          error_description: "You said no",
        }),
      ),
    );
    await expect(auth().loginWithNexus()).rejects.toThrow("You said no");

    loginWindow((url) => say(callback(url, { code: "code-1" })));
    answers[KEYS] = () => new Response("", { status: 402 });
    await expect(auth().loginWithNexus()).rejects.toThrow(
      "Could not create a Nexus API key (402)",
    );
    answers[TOKEN] = () => Response.json({ error: "bad" }, { status: 400 });
    await expect(auth().loginWithNexus()).rejects.toThrow("bad");
    answers[TOKEN] = () => new Response("<html>", { status: 502 });
    await expect(auth().loginWithNexus()).rejects.toThrow(
      "Token request failed (502)",
    );
    expect(session).toBeNull();

    window.open = () => null;
    await expect(auth().loginWithNexus()).rejects.toThrow("Popup blocked");
  });

  test("ends when the window is closed", async () => {
    const popup = loginWindow(() => popup.close());
    await expect(auth().loginWithNexus()).rejects.toThrow(
      "Login window was closed",
    );
  });

  test("revokes the session it replaces before it asks for another", async () => {
    session = { ...SESSION, expires_at: Date.now() + 3_600_000 };
    loginWindow((url) => say(callback(url, { code: "code-1" })));
    await auth().loginWithNexus();
    const order = asked.map((a) => a.at);
    expect(order.slice(0, 2)).toEqual([
      "DELETE https://panel.example/user/apikeys/key-0",
      REVOKE,
    ]);
    expect(session?.key_id).toBe("key-1");
  });
});

describe("a Nexus session", () => {
  test("uses its token until a minute before it expires, then another", async () => {
    answers[BALANCE] = () => Response.json({ prepaid_credit_cents: 5 });
    session = { ...SESSION, expires_at: Date.now() + 90_000 };
    expect(await auth().fetchNexusBalance()).toBe(5);
    expect(asked.map((a) => [a.at, a.auth])).toEqual([
      [BALANCE, "Bearer access-0"],
    ]);

    asked = [];
    session = { ...SESSION, expires_at: Date.now() + 30_000 };
    answers[TOKEN] = tokens(2);
    expect(await auth().fetchNexusBalance()).toBe(5);
    expect(asked.map((a) => a.at)).toEqual([TOKEN, BALANCE]);
    expect(asked[1].auth).toBe("Bearer access-2");
    // Nothing new to refresh with, so the one it had; and the same key.
    expect(session).toMatchObject({
      access_token: "access-2",
      refresh_token: "refresh-0",
      key_id: "key-0",
    });
  });

  test("has what is left of the month and what was paid for", async () => {
    session = { ...SESSION, expires_at: Date.now() + 3_600_000 };
    const balance = (body: object) => {
      answers[BALANCE] = () => Response.json(body);
      return auth().fetchNexusBalance();
    };
    expect(
      await balance({
        monthly_credit_total_cents: 500,
        monthly_credit_used_cents: 120,
        prepaid_credit_cents: 30,
      }),
    ).toBe(410);
    expect(
      await balance({
        monthly_credit_total_cents: 500,
        monthly_credit_used_cents: 620,
        prepaid_credit_cents: 30,
      }),
    ).toBe(30);
    expect(await balance({})).toBe(0);
  });

  test("has no balance to tell when it is gone or the server is", async () => {
    expect(await auth().fetchNexusBalance()).toBeNull();
    expect(asked).toEqual([]);
    session = { ...SESSION, expires_at: Date.now() + 3_600_000 };
    answers[BALANCE] = () => new Response("", { status: 500 });
    expect(await auth().fetchNexusBalance()).toBeNull();
    answers[BALANCE] = () => {
      throw new Error("offline");
    };
    expect(await auth().fetchNexusBalance()).toBeNull();
  });

  test("is dropped here even when the servers cannot be told", async () => {
    session = { ...SESSION, expires_at: Date.now() + 3_600_000 };
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await auth().logoutNexus();
    expect(session).toBeNull();
  });
});

describe("the page the login window comes back to", () => {
  const opener = Object.getOwnPropertyDescriptor(window, "opener");
  const { close } = window;
  afterEach(() => {
    if (opener) Object.defineProperty(window, "opener", opener);
    else Reflect.deleteProperty(window, "opener");
    window.close = close;
    document.body.textContent = "";
  });

  test("hands the answer to the page that opened it, and closes", () => {
    const told: unknown[][] = [];
    let closed = false;
    Object.defineProperty(window, "opener", {
      configurable: true,
      value: { postMessage: (...args: unknown[]) => told.push(args) },
    });
    window.close = () => {
      closed = true;
    };
    setUrl(`${ORIGIN}/auth/nexus/callback/?code=code-1&state=s`);
    expect(auth().relayNexusCallback()).toBe(true);
    expect(told).toEqual([
      [
        {
          type: "nexus-auth-callback",
          code: "code-1",
          state: "s",
          error: null,
          error_description: null,
        },
        ORIGIN,
      ],
    ]);
    expect(closed).toBe(true);
  });

  test("is no other page", () => {
    expect(auth().relayNexusCallback()).toBe(false);
    setUrl(`${ORIGIN}/auth/nexus/callback`);
    expect(auth().relayNexusCallback()).toBe(true);
    expect(document.body.textContent).toContain("outside the login flow");
  });
});

describe("a site that embeds the login", () => {
  const BROKER = "https://terminal.evmcrispr.com/auth/nexus/broker/";
  const embed = () => {
    const heard: unknown[] = [];
    const sent: [any, string][] = [];
    const client = new NexusBrokerClient({
      brokerUrl: BROKER,
      onKey: (key) => heard.push(["key", key]),
      onError: (message) => heard.push(["error", message]),
      onReady: () => heard.push("ready"),
    });
    const iframe = {
      contentWindow: {
        postMessage: (data: unknown, origin: string) =>
          sent.push([data, origin]),
      },
    } as unknown as HTMLIFrameElement;
    return { client, iframe, heard, sent };
  };

  test("takes a key from the broker and from nobody else", () => {
    setUrl("https://site.example/");
    const { client, iframe, heard } = embed();
    expect(client.iframeSrc).toBe(
      `${BROKER}?parent=${encodeURIComponent("https://site.example")}`,
    );
    client.listen(iframe);
    say({ type: "nexus-broker:key", key: "evil" }, "https://evil.example");
    say({ type: "nexus-broker:ready" });
    say({ type: "nexus-broker:key", key: 7 });
    say({ type: "nexus-broker:key", key: "sk-1" });
    say({ type: "nexus-broker:error" });
    client.dispose();
    say({ type: "nexus-broker:key", key: "late" });
    expect(heard).toEqual([
      "ready",
      ["key", "sk-1"],
      ["error", "Login failed."],
    ]);
  });

  test("asks the broker alone, and matches each answer to its question", async () => {
    const { client, iframe, sent } = embed();
    await expect(client.fetchBalance()).rejects.toThrow("not ready");
    client.listen(iframe);
    const [first, second] = [client.fetchBalance(), client.fetchBalance()];
    const out = client.logout();
    expect(sent.map(([{ type }, origin]) => [type, origin])).toEqual([
      ["nexus-broker:balance", ORIGIN],
      ["nexus-broker:balance", ORIGIN],
      ["nexus-broker:logout", ORIGIN],
    ]);
    const [a, b, c] = sent.map(([{ id }]) => id);
    say({ type: "nexus-broker:balance-result", id: b, cents: 2 });
    say({ type: "nexus-broker:balance-result", id: a, cents: null });
    say({ type: "nexus-broker:logout-done", id: c });
    expect(await Promise.all([first, second])).toEqual([null, 2]);
    await out;
    client.dispose();
  });
});
