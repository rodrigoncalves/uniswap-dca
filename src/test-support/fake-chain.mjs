// Test-only preload (loaded with `node --import`). Replaces globalThis.fetch so
// the CLI talks to an in-process fake: a Polygon JSON-RPC node and the Uniswap
// Trading API. Any other host throws, so a test can never reach the network.
// Every RPC method the CLI calls is appended to FAKE_CALL_LOG, which lets a test
// prove that nothing was signed or sent.
//
// FAKE_MODE selects how the swap simulation answers:
//   "bad-log"   succeeds, with one Transfer log whose token address is malformed
//   "rpc-error" fails the call, echoing the RPC URL and a long message, as a node would
import { appendFileSync } from "node:fs";
import { encodeAbiParameters, encodeFunctionData, parseAbi, numberToHex, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const API_HOST = "https://trade-api.gateway.uniswap.org/v1/";
const MODE = process.env.FAKE_MODE ?? "bad-log";
const CALL_LOG = process.env.FAKE_CALL_LOG;
const ROUTE = process.env.FAKE_ROUTE ?? "USDT0 -- V3 -- WBTC";
const WALLET = privateKeyToAccount(process.env.PRIVATE_KEY).address;
const TOKEN_IN = process.env.TOKEN_IN.toLowerCase();
const TOKEN_OUT = process.env.TOKEN_OUT.toLowerCase();
const UNIVERSAL_ROUTER = "0xDc264714F68d84CF29BC605589405E78bDBE7C9f";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

// Chainlink answers, 8 decimals: BTC and WBTC 100000 USD, USDT 1 USD, POL 0.5 USD.
const FEEDS = {
  "0xc907e116054ad103354f2d350fd2514433d57f6f": 100000n * 10n ** 8n,
  "0xde31f8bfbd8c84b5360cfacca3539b938dd78ae6": 100000n * 10n ** 8n,
  "0x0a6513e40db6eb1b165753ad52e80663aea50545": 10n ** 8n,
  "0xab594600376ec9fd91f8e885dadf0ce036862de0": 5n * 10n ** 7n,
};

const SELECTORS = {
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  balanceOf: "0x70a08231",
  allowance: "0xdd62ed3e",
  description: "0x7284e416",
  latestRoundData: "0xfeaf968c",
};

const erc20Symbols = { [TOKEN_IN]: "USDT0", [TOKEN_OUT]: "WBTC" };
const erc20Decimals = { [TOKEN_IN]: 6, [TOKEN_OUT]: 8 };

function now() {
  return Math.floor(Date.now() / 1000);
}

function logCall(method) {
  if (CALL_LOG) appendFileSync(CALL_LOG, `${method}\n`);
}

function block() {
  return {
    number: numberToHex(4096n),
    hash: `0x${"11".repeat(32)}`,
    parentHash: `0x${"22".repeat(32)}`,
    timestamp: numberToHex(BigInt(now())),
    gasLimit: numberToHex(30000000n),
    gasUsed: "0x0",
    baseFeePerGas: "0x1",
    miner: `0x${"00".repeat(20)}`,
    difficulty: "0x0",
    extraData: "0x",
    size: "0x0",
    transactions: [],
    uncles: [],
  };
}

function ethCall(to, data) {
  const selector = data.slice(0, 10);
  const address = to.toLowerCase();
  if (FEEDS[address] !== undefined) {
    if (selector === SELECTORS.description) return encodeAbiParameters([{ type: "string" }], ["feed"]);
    if (selector === SELECTORS.decimals) return encodeAbiParameters([{ type: "uint8" }], [8]);
    if (selector === SELECTORS.latestRoundData) {
      return encodeAbiParameters(
        [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }],
        [1n, FEEDS[address], BigInt(now()), BigInt(now()), 1n]
      );
    }
  }
  if (selector === SELECTORS.symbol) return encodeAbiParameters([{ type: "string" }], [erc20Symbols[address]]);
  if (selector === SELECTORS.decimals) return encodeAbiParameters([{ type: "uint8" }], [erc20Decimals[address]]);
  // The wallet holds plenty; the Permit2 allowance equals the approval cap (no approve needed).
  if (selector === SELECTORS.balanceOf) return encodeAbiParameters([{ type: "uint256" }], [10n ** 12n]);
  if (selector === SELECTORS.allowance) return encodeAbiParameters([{ type: "uint256" }], [6n * 10n ** 9n]);
  throw new Error(`fake eth_call: unhandled selector ${selector} on ${address}`);
}

const transferLog = (address, to, value) => ({
  address,
  topics: [TRANSFER_TOPIC, encodeAbiParameters([{ type: "address" }], [WALLET]), encodeAbiParameters([{ type: "address" }], [to])],
  data: encodeAbiParameters([{ type: "uint256" }], [value]),
  blockNumber: "0x1000",
  blockHash: `0x${"11".repeat(32)}`,
  transactionHash: `0x${"33".repeat(32)}`,
  transactionIndex: "0x0",
  logIndex: "0x0",
  removed: false,
});

