// Integration: a scheduled buy that the pre-broadcast simulation refuses. The CLI
// runs for real up to the simulation, against the in-process fake chain and
// Uniswap API (test-support/fake-chain.mjs). Asserts what the run stores, and
// that nothing was signed, nonce-checked or broadcast.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createStrategy, openDb, saveSettings } from "./db.js";
import { privateKeyToAccount } from "viem/accounts";
import { STORED_ERROR_MAX_LENGTH } from "./logger.js";

const script = fileURLToPath(new URL("./dca.ts", import.meta.url));
const preload = pathToFileURL(fileURLToPath(new URL("./test-support/fake-chain.mjs", import.meta.url))).href;

// Public throwaway values, as in dca.test.ts. The RPC URL and API key are marked
// so a test can prove they never reach the database.
const PRIVATE_KEY = `0x${"1".repeat(64)}`;
const RPC_URL = "https://rpc.example.test/v2/rpc-path-secret-7731";
const API_KEY = "uniswap-key-5582-test";

interface Setup {
  dir: string;
  dbFile: string;
  callLog: string;
}

function setup(): Setup {
  const dir = mkdtempSync(join(tmpdir(), "dca-failure-"));
  const dbFile = join(dir, "dca.db");
  const now = new Date().toISOString();
  const db = openDb(dbFile);
  saveSettings(db, { runTime: "00:00", maxSlippagePct: 0.5, maxPriceImpactPct: 1, maxOracleDeviationPct: 2, approvalDays: 30, minPolBalance: 0.5 }, now);
  createStrategy(db, { label: "one", amount: "200", endDate: null, createdAt: now });
  db.close();
  const callLog = join(dir, "rpc-calls.log");
  writeFileSync(callLog, "");
  return { dir, dbFile, callLog };
}

function runScheduledBuy(s: Setup, mode: "bad-log" | "rpc-error", route: string, args: string[] = [], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, ["--import", "tsx", "--import", preload, script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PRIVATE_KEY,
      MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
      UNISWAP_API_KEY: API_KEY,
      RPC_URL,
      RPC_URL_FALLBACK: "",
      APP_PASSWORD: "test-only-password",
      TOKEN_IN: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
      TOKEN_IN_SYMBOL: "USDT0",
      TOKEN_OUT: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6",
      TOKEN_OUT_SYMBOL: "WBTC",
      DB_FILE: s.dbFile,
      APP_PORT: "8787",
      FAKE_MODE: mode,
      FAKE_ROUTE: route,
      FAKE_CALL_LOG: s.callLog,
      ...extraEnv,
    },
  });
}

/** The run rows the process stored (one scheduled day). */
function storedRuns(dbFile: string): { status: string; error: string | null; nonce: number | null; tx_hash: string | null }[] {
  const db = openDb(dbFile);
  try {
    return db.prepare("SELECT status, error, nonce, tx_hash FROM runs").all() as { status: string; error: string | null; nonce: number | null; tx_hash: string | null }[];
  } finally {
    db.close();
  }
}

function rpcCalls(s: Setup): string[] {
  return readFileSync(s.callLog, "utf8").split("\n").filter(Boolean);
}

/** Nothing signed (no nonce read, no send): the refusal came before any signature. */
function assertNothingSignedOrSent(s: Setup): void {
  const calls = rpcCalls(s);
  assert.ok(calls.includes("eth_simulateV1"), `the simulation must have run: ${calls.join(",")}`);
  assert.ok(!calls.includes("eth_sendRawTransaction"), "a transaction was broadcast");
  assert.ok(!calls.includes("eth_getTransactionCount"), "a nonce was read: the swap was signed");
}

