import type { CommandReport, Module } from "@evmcrispr/sdk";
import { ErrorException, fetchJson, requireLive } from "@evmcrispr/sdk";

import { getAddress, stringToHex } from "viem";
import { CORS_PROXY_PREFIX, GIVETH_AUTH_URL } from "../addresses";

const SIWE_STATEMENT = "Login into Giveth services";

/**
 * SIWE-login the connected account against the Giveth auth microservice and
 * return the session JWT, in a task of its own. Callers must run inside an
 * execution context with wallet access.
 */
export async function givethLogin(
  module: Module,
  report: CommandReport,
): Promise<string> {
  const task = report.task("Sign in to Giveth");
  const account = getAddress(await module.getConnectedAccount(true));
  const chainId = await module.getChainId();
  const signal = module.context.signal;

  const nonceRes = await fetchJson(
    `${CORS_PROXY_PREFIX}${GIVETH_AUTH_URL}/nonce`,
    { service: "Giveth's sign-in", signal },
  );
  const nonce = nonceRes?.message;
  if (typeof nonce !== "string" || !/^[a-zA-Z0-9]{8,}$/.test(nonce)) {
    throw new ErrorException("couldn't obtain a Giveth login nonce");
  }

  const inBrowser = typeof window !== "undefined";
  const domain = inBrowser ? window.location.hostname : "evmcrispr.com";
  const uri = inBrowser ? window.location.origin : "https://evmcrispr.com";
  // EIP-4361 plain-text message; the auth service parses it with `siwe`, so
  // the exact line layout matters.
  const message = [
    `${domain} wants you to sign in with your Ethereum account:`,
    account,
    "",
    SIWE_STATEMENT,
    "",
    `URI: ${uri}`,
    "Version: 1",
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date().toISOString()}`,
  ].join("\n");

  const signature = await task.ask("sign in", {
    type: "wallet",
    method: "personal_sign",
    params: [stringToHex(message), account],
  });

  requireLive(module, "Signing in to Giveth");
  const authRes = await fetchJson(
    `${CORS_PROXY_PREFIX}${GIVETH_AUTH_URL}/authentication`,
    {
      service: "Giveth's sign-in",
      json: { signature, message, nonce },
      signal,
    },
  );
  if (typeof authRes?.jwt !== "string" || !/^[\x21-\x7e]+$/.test(authRes.jwt)) {
    throw new ErrorException(
      `Giveth sign-in failed${authRes?.message ? `: ${authRes.message}` : ""}`,
    );
  }
  task.done("Signed in");
  return authRes.jwt;
}
