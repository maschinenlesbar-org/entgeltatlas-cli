// `obtain-key`: the command that fetches the public X-API-Key at run time.
// No key is bundled, so this path must never invent one — every failure mode
// below asserts that it fails loudly instead.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialStore } from "../src/cli/credentials.js";
import { run } from "../src/cli/run.js";
import { EntgeltatlasClient } from "@maschinenlesbar.org/entgeltatlas-client/internal/client";
import type { CliDeps } from "../src/cli/io.js";
import type { HttpRequest, HttpResponse } from "@maschinenlesbar.org/entgeltatlas-client/internal/http";
import {
  API_KEY_ENV_VAR,
  KEY_SOURCE_URL,
  MAX_KEY_SOURCE_REDIRECTS,
  obtainKey,
} from "@maschinenlesbar.org/entgeltatlas-client/internal/obtain-key";
import {
  EntgeltatlasApiError,
  EntgeltatlasError,
  EntgeltatlasKeySourceError,
  EntgeltatlasNetworkError,
  EntgeltatlasValidationError,
} from "@maschinenlesbar.org/entgeltatlas-client/internal/errors";
import { makeMockTransport, rawResponse, untimed } from "./helpers.js";

/** The web app's page, in the shape it states the key (a dummy value, not the real key). */
const page = (clientId: string): string =>
  [
    "<!doctype html><html><head>",
    '<script type="text/javascript">',
    "  globalThis.egaConfig = { backendHost: 'https://rest.arbeitsagentur.de/infosysbub/entgeltatlas' };",
    "  globalThis.infosysbubLibConfig = {",
    `    clientId: '${clientId}',`,
    "    redirecturi: 'https://web.arbeitsagentur.de/entgeltatlas/',",
    "  };",
    "</script></head><body></body></html>",
  ].join("\n");
const EXPECTED_KEY = "dummy-test-key";
const SOURCE_DOC = page(EXPECTED_KEY);

function makeCli(responder: (req: HttpRequest) => HttpResponse) {
  const out: string[] = [];
  const err: string[] = [];
  const mt = makeMockTransport(responder);
  const deps: CliDeps = {
    io: { out: (s) => out.push(s), err: (s) => err.push(s) },
    createClient: (opts) => new EntgeltatlasClient({ ...opts, transport: mt.transport }),
    env: {},
    transport: mt.transport,
  };
  return { deps, out, err, mt };
}

test("obtainKey reads the key from the published source", async () => {
  const mt = makeMockTransport(() => rawResponse(SOURCE_DOC, "text/html"));
  const result = await obtainKey({ transport: mt.transport });
  assert.equal(result.key, EXPECTED_KEY);
  assert.equal(result.sourceUrl, KEY_SOURCE_URL);
  assert.equal(mt.last().url, KEY_SOURCE_URL);
  assert.equal(mt.last().method, "GET");
});

test("obtainKey throws when the source is unreachable, after the client's retries", async () => {
  const mt = makeMockTransport(() => rawResponse("nope", "text/plain", 503));
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  await assert.rejects(() => obtainKey({ transport: mt.transport, sleep }), EntgeltatlasError);
  // Without a Retry-After the backoff is retryDelayMs (200) × attempt, as in the engine.
  assert.equal(mt.calls.length, 3);
  assert.deepEqual(waits, [200, 400]);
});

test("obtainKey throws when the source no longer states a key", async () => {
  const mt = makeMockTransport(() => rawResponse("<html>no key here</html>", "text/html"));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), EntgeltatlasError);
});

test("obtainKey rejects a non-http(s) source URL before any request", async () => {
  for (const sourceUrl of ["file:///etc/passwd", "ftp://example.org"]) {
    const mt = makeMockTransport(() => rawResponse(SOURCE_DOC, "text/html"));
    await assert.rejects(
      () => obtainKey({ transport: mt.transport, sourceUrl }),
      EntgeltatlasValidationError,
      sourceUrl,
    );
    assert.equal(mt.calls.length, 0);
  }
});