function simulateV1(params, url) {
  if (MODE === "rpc-error") {
    // What a node or an HTTP client often echoes: the endpoint (with its key) and a long body.
    throw Object.assign(new Error(`upstream ${url} rejected eth_simulateV1: ${"node detail ".repeat(400)}`), { rpcCode: -32000 });
  }
  const blocks = params[0].blockStateCalls;
  return blocks.map((b) => ({
    ...block(),
    calls: b.calls.map((_, i, all) => ({
      status: "0x1",
      returnData: "0x",
      gasUsed: "0x5208",
      // viem appends a balance probe and drops its result, so the swap is the call before the last.
      logs: i === all.length - 2 ? [transferLog("0x1234", WALLET, 200000n)] : [],
    })),
  }));
}

const QUOTE_WORDS = { amountIn: "200000000", amountOut: "200000", minimumAmount: "199000" };

// The quote's route, shaped as the API's ClassicQuote.route: a V2 pool and a V4
// pool in one hop. FAKE_HOOK sets the V4 pool's hooks; unset, it is hookless (the null address).
const NULL_HOOK = `0x${"00".repeat(20)}`;
const route = () => [
  [
    { type: "v2-pool", address: `0x${"a2".repeat(20)}`, tokenIn: { address: TOKEN_IN, chainId: 137 }, tokenOut: { address: TOKEN_OUT, chainId: 137 } },
    {
      type: "v4-pool",
      address: `0x${"b4".repeat(20)}`,
      tokenIn: { address: TOKEN_IN, chainId: 137 },
      tokenOut: { address: TOKEN_OUT, chainId: 137 },
      sqrtRatioX96: "1",
      liquidity: "1",
      tickCurrent: "0",
      fee: "500",
      tickSpacing: "10",
      hooks: process.env.FAKE_HOOK ?? NULL_HOOK,
    },
  ],
];

function quoteBody(request) {
  return {
    requestId: "fake-quote",
    routing: "CLASSIC",
    permitData: null,
    quote: {
      chainId: 137,
      swapper: request.swapper,
      slippage: 0.5,
      priceImpact: 0.01,
      txFailureReasons: [],
      route: route(),
      routeString: ROUTE,
      quoteId: "fake-quote-id",
      input: { amount: QUOTE_WORDS.amountIn, token: request.tokenIn },
      output: { amount: QUOTE_WORDS.amountOut, minimumAmount: QUOTE_WORDS.minimumAmount, token: request.tokenOut, recipient: request.swapper },
    },
  };
}

function swapBody(request) {
  const data = encodeFunctionData({
    abi: parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline)"]),
    functionName: "execute",
    args: ["0x00", [], BigInt(now() + 600)],
  });
  return {
    requestId: "fake-swap",
    swap: { to: UNIVERSAL_ROUTER, from: WALLET, data, value: "0", chainId: 137, gasLimit: "300000" },
  };
}

function handleRpc(url, body) {
  logCall(body.method);
  const params = body.params ?? [];
  switch (body.method) {
    case "eth_chainId":
      return "0x89";
    case "eth_getBalance":
      return toHex(10n * 10n ** 18n);
    case "eth_blockNumber":
      return numberToHex(4096n);
    case "eth_getBlockByNumber":
      return block();
    case "eth_call":
      return ethCall(params[0].to, params[0].data);
    case "eth_simulateV1":
      return simulateV1(params, url);
    case "eth_getTransactionCount":
      return "0x0";
    case "eth_sendRawTransaction":
      throw new Error("fake: a broadcast must not happen in this test");
    default:
      throw new Error(`fake: unhandled RPC method ${body.method}`);
  }
}

async function handleFetch(input, init) {
  const url = String(input instanceof Request ? input.url : input);
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  const json = (value, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

  if (url.startsWith(API_HOST)) {
    const endpoint = url.slice(API_HOST.length);
    if (endpoint === "quote") return json(quoteBody(body));
    if (endpoint === "swap") return json(swapBody(body));
    return json({ errorCode: "NotFound" }, 404);
  }

  if (body && body.jsonrpc === "2.0") {
    const reply = (req) => {
      try {
        return { jsonrpc: "2.0", id: req.id, result: handleRpc(url, req) };
      } catch (err) {
        return { jsonrpc: "2.0", id: req.id, error: { code: err.rpcCode ?? -32000, message: err.message } };
      }
    };
    return json(Array.isArray(body) ? body.map(reply) : reply(body));
  }

  throw new TypeError(`fake fetch: refusing to reach ${url}`);
}

globalThis.fetch = handleFetch;