test("a refused simulation stores its refusal, the route and the Transfers, and signs nothing", () => {
  const s = setup();
  try {
    const result = runScheduledBuy(s, "bad-log", "USDT0 -- V4 -- WBTC");
    assert.equal(result.status, 1, result.stderr);
    const runs = storedRuns(s.dbFile);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.status, "FAILED");
    const error = runs[0]!.error!;
    assert.match(error, /^pre-broadcast simulation failed: [\s\S]*no Transfer of 0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6/);
    assert.ok(error.length <= STORED_ERROR_MAX_LENGTH, `runs.error is ${error.length} characters`);
    // The quote's only V4 pool is hookless: the null address is listed, and the route comes before the Transfers.
    assert.match(error, /; hooks: 0x0{40}; route: USDT0 -- V4 -- WBTC; transfers: 0x1234 0x[0-9a-fA-F]{40} -> 0x[0-9a-fA-F]{40} 200000$/);
    // Nothing recorded from a signature: BROADCAST (with nonce and hash) is written only after signing.
    assert.equal(runs[0]!.nonce, null);
    assert.equal(runs[0]!.tx_hash, null);
    assertNothingSignedOrSent(s);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a failed node call stores no RPC URL, no key and no unbounded text, and signs nothing", () => {
  const s = setup();
  try {
    const result = runScheduledBuy(s, "rpc-error", `USDT0 -- V3 -- WBTC via ${API_KEY}`);
    assert.equal(result.status, 1, result.stderr);
    const runs = storedRuns(s.dbFile);
    assert.equal(runs[0]!.status, "FAILED");
    const error = runs[0]!.error!;

    assert.ok(error.startsWith("pre-broadcast simulation failed: "), error);
    assert.ok(!error.includes("rpc-path-secret-7731"), "the RPC URL's key reached runs.error");
    assert.ok(!error.includes(API_KEY), "the Uniswap API key reached runs.error");
    assert.ok(!/https?:\/\//.test(error), "a URL reached runs.error");
    assert.match(error, /<redacted>|<url>/);
    assert.ok(error.length <= STORED_ERROR_MAX_LENGTH, `runs.error is ${error.length} characters`);
    assert.match(error, /; hooks: 0x0{40}; route: USDT0 -- V3 -- WBTC via <redacted>; transfers: not simulated$/);

    // The logs are redacted by the same registration; the secret must not show there either.
    assert.ok(!result.stdout.includes("rpc-path-secret-7731") && !result.stderr.includes("rpc-path-secret-7731"));
    assertNothingSignedOrSent(s);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a quote whose V4 pool has hooks is refused before the simulation, names the hook, and signs nothing", () => {
  const s = setup();
  const hook = `0x${"ab".repeat(20)}`;
  try {
    const result = runScheduledBuy(s, "bad-log", "USDT0 -- V4 -- WBTC", [], { FAKE_HOOK: hook });
    assert.equal(result.status, 1, result.stderr);
    const runs = storedRuns(s.dbFile);
    assert.equal(runs[0]!.status, "FAILED");
    const error = runs[0]!.error!;
    assert.match(error, /route: V4 pool with hooks, not allowed/);
    assert.ok(error.includes(hook), error);
    assert.ok(error.length <= STORED_ERROR_MAX_LENGTH, `runs.error is ${error.length} characters`);
    const calls = rpcCalls(s);
    assert.ok(!calls.includes("eth_simulateV1"), "the simulation ran on a quote with a hooked pool");
    assert.ok(!calls.includes("eth_sendRawTransaction"), "a transaction was broadcast");
    assert.ok(!calls.includes("eth_getTransactionCount"), "a nonce was read: the swap was signed");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("a corrupted stored destination cannot store a URL, a secret or unbounded text, and nothing is sent", () => {
  const s = setup();
  const wallet = privateKeyToAccount(PRIVATE_KEY as `0x${string}`).address;
  // A destination corrupted in the database: an endpoint with a key, the registered API key, and 3000 characters.
  const corrupted = `https://rpc.example.test/v2/transfer-key-3319/${API_KEY}${"q".repeat(3000)}`;
  try {
    const db = openDb(s.dbFile);
    db.prepare("INSERT INTO transfers (wallet, date, destination, amount, status, created_at) VALUES (?, ?, ?, ?, 'PENDING', ?)").run(
      wallet,
      new Date().toISOString().slice(0, 10),
      corrupted,
      "1000000",
      new Date().toISOString()
    );
    db.close();

    runScheduledBuy(s, "bad-log", "USDT0 -- V3 -- WBTC", ["--transfers"]);

    const db2 = openDb(s.dbFile);
    const row = db2.prepare("SELECT status, failure, error, nonce, tx_hash FROM transfers").get() as
      | { status: string; failure: string | null; error: string | null; nonce: number | null; tx_hash: string | null }
      | undefined;
    db2.close();
    assert.ok(row, "the transfer row is still there");
    assert.equal(row.status, "FAILED");
    assert.equal(row.failure, "bad_destination");
    const error = row.error!;
    assert.ok(!error.includes("transfer-key-3319"), "a URL key reached transfers.error");
    assert.ok(!error.includes(API_KEY), "the registered API key reached transfers.error");
    assert.ok(!/https?:\/\//.test(error), "a URL reached transfers.error");
    assert.ok(error.length <= STORED_ERROR_MAX_LENGTH, `transfers.error is ${error.length} characters`);
    assert.match(error, /<url>/);
    assert.equal(row.nonce, null);
    assert.equal(row.tx_hash, null);
    const calls = rpcCalls(s);
    assert.ok(!calls.includes("eth_sendRawTransaction"), "a transaction was broadcast");
    assert.ok(!calls.includes("eth_getTransactionCount"), "a nonce was read: a transfer was signed");
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
});