test("obtain-key prints only the key on stdout, provenance on stderr", async () => {
  const cli = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
  const code = await run(["obtain-key"], cli.deps);
  assert.equal(code, 0);
  assert.deepEqual(cli.out, [EXPECTED_KEY]);
  assert.ok(cli.err.join("\n").includes(KEY_SOURCE_URL));
  assert.match(untimed(cli.err.join("\n")), /^INFO  \[entgeltatlas\.obtain-key\] Obtained the public key from .*not checked against the API/);
});

test("obtain-key --save stores the key, replaces the old one and prints nothing on stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "entgeltatlas-save-"));
  try {
    const store = new CredentialStore(join(dir, "entgeltatlas", "credentials"));
    store.set("api-key", "an-older-key");
    // Nothing obtained, nothing stored.
    const failing = makeCli(() => rawResponse("# no key here", "text/plain"));
    assert.equal(await run(["obtain-key", "--save"], { ...failing.deps, credentials: () => store }), 1);
    assert.equal(store.stored("api-key")?.value, "an-older-key");

    const cli = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
    assert.equal(await run(["obtain-key", "--save"], { ...cli.deps, credentials: () => store }), 0);
    assert.equal(store.stored("api-key")?.value, EXPECTED_KEY);
    assert.deepEqual(cli.out, []);
    assert.match(cli.err.join("\n"), /INFO  \[entgeltatlas\.config\] Stored api-key \(\*\*\*\*\) in .*credentials\.$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("obtain-key --save with --export, or without a credentials file, fails before any request", async () => {
  const both = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
  assert.equal(await run(["obtain-key", "--save", "--export"], both.deps), 2);
  const none = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
  assert.equal(await run(["obtain-key", "--save"], none.deps), 1);
  for (const cli of [both, none]) {
    assert.equal(cli.mt.calls.length, 0);
    assert.deepEqual(cli.out, []);
  }
});

test("obtain-key --export emits a quoted, eval-safe export line", async () => {
  const cli = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
  const code = await run(["obtain-key", "--export"], cli.deps);
  assert.equal(code, 0);
  assert.deepEqual(cli.out, [`export ${API_KEY_ENV_VAR}='${EXPECTED_KEY}'`]);
});

test("obtain-key needs no configured key and sends none", async () => {
  const cli = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
  const code = await run(["obtain-key"], cli.deps);
  assert.equal(code, 0);
  assert.equal(cli.mt.last().headers?.["X-API-Key"], undefined);
});

test("a failing obtain-key exits non-zero rather than printing a guess", async () => {
  const cli = makeCli(() => rawResponse("", "text/plain", 404));
  const code = await run(["obtain-key"], cli.deps);
  assert.notEqual(code, 0);
  assert.deepEqual(cli.out, []);
});

test("obtainKey applies the client's default timeout and size cap", async () => {
  const mt = makeMockTransport(() => rawResponse(SOURCE_DOC, "text/html"));
  await obtainKey({ transport: mt.transport });
  assert.equal(mt.last().timeoutMs, 30_000);
  assert.equal(mt.last().maxResponseBytes, 100 * 1024 * 1024);
});

test("obtainKey passes explicit limits, and 0 turns a limit off", async () => {
  const mt = makeMockTransport(() => rawResponse(SOURCE_DOC, "text/html"));
  await obtainKey({ transport: mt.transport, timeoutMs: 1234, maxResponseBytes: 5678 });
  assert.equal(mt.last().timeoutMs, 1234);
  assert.equal(mt.last().maxResponseBytes, 5678);
  await obtainKey({ transport: mt.transport, timeoutMs: 0, maxResponseBytes: 0 });
  assert.equal("timeoutMs" in mt.last(), false);
  assert.equal("maxResponseBytes" in mt.last(), false);
});

test("obtainKey sends the default User-Agent, and rejects a blank one like the API client", async () => {
  const mt = makeMockTransport(() => rawResponse(SOURCE_DOC, "text/html"));
  await obtainKey({ transport: mt.transport });
  assert.equal(mt.last().headers?.["User-Agent"], "entgeltatlas-cli");
  await assert.rejects(
    () => obtainKey({ transport: mt.transport, userAgent: "  " }),
    (err) => err instanceof EntgeltatlasValidationError && err.message === "Invalid userAgent: Expected a non-empty value.",
  );
  assert.equal(mt.calls.length, 1);
});

test("obtain-key forwards --timeout and --max-response-bytes", async () => {
  const cli = makeCli(() => rawResponse(SOURCE_DOC, "text/html"));
  const code = await run(["--timeout", "500", "--max-response-bytes", "10000", "obtain-key"], cli.deps);
  assert.equal(code, 0);
  assert.equal(cli.mt.last().timeoutMs, 500);
  assert.equal(cli.mt.last().maxResponseBytes, 10000);
});

test("obtain-key fails on a source larger than --max-response-bytes", async () => {
  const cli = makeCli((req) => {
    if (req.maxResponseBytes !== undefined && SOURCE_DOC.length > req.maxResponseBytes) {
      throw new EntgeltatlasNetworkError(`Response exceeded maxResponseBytes (${req.maxResponseBytes})`);
    }
    return rawResponse(SOURCE_DOC, "text/html");
  });
  const code = await run(["--max-response-bytes", "10", "obtain-key"], cli.deps);
  assert.equal(code, 6);
  assert.deepEqual(cli.out, []);
});

test("obtainKey follows same-origin redirects and cites the final URL", async () => {
  const moved = "https://web.arbeitsagentur.de/entgeltatlas/start";
  const mt = makeMockTransport((req) =>
    req.url === KEY_SOURCE_URL
      ? { status: 301, headers: { location: "/entgeltatlas/start" }, body: Buffer.alloc(0) }
      : rawResponse(SOURCE_DOC, "text/html"),
  );
  const result = await obtainKey({ transport: mt.transport });
  assert.equal(result.key, EXPECTED_KEY);
  assert.equal(result.sourceUrl, moved);
  assert.equal(mt.calls.length, 2);
});

test("obtainKey does not follow a redirect to another host, nor a loop past the limit", async () => {
  const cross = makeMockTransport(() => ({
    status: 302,
    headers: { location: "https://evil.example/entgeltatlas/" },
    body: Buffer.alloc(0),
  }));
  await assert.rejects(() => obtainKey({ transport: cross.transport }), /HTTP 302/);
  assert.equal(cross.calls.length, 1);

  const loop = makeMockTransport((req) => ({
    status: 302,
    headers: { location: req.url },
    body: Buffer.alloc(0),
  }));
  await assert.rejects(() => obtainKey({ transport: loop.transport }), /HTTP 302/);
  assert.equal(loop.calls.length, MAX_KEY_SOURCE_REDIRECTS + 1);
});

async function keyFrom(doc: string): Promise<string> {
  const mt = makeMockTransport(() => rawResponse(doc, "text/html"));
  return (await obtainKey({ transport: mt.transport })).key;
}

test("obtainKey reads the web app's clientId, in single or double quotes", async () => {
  assert.equal(await keyFrom(page("infosysbub-test")), "infosysbub-test");
  assert.equal(await keyFrom(`<script>cfg = { "clientId": "abc-def-1" }</script>`), "abc-def-1");
  assert.equal(await keyFrom(`clientId:'x9z'`), "x9z");
  // A UUID fits the format too (the old key shape).
  const uuid = "11111111-2222-3333-4444-555555555555";
  assert.equal(await keyFrom(page(uuid)), uuid);
  // The same value twice is one key.
  assert.equal(await keyFrom(page("abc-def") + page("abc-def")), "abc-def");
});

test("obtainKey ignores a label that only ends in clientId, and an all-zero placeholder UUID", async () => {
  await assert.rejects(() => keyFrom(`my_clientId: 'not-this-one'`), /No X-API-Key found/);
  await assert.rejects(() => keyFrom(page("00000000-0000-0000-0000-000000000000")), /No X-API-Key found/);
});

test("obtainKey refuses a clientId that is not shaped like a key", async () => {
  for (const value of ["YOUR-API-KEY", "--help", "a b", "x", "key;rm -rf", "\u001b[2Jkey", "${clientId}", "-leading"]) {
    await assert.rejects(
      () => keyFrom(page(value)),
      (err) => err instanceof EntgeltatlasError && /not shaped like a key/.test(err.message) && !err.message.includes(value),
      value,
    );
  }
});

test("obtainKey fails on a source that states conflicting keys", async () => {
  await assert.rejects(
    () => keyFrom(page("first-key") + page("second-key")),
    (err) => err instanceof EntgeltatlasError && /states conflicting keys/.test(err.message),
  );
});

test("a key-source HTTP failure is a typed EntgeltatlasApiError with status and url", async () => {
  const mt = makeMockTransport(() => rawResponse("", "text/plain", 404));
  await assert.rejects(
    () => obtainKey({ transport: mt.transport }),
    (err) =>
      err instanceof EntgeltatlasKeySourceError &&
      err instanceof EntgeltatlasApiError &&
      err.status === 404 &&
      err.url === KEY_SOURCE_URL &&
      err.message ===
        `HTTP 404 for GET ${KEY_SOURCE_URL}: could not read the key source. ` +
          "Retry, or copy the clientId from the page source of https://web.arbeitsagentur.de/entgeltatlas/ by hand",
  );
});

test("obtain-key exits 4 for a vanished key source and 1 (no API-key hint) for a 403 from it", async () => {
  const gone = makeCli(() => rawResponse("", "text/plain", 404));
  assert.equal(await run(["obtain-key"], gone.deps), 4);
  const refused = makeCli(() => rawResponse("", "text/plain", 403));
  assert.equal(await run(["obtain-key"], refused.deps), 1);
  assert.deepEqual(untimed(refused.err.join("\n")).split("\n").map((line) => line.slice(0, line.indexOf("]") + 1)), ["ERROR [entgeltatlas.obtain-key]"]);
  assert.doesNotMatch(refused.err.join("\n"), /the API rejected the request/);
  assert.deepEqual(refused.out, []);
});

test("P5: obtainKey holds its limits and reads headers for any transport", async () => {
  // A transport that never answers is cut off at timeoutMs.
  await assert.rejects(
    () => obtainKey({ transport: () => new Promise<HttpResponse>(() => {}), timeoutMs: 100, maxRetries: 0 }),
    EntgeltatlasNetworkError,
  );
  // A transport that read a body over the cap is refused, naming the flag.
  await assert.rejects(
    () => obtainKey({ transport: async () => rawResponse(SOURCE_DOC, "text/html"), maxResponseBytes: 10 }),
    (err) => err instanceof EntgeltatlasNetworkError && /--max-response-bytes/.test(err.message),
  );
  // A capitalised Location (or a Headers object) is followed like a lower-case one.
  for (const headers of [{ Location: "/entgeltatlas/start" }, new Headers({ Location: "/entgeltatlas/start" })]) {
    const mt = makeMockTransport((req) =>
      req.url === KEY_SOURCE_URL
        ? ({ status: 301, headers, body: Buffer.alloc(0) } as unknown as HttpResponse)
        : rawResponse(SOURCE_DOC, "text/html"),
    );
    assert.equal((await obtainKey({ transport: mt.transport })).key, EXPECTED_KEY);
  }
  // Whatever a transport throws or returns is a typed error.
  for (const transport of [async () => { throw "nope"; }, async () => ({ status: Number.NaN, headers: {}, body: Buffer.alloc(0) })]) {
    await assert.rejects(() => obtainKey({ transport: transport as never, maxRetries: 0 }), EntgeltatlasNetworkError);
  }
});

test("P2: obtainKey names a source URL without its userinfo, in errors and in the result", async () => {
  const sourceUrl = "http://alice:s3cret@mirror.example/entgeltatlas/";
  const ok = makeMockTransport(() => rawResponse(SOURCE_DOC, "text/html"));
  assert.ok(!(await obtainKey({ transport: ok.transport, sourceUrl })).sourceUrl.includes("s3cret"));
  // The userinfo is sent as Basic auth, never in the URL the transport sees.
  assert.equal(ok.last().url, "http://mirror.example/entgeltatlas/");
  assert.equal(ok.last().headers?.["Authorization"], `Basic ${Buffer.from("alice:s3cret").toString("base64")}`);
  for (const doc of ["<html>no key</html>", page("first-key") + page("second-key"), page("YOUR-API-KEY")]) {
    const mt = makeMockTransport(() => rawResponse(doc, "text/html"));
    await assert.rejects(
      () => obtainKey({ transport: mt.transport, sourceUrl }),
      (err) => err instanceof EntgeltatlasError && !err.message.includes("s3cret"),
      doc,
    );
  }
  // A transport that echoes the URL in its error.
  await assert.rejects(
    () => obtainKey({ transport: async (req) => { throw new TypeError(`Failed to fetch ${req.url}`); }, sourceUrl, maxRetries: 0 }),
    (err) => err instanceof EntgeltatlasNetworkError && !err.message.includes("s3cret"),
  );
});

test("P3: obtainKey tells the transport not to follow redirects, and refuses an answer from another origin", async () => {
  const mt = makeMockTransport(() => ({ ...rawResponse(SOURCE_DOC, "text/html"), url: "https://elsewhere.example/page" }));
  await assert.rejects(() => obtainKey({ transport: mt.transport }), EntgeltatlasNetworkError);
  assert.equal(mt.last().redirect, "manual");
  const same = makeMockTransport(() => ({ ...rawResponse(SOURCE_DOC, "text/html"), url: KEY_SOURCE_URL }));
  assert.equal((await obtainKey({ transport: same.transport })).key, EXPECTED_KEY);
});

test("P17: a redirect obtainKey does not follow is named, with its reason; a no-key error names the page read", async () => {
  const cross = makeMockTransport(() => ({ status: 302, headers: { location: "http://localhost:20221/again" }, body: Buffer.alloc(0) }));
  await assert.rejects(
    () => obtainKey({ transport: cross.transport, sourceUrl: "http://127.0.0.1:20220/start" }),
    (err) =>
      err instanceof EntgeltatlasKeySourceError &&
      err.location === "http://localhost:20221/again" &&
      /another origin/.test(err.message) &&
      /redirect to http:\/\/localhost:20221\/again not followed/.test(err.message) &&
      !/no Location header/.test(err.message),
  );
  const loop = makeMockTransport((req) => ({ status: 302, headers: { location: req.url }, body: Buffer.alloc(0) }));
  await assert.rejects(
    () => obtainKey({ transport: loop.transport }),
    (err) => err instanceof EntgeltatlasKeySourceError && /stopped after 5 redirects/.test(err.message) && err.location !== undefined,
  );
  const moved = makeMockTransport((req) =>
    req.url === KEY_SOURCE_URL
      ? { status: 301, headers: { location: "/entgeltatlas/start" }, body: Buffer.alloc(0) }
      : rawResponse("<html>no key</html>", "text/html"),
  );
  await assert.rejects(
    () => obtainKey({ transport: moved.transport }),
    (err) => err instanceof EntgeltatlasError && err.message.startsWith("No X-API-Key found at https://web.arbeitsagentur.de/entgeltatlas/start:"),
  );
});

test("04 Bug 7: obtainKey retries a reset connection like the client, and names the retries", async () => {
  const reset = (): never => {
    throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  };
  // Two resets, then the page: the key is read on the third request.
  let calls = 0;
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  const flaky = async (): Promise<HttpResponse> => (++calls <= 2 ? reset() : rawResponse(SOURCE_DOC, "text/html"));
  const result = await obtainKey({ transport: flaky, maxRetries: 2, retryDelayMs: 10, sleep });
  assert.equal(result.key, EXPECTED_KEY);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);
  // Always reset: maxRetries + 1 requests, then an error naming the request and the retries.
  let tries = 0;
  await assert.rejects(
    obtainKey({ transport: async () => { tries++; return reset(); }, maxRetries: 2, retryDelayMs: 10, sleep }),
    (err: unknown) =>
      err instanceof EntgeltatlasNetworkError &&
      err.message === `GET ${KEY_SOURCE_URL} failed: socket hang up (after 2 retries)`,
  );
  assert.equal(tries, 3);
  // maxRetries 0: one request, no retry note; a refused connection is not retried.
  let once = 0;
  await assert.rejects(obtainKey({ transport: async () => { once++; return reset(); }, maxRetries: 0, sleep }), (err: Error) => err.message === `GET ${KEY_SOURCE_URL} failed: socket hang up`);
  assert.equal(once, 1);
  let refused = 0;
  const refuse = async (): Promise<HttpResponse> => {
    refused++;
    throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" });
  };
  await assert.rejects(obtainKey({ transport: refuse, maxRetries: 2, sleep }), EntgeltatlasNetworkError);
  assert.equal(refused, 1);
});

test("a key source behind Basic auth: an error body echoing its credentials keeps none of their forms (security audit class D)", async () => {
  // Only `user:password@` was cut from the body; the Basic value, the decoded pair and the
  // password alone, as a server echoes them, stayed in `.body`.
  const pw = "s3cret-Pw";
  const basic = Buffer.from(`alice:${pw}`, "latin1").toString("base64");
  const transport = async (): Promise<HttpResponse> =>
    rawResponse(`denied: Basic ${basic} (alice:${pw}) ${pw}`, "text/plain", 401);
  const err = await obtainKey({ sourceUrl: `https://alice:${pw}@mirror.example/key`, transport, maxRetries: 0 }).catch((caught: unknown) => caught);
  assert.ok(err instanceof EntgeltatlasKeySourceError, String(err));
  for (const secret of [basic, `alice:${pw}`, pw]) assert.ok(!err.body.includes(secret) && !err.message.includes(secret), err.body);
});

test("a key source behind Basic auth: a credential echoed in a redirect's Location never names the request (security audit class D2)", async () => {
  // A password a query spells anew once resolved (`'` as %27): scrubbed as sent, then resolved.
  const pw = "pä\"s's-W0rd";
  const base = `https://alice:${encodeURIComponent(pw)}@mirror.example/key`;
  const percentDecoded = (text: string): string =>
    text.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  for (const location of [`/login?pw=${pw}`, `/login?pw=${encodeURIComponent(pw)}`, `https://elsewhere.example/login?pw=${pw}`]) {
    // Followed (same origin) and then a 500, or refused (another origin), or a loop.
    for (const then of [500, 302]) {
      let calls = 0;
      const transport = async (): Promise<HttpResponse> => {
        calls += 1;
        return calls === 1 || then === 302 ? { status: 302, headers: { location }, body: Buffer.alloc(0) } : rawResponse("", "text/plain", 500);
      };
      const err = await obtainKey({ sourceUrl: base, transport, maxRetries: 0 }).catch((caught: unknown) => caught);
      assert.ok(err instanceof EntgeltatlasKeySourceError, String(err));
      const seen = percentDecoded([err.message, err.url, err.location ?? ""].join("\n"));
      assert.ok(!seen.includes(pw), `${location} ${then}: ${seen}`);
    }
  }
});
