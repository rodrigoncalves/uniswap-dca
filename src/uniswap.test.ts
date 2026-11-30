import { test } from "node:test";
import assert from "node:assert/strict";
import { getQuote, type QuoteRequest } from "./uniswap.js";

const REQUEST: QuoteRequest = {
  type: "EXACT_INPUT",
  amount: "1000000",
  tokenInChainId: 137,
  tokenOutChainId: 137,
  tokenIn: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
  tokenOut: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6",
  swapper: "0x000000000000000000000000000000000000000A",
  slippageTolerance: 0.5,
  routingPreference: "BEST_PRICE",
  permitAmount: "EXACT",
};

/** Calls getQuote against a fake fetch (no network) and returns the JSON body it sent. */
async function sentQuoteBody(request: QuoteRequest): Promise<Record<string, unknown>> {
  const original = globalThis.fetch;
  let body: Record<string, unknown> | undefined;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ requestId: "test", quote: {}, routing: "CLASSIC", permitData: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await getQuote("test-only", request);
  } finally {
    globalThis.fetch = original;
  }
  return body!;
}

// DECISIONS.md #36: a V4 pool with a hook can supply WBTC from its own balance,
// which the pre-broadcast simulation refuses. The quote must never offer them.
test("getQuote asks only for V2, V3 and V4 pools without hooks", async () => {
  const body = await sentQuoteBody(REQUEST);
  assert.deepEqual(body.protocols, ["V2", "V3", "V4"]);
  assert.equal(body.hooksOptions, "V4_NO_HOOKS");
});

test("getQuote keeps the caller's fields and overrides any caller-supplied hook options", async () => {
  const body = await sentQuoteBody({ ...REQUEST, protocols: ["V4"], hooksOptions: "V4_HOOKS_INCLUSIVE" } as QuoteRequest);
  assert.equal(body.tokenIn, REQUEST.tokenIn);
  assert.equal(body.tokenOut, REQUEST.tokenOut);
  assert.equal(body.amount, REQUEST.amount);
  assert.deepEqual(body.protocols, ["V2", "V3", "V4"]);
  assert.equal(body.hooksOptions, "V4_NO_HOOKS");
});
