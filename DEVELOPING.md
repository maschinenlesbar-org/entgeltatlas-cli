# Developing `entgeltatlas-cli`

This repo follows the shared `*-cli` two-layer blueprint (a typed,
dependency-free client, `packages/client`, + a commander CLI, `apps/cli`, both driven
through injectable seams).
It was scaffolded from `ausbildungssuche-cli`, its closest sibling — both wrap BA
`infosysbub` APIs on the `rest.arbeitsagentur.de` gateway with the same static
`X-API-Key` auth. This document records what is **specific** to the Entgeltatlas
API — read it alongside [GLOSSARY.md](GLOSSARY.md).

## Layout

The repository is an **npm workspace** with two folders: `apps/` holds the programs it
publishes, `packages/` the libraries they are built from.

```
package.json         # private workspace manifest: no version, never packed
apps/cli/            # @maschinenlesbar.org/entgeltatlas-cli — the published package
  package.json       # its version, bin, files (no workspace package in dependencies)
  src/index.ts       # library entry: re-exports @maschinenlesbar.org/entgeltatlas-client
  src/cli/           # the CLI (below)
  test/              # CLI tests and every conformance-*.test.ts
packages/client/     # @maschinenlesbar.org/entgeltatlas-client — private, shipped inside the CLI's tarball
  src/               # the API client (below)
  test/              # tests that only touch the client, + the transport helpers and fixtures (recorded.ts: recorded answers)
apps/mcp/            # @maschinenlesbar.org/entgeltatlas-mcp — the MCP server, released with the CLI
packages/log/        # the log records (text/jsonl), shared by both apps
tools/image/         # the container images of both apps (build, push, smoke, SBOM)
tools/interop/       # the built MCP server against the official MCP client (own lockfile)
tools/pack/          # prepack/postpack: ship the client (dist/node_modules) and commander in the tarball
tools/bump.mjs       # version bump + commit + tag of every published app (npm run bump)
tools/sbom/          # the CycloneDX SBOM tool, own lockfile (release.yml's sbom job only)
tsconfig.docs.json   # TypeDoc only: the package entry, with the client read from its sources
```

- **The client is its own package** so the MCP app shares it with the CLI. It is
  never published on its own: `apps/cli`'s `prepack` copies it into
  `apps/cli/dist/node_modules/`, where the CLI's imports find it, and the tarball ships it
  as plain files — so npm lists only commander (bundled) as a dependency, never the
  private client. `apps/cli/package.json` therefore doesn't name the client; prepack finds
  it through `apps/cli/tsconfig.json`'s project references. The library
  entry re-exports the client's `"."`, so `import { EntgeltatlasClient } from
  "@maschinenlesbar.org/entgeltatlas-cli"` is unchanged.
- **The client's exports:** `"."` is the public library surface (`src/index.ts`);
  `"./internal/*"` maps to any module (`…/entgeltatlas-client/internal/engine`) for what
  the CLI needs beyond that; `"./test/*"` reaches the client's test helpers and fixtures
  from the CLI's tests (not bundled). Only `"."` is part of the library.
- **Dependencies point one way:** the app depends on the client, the client on nothing
  in the workspace. `obtainKey()` (reading the key from the page it is published in), the
  credentials file's store and the lookup of the key are client code, which both apps use; the `obtain-key` and `config`
  commands are the CLI's.
- **The version lives in `apps/cli/package.json`** (and, the same, in `apps/mcp/package.json`).
  The root has none; a plain `npm version` at the root is refused. Release with
  `npm run bump -- <patch|minor|major>`, which bumps every published app together, commits (the
  bare version as the message) and tags `vX.Y.Z`.
- **TypeScript:** `tsconfig.base.json` holds the compiler options; every workspace has a
  `tsconfig.json` (`src/`) and a `tsconfig.test.json` (`test/`), and the root
  `tsconfig.json`/`tsconfig.test.json` reference them, built with `tsc -b`.

The client (`packages/client/src/`) and the CLI (`apps/cli/src/`):

```
packages/client/src/
    types.ts     # EntgeltEntry + dimension/reference interfaces (fully typed)
    query.ts     # dependency-free query-string builder
    validate.ts  # input rules (Problem functions) + assertValid, shared by library and CLI
    codes.ts     # static l/r/g/a/b dimension tables (DIMENSIONS) + dimensionCodeProblem
    http.ts      # Transport interface + default node:http/https transport
    engine.ts    # URL building, retry, redirect (+ credential stripping), JSON decode
    errors.ts    # Entgeltatlas{Error,ApiError,NetworkError,ValidationError,ParseError}
    client.ts    # EntgeltatlasClient — entgelte() + reference lists
    obtain-key.ts # obtainKey(): reads the public key from the page it is published in
    credentials.ts # the credentials file, secret files, helpers, resolveCredentials (internal)
    credentials-spec.ts # this API's credential: name, variable, flag, rule (internal)
    operations.ts # the skills' use cases: lookupPay / comparePay / findCodes
    index.ts     # the client's public surface (the library entry re-exports it)
apps/cli/src/cli/
    io.ts        # injectable I/O + env seam (CliDeps); API_KEY_ENV_VAR; the logger and the clock
    log.ts       # the stderr log: records with ts, level, topic; --log-format text|jsonl
    credentials.ts # reading a secret without argv (prompt, stdin), storing one
    limits.ts    # the container's cgroup limits (memory -> response cap, pids)
    shared.ts    # option parsers (incl. KldB + dimension-code), the dimension flag names, render
    commands/    # entgelte + reference lists + codes, config, obtain-key
    program.ts   # assembles the commander program; seeds --api-key from env
    run.ts       # argv -> exit code (no process.exit; testable)
    index.ts     # #! bin shim
```

Requires Node.js 22.12+ (`engines`); CI type-checks, builds and tests on Node 22/24/26.

Two seams keep everything testable in-process: **`Transport`** (the only HTTP
seam; tests inject a mock) and **`CliDeps`** (client factory + I/O + `env`).
`run.ts` returns an exit code rather than calling `process.exit`.

**The transport contract is enforced by the engine (P5)**, so the documented limits
hold for any transport a library user writes (fetch, a node:http wrapper, a test
double), not only the built-in one. `callWithDeadline` races the transport against
`timeoutMs` and passes an `AbortSignal` (`HttpRequest.signal`, honoured by the built-in
transport) that fires at the deadline, with the timeout error as its reason. The built-in
transport stops with the signal's reason; for a signal some other caller aborted (the MCP
server's tool call: its deadline, a cancellation) it says "Request aborted by its caller before
it finished", never a timeout it didn't have. `checkResponse` requires an integer status
100–599 (a `NaN` status is never read as success), an object of headers (a `Headers`
object, a `Map` or any name case is normalised by `plainHeaders`, so `Retry-After` and
`Location` are always seen) and a byte body (any `ArrayBuffer` view, an `ArrayBuffer`
or a string, from any realm), and applies `maxResponseBytes` to the body it got back
(`sizeLimitMessage` names the option and `--max-response-bytes`). The built-in transport joins
a body's small chunks as they arrive (`COALESCE_CHUNKS`, 1024 of them, or `COALESCE_BYTES`, 64 KiB),
so its memory follows the bytes, not the number of chunks a server sends (a Buffer per one-byte
chunk held about 210 bytes of heap each). Whatever a transport
throws becomes an `EntgeltatlasNetworkError` naming the request, with the original as `cause`
(`transportError`): the built-in transport's own errors and the engine's deadline and size cap
too (`GET <url> failed: Request timed out after 500ms`, `… failed: connect ECONNREFUSED …`,
`… failed: getaddrinfo ENOTFOUND …`, `… failed: Response exceeded maxResponseBytes …`, the
userinfo redacted; `obtainKey()` names its source the same way), and a reset (`ECONNRESET`, `EPIPE`, `ECONNABORTED`, undici's
`UND_ERR_SOCKET`, anywhere in the `cause` chain) of a GET is retried like a 503. A
redirect to a non-http(s) target (`file:`, `data:`, `javascript:`) is never handed to
the transport. `obtainKey()` uses the same helpers.
`apps/cli/test/conformance-p5-transport-contract.test.ts` is the shared check.

```bash
npm install
npm run build       # compiles every workspace (tsc -b) to its dist/
npm run typecheck   # tsc -b over every workspace, as build
npm test            # pretest builds, then `node --test` over each workspace's dist/test
npm run coverage    # the same tests in one run, with a coverage report
npm start -- --help # run the CLI from the build (node apps/cli/dist/src/cli/index.js)
npm run obtain-key  # print the published X-API-Key (network; needs a build)
npm run bump -- <patch|minor|major>  # bump apps/cli, commit, tag vX.Y.Z
node --test apps/cli/dist/test/cli.test.js   # one file, after a build
```

The client's tests are in `packages/client/test/` (`query`, `http`, `engine`, `client`, `types`),
with the transport helpers and the fixtures (`helpers.ts`, `fixtures.ts`); everything that
drives the CLI, the credentials file (`config.test.ts`, temporary directories, never the real
home) and `obtain-key` (`obtain-key.test.ts`, a mock transport) included, is in
`apps/cli/test/`, and `apps/cli/test/helpers.ts` re-exports the client's helpers next to the
CLI's own.

CI (`ci.yml`) type-checks, builds and tests on Node 22/24/26, then packs each published app
(the CLI and the MCP server), checks the pack left nothing behind, installs it globally with the
registry out of reach and runs its bins; its `interop` job runs the MCP server against the
official client. `images.yml` builds, smoke-tests and scans both container images on every push
and weekly (see [Container image](#container-image)). `release.yml` (on a `v*` tag, made by `npm run bump`) has three jobs. **pack**
(read-only): verify the tag against `apps/cli/package.json`, test, `npm pack --workspace
apps/cli`, record the tarball's and the notes' sha256 as job outputs. **sbom** (read-only):
`npm ci --ignore-scripts`, then the CycloneDX tool from the isolated, lockfile-pinned
`tools/sbom/` (`npm ci --ignore-scripts --prefix tools/sbom`, run from its
`node_modules/.bin`, never `npx`), two SBOMs scoped to the `apps/cli` workspace. **release**
(the only job with `contents: write`): download both artifacts, check them against the pack
job's digests, create the GitHub Release with `gh` (tarball, SBOMs, notes). So no third-party
code runs where the tarball is built or where the write token is. Update the tool by changing
its version in `tools/sbom/package.json` and running `npm install --package-lock-only
--ignore-scripts` there; don't chain its install into an npm script.
`apps/cli/test/conformance-p31-release-pipeline.test.ts` (P31) reads the workflow and the
lockfile and checks it.
The release also carries both apps' tarballs, both image archives, their SBOMs, `SHA256SUMS` and
signed provenance (P32 checks the image pipeline). `publish.yml` (manual dispatch from the release
tag) publishes the release's own files, each checked first against the immutable release and the
provenance `release.yml` signed: both tarballs to npm via OIDC Trusted Publishing, and both images
to ghcr.io.

## Entgeltatlas-specific notes

### Auth — a static `X-API-Key`, not "none"

The candidate list marked this API `auth=none`; that is **wrong**. Every call
needs an `X-API-Key` header whose value is the public `clientId` the BA's own
Entgeltatlas web app configures (`infosysbub-ega` on 2026-10-06). The UUID
`client_id` (`c4f0d292-…`) that the bundesAPI README and OpenAPI still publish is
refused with an empty 403 since 2026 (investigated on 2026-10-06, see
`.reviews/2026-10-05-exploratory/entgeltatlas-cli/auth-investigation-2026-10-06.md` in
the workspace). It flows through `EngineOptions.defaultHeaders`
(set in `client.ts` from `apiKey`). Flag, env var and
`apiKey` share one rule: `normalizeApiKey` trims the key (blank = no key), then
`apiKeyProblem` checks the trimmed value: `headerValueProblem` (`Invalid apiKey: Value contains
control characters.`), then whitespace inside (`… The key holds whitespace inside; a key is one
token.`, the rule the credentials file already had); only a blank `--api-key` flag is a CLI-only usage error, because it
would win over the env key. The CLI looks for a key only in a command that builds a client
(`action()` in `shared.ts`; the message names the source), so help, `codes` (which builds no
client) and `obtain-key` work whatever the variable holds (P19).

Finding the key is the apps' job, with one function of the client, `resolveCredentials`
([`credentials.ts`](packages/client/src/credentials.ts), internal, not part of the library's public
surface), so that the CLI and the MCP server agree. Precedence: *command line > environment variable or its `_FILE` > `$CREDENTIALS_DIRECTORY` > credentials file > none*. The later sources are not
even read once one gives a key, and a key that cannot be used is an error naming its source, never a
reason to try the next. What differs per API (the name, the variable, the rule for a value) is
[`credentials-spec.ts`](packages/client/src/credentials-spec.ts); the rest is the workspace's shared
kit, the same file in every CLI that needs a credential.

- **The credentials file** (`entgeltatlas config`): JSON of name → value or `{ "helper": "<command>" }`,
  0600 in a 0700 directory, replaced atomically under a lock. It reaches the CLI through
  `CliDeps.credentials`, which only `defaultDeps` sets, and the server only when it runs from its
  bin: a test never reads a user's file.
- **A `_FILE` or systemd credential** is a regular file of at most 4 KiB, in UTF-8, one trailing line
  break dropped. Its owner and mode are not checked: an orchestrator mounts it as root's, 0444, or
  through a link.
- **A helper** runs through `/bin/sh -c` without stdin, 60 s at most; the first line counts. Only one
  the user stored is ever run; nothing here asks a keychain by itself. Its stderr goes to the terminal in
  the CLI, nowhere in the server, whose stderr is the log.
- **Secrets**: a value is handed to `CliDeps.addSecret` before it is checked, and replaced in every
  record from then on.
- **`config set`** reads through `CliIO.readSecret` (`readSecretFrom` in the CLI's `credentials.ts`:
  raw mode without echo on a terminal, the whole input from a pipe, at most 64 KiB either way), never
  from argv. On a terminal it drops escape sequences (arrow keys, bracketed-paste markers), keeps
  every other character (so a tab is refused, as from a pipe) and refuses a paste with more after its
  first line break. `obtain-key --save` stores through the same function.
- **The 401/403 hint**: `action()` records where the key came from in `CliDeps.keyPlace`, so the hint
  names the source of the key that was sent, or says that none was.

No key is bundled —
`obtain-key` (packages/client/src/obtain-key.ts) reads it from the web app's page
(`KEY_SOURCE_URL`, `https://web.arbeitsagentur.de/entgeltatlas/`) at run time, with the client's limits and retry policy (30 s timeout, 100 MiB cap,
`DEFAULT_MAX_RETRIES` retries of a transient 429/503 via the shared
`transientRetryDelay`, and of a reset connection (`isTransientNetworkError`, waiting
`retryDelayMs × attempt`; the final error says `(after N retries)`, as the client's does), all range-checked like the client's; the CLI passes `--timeout`,
`--max-response-bytes`, `--max-retries` and `--user-agent`) and up to `MAX_KEY_SOURCE_REDIRECTS`
(5) same-origin redirects — a redirect to another host is not followed. It takes the
value of the inline configuration's `clientId: '…'` (also double-quoted or with a
quoted name). The value must match `KEY_FORMAT` (3–64 lower-case letters, digits and
inner hyphens; a UUID fits too); a page stating no `clientId`, two different ones, or
one that isn't shaped like a key is an error, never a guess, and the value is never
printed (a placeholder, `--help`, escape sequences). A redirect it does not follow
(another origin, a non-http(s) target, past the limit) is named in the error with its
reason (`location` set), and a "no key" error names the page actually read after a
same-origin redirect. The skills pass the key on each call but don't repeat it in
their answer (P17). One-digit placeholder UUIDs
(`00000000-…`) are ignored. The engine strips `x-api-key`/`authorization`/`oauthaccesstoken`/`cookie` on any
cross-origin redirect.

> **OAuth (not needed, not implemented).** BA `infosysbub` also supports OAuth2
> client-credentials (POST `client_id`/`client_secret` to `/oauth/gettoken_cc`,
> then send the JWT in a **non-standard `OAuthAccessToken`** header — *not*
> `Authorization: Bearer`). The bundesAPI README presents it as the primary way in,
> with the UUID credentials the gateway now refuses. The `X-API-Key` path works with
> the web app's `clientId`, so OAuth stays unimplemented. The credential-header set
> lists `oauthaccesstoken` anyway, for a library user who sends one.

### Error classes (P13)

Every rejected input is an `EntgeltatlasValidationError`, never a raw `TypeError`: an
options argument that isn't an object (`optionsObject`; `null` counts as none), a
`transport` or `sleep` that isn't a function (`functionOption`), `defaultHeaders` that
isn't an object, a header value that isn't a string (`Expected a string, got number.`),
a KldB that isn't a string, `entgelte()` params that aren't an object. Every failure is
an `EntgeltatlasError` subclass. Server text bound for a message (a `detail`, a Content-Type, a
charset, a redirect target, a transport's text) goes through `sanitizeServerText` (engine.ts): it
reads at most the first 16 384 characters, drops whole terminal escape sequences, the remaining
C0/C1 controls and DEL and every format character, and folds whitespace to one line, each step a
linear regex replace (a 16 MB error detail, cleaned one character at a time, exhausted a small
heap). Answer text the engine rebuilds (`scanNumbers`, the lone-surrogate repair) is put together
in a `TextBuilder` (errors.ts), never one `+=` per piece. Server text in a message (`detail`, a
transport's error text) is cut at 500 characters, never inside a surrogate pair (`cutText`), so the
message stays well-formed; any other value an own message quotes from a server answer or
the user's input (a redirect target, a charset, an unknown filter key, an invalid URL)
at `MAX_QUOTED_LENGTH` (200, `cutForMessage`), so `err.message` stays bounded for a
library caller; `EntgeltatlasApiError.body` keeps it all. A refusal that quotes the value (the
KldB code, a filter key, an invalid URL) does so visibly (`quoteValue`, exported): as JSON
quotes it, plus DEL, C1, every format character (a zero-width space, a soft hyphen, a bidi
control), U+2028/2029 and a lone surrogate as `\uXXXX`, cut at 200 characters with the "…"
after the closing quote (`"84\u200b304"`); the CLI escapes commander's own echo of a rejected
value the same way (`escapeTerminalText` in `run.ts`), and the redaction knows the escaped
forms of a key.
`apps/cli/test/conformance-p8-p9-p13-responses-and-errors.test.ts` is the shared check (with the
P8 charset and P9 shape cases).

### Secrets in the CLI's output

`redactionFor` and `withRedactedOutput` in `run.ts`: commander echoes a rejected value
in its usage error and names an unknown command or option as typed, so `run()` wraps
`deps.io` and builds the log first. The log replaces the secrets in each record's
*message*, before the record is cut and escaped, and writes it to the raw stderr: the
frame (time, level, topic) is never touched, and a secret with DEL, C1 or bidi
characters is matched in its raw form. A key read from the credentials file becomes a
secret of the run the moment it is read (`deps.addSecret`, by `action()`, `config get`
and `config set`), like the flag and the env value. The userinfo of every URL argument and of `ENTGELTATLAS_API_KEY`
(`credentialsIn`, which finds it whether the value parses or not, then
`redactCredentials`) becomes `***@` on stdout and stderr. Only a URL with
a scheme counts (a bare `a:b@c` is a User-Agent or a search text as often as a
credential), except as the `--base-url` value. It is found wherever it starts inside an
argument (`urlsWithin`): padded, after a dash or a control character, inside a phrase; each
`://` is found with `indexOf` and its scheme by walking back, so the search stays linear in a
long argument, and at most 64 URLs are read from one argument. Its percent-encoded form with
the `@` (`bob%3Apw%40`), as a request URL carries it, is replaced too. The `--api-key` value, the
`ENTGELTATLAS_API_KEY` value and any argument shaped like a UUID key
(`looksLikeApiKey`) become `***` on stderr (`redactSecrets`). Not on stdout, where
`obtain-key` prints the key. The forms a server echoes a userinfo back in are replaced
too: the `Basic` value and the decoded `user:password` on stdout and stderr, the
password alone (4 characters or more; for a user name without a password, `TOKEN@host`, the
token, sent as Basic `TOKEN:`) on stderr only, since it may well occur in the
data. Commander's error message is terminal-escaped first
(`escapeTerminalText`: CR and LF become `\r` and `\n`, the other C0 controls, DEL,
C1 and format characters `\uXXXX`), so an ESC
in `--user-agent` can't reach the terminal; the secrets are matched in their raw,
escaped and JSON-escaped forms. A key the run learns only after parsing (the stored one)
is kept out by not echoing the value at all (`withoutStrayValues`): a numeric option or
the `<kldb>` argument shows its rejected value only when it reads like a number, `unknown
command` only when it reads like a command name, `too many arguments` drops the values
and `unknown option '--x=…'` what follows `=`. `apps/cli/test/conformance-p1-cli-redaction.test.ts` is the
shared check (ten passwords, seven URL shapes, every echo path, plus the key by flag,
by environment and typed without its flag).

A base URL (`--base-url`, and the environment variable where the CLI reads one) is read as
a URL however its scheme is typed (`typedUrlCredentials`): missing (`alice:pw@host`) or
mistyped (`http//alice:pw@host`, the colon left out, whose userinfo is everything between the
first slashes and the last `@`), so commander's echo of a refused one shows no password.

### Secrets in the library's objects and errors

The engine keeps the base URL and the default headers (with the API key) in real
`#private` fields, and the client its engine, so `console.log(client)`,
`util.inspect` and `JSON.stringify` never show them. The base URL's userinfo (raw
and percent-decoded, `userinfoForms`), the forms a server echoes it back in (the `Basic`
value, the decoded `user:password`, the password alone from 4 characters, or the user name
when there is no password, a token sent as Basic `TOKEN:`:
`echoedCredentialForms`; the `Basic` value in Latin-1, as the engine sends it, and in UTF-8)
and the key are scrubbed from error bodies and details, from transport error text and from the
`cause` chain (`scrub` / `scrubCause`). The userinfo is taken as typed and as WHATWG spells it in
the request URL (`p%22%C3%A4` for a typed `p"ä`), and each form also percent-encoded, as a server
puts it into a URL it quotes. A `detail` is scrubbed again once decoded (a JSON escape, `\"` or
`\u00e4`, hid an echo from the scrub of the body as sent), and `EntgeltatlasApiError.body` stays as
sent (scrubbed) unless it is JSON with an escape whose decoded text still holds a secret: then it
is the decoded JSON written again with the secret replaced (`scrubBody`; `""` for such a body too
deeply nested to write again). A value the client quotes from a 2xx answer (a slice error's kldb
and label) goes through `RequestEngine.quoteServerValue` (scrubbed, then `quoteValue`, so the cut
never leaves part of a secret), and the slice error's `received` kldb through
`scrubServerValue`; the number literal and the Content-Type a message quotes are scrubbed at the
source. `obtainKey` scrubs a source URL's userinfo in all its echoed forms from its errors.
`redactUrl` cuts the userinfo out of a URL that doesn't parse too, so a
validation message (`Invalid baseUrl: Invalid URL "https://***@host:99999".`; a value typed
without its scheme, `my_user:pw@host`, is read as the CLI reads a `--base-url`, so its
userinfo is `***@` too) and the
built-in transport's `Invalid URL: …` never repeat a password. `obtainKey` names a
source URL without its userinfo, in its errors and in `ObtainedKey.sourceUrl`.
`apps/cli/test/conformance-p2-library-redaction.test.ts` is the shared check.

### Input validation (library)

[`validate.ts`](packages/client/src/validate.ts): the library owns every rule about what a
request may contain. A rule is a pure, exported `…Problem(value)` function that
returns the reason a value is invalid (or `undefined`); `assertValid(name, value,
problem)` turns a reason into an `EntgeltatlasValidationError` with the message
`Invalid <name>: <reason>`. Client methods check their input before any request
(a method that returns a promise rejects rather than throwing synchronously;
constructors throw). The CLI's value-parsers call the same functions, and `run.ts`
maps an `EntgeltatlasValidationError` to exit `2` (an `ERROR` record of `entgeltatlas.cli`), so CLI and
library accept and reject the same inputs.

Every option field (`EntgeltatlasClientOptions`, `EngineOptions`, `EntgelteParams`,
`EntgelteOptions`, `ObtainKeyOptions`, `DimensionCodeWording`) may be omitted or given as
`undefined`, which means the same (the default), so `new EntgeltatlasClient({ apiKey:
process.env.ENTGELTATLAS_API_KEY })` compiles under `exactOptionalPropertyTypes` too
(`packages/client/test/types.test.ts` compiles such a consumer).

The engine options are range-checked in the `RequestEngine` constructor (and the
same way in `obtainKey()`): `timeoutMs` 0..`MAX_TIMEOUT_MS`, `maxRetries`
0..`MAX_RETRIES` (10), `maxRedirects` 0..`MAX_REDIRECTS` (10), `retryDelayMs` and
`maxResponseBytes` any non-negative safe integer; 0 keeps its documented meaning.
`NaN`, a negative or fractional value or one past the bound throws an
`EntgeltatlasValidationError` (`Invalid timeoutMs: Must be >= 0.`), instead of
silently switching the timeout or size cap off. The CLI's `--timeout`,
`--max-retries` and `--max-response-bytes` parsers use the same `intRangeProblem`
and constants.

Header values are checked the same way in the `RequestEngine` constructor and in
`obtainKey()`: `userAgent` and every `defaultHeaders` value go through
`headerValueProblem` / `assertHeaderValue` (blank, a control character other than tab,
or a character above U+00FF is an `EntgeltatlasValidationError`, e.g. `Invalid
userAgent: Value contains control characters.`), header names must be RFC 9110
tokens. Only an omitted `userAgent` selects `DEFAULT_USER_AGENT`; a blank one is an
error in both entry points, as `--user-agent ''` is in the CLI, whose parser calls the
same rule.

The `RequestEngine` constructor checks `baseUrl` with `validateBaseUrl` /
`baseUrlProblem` on the raw value, before the trailing-slash strip: unparseable
(including `""`), a scheme other than `http:`/`https:`, a query or fragment, a backslash
(WHATWG ends an http(s) host at one, so `https://u:pw@a.example\@b.example` is a.example to
the parser and b.example to code that reads the text; the message never quotes the value), a
`%` in the user name or password that isn't an escape (`userinfoEscapeProblem`: Node would
throw "URI malformed" at request time; a literal `%` is `%25`),
surrounding whitespace (rejected, not trimmed: `new URL()` would trim it silently), or a
scheme not followed by exactly `//` and the host (`http:host`, `http:/host`, `http:///host`,
which WHATWG repairs silently into `http://host`: `Expected an absolute http(s) URL
("https://" and the host).`) throws an
`EntgeltatlasValidationError` (`Invalid baseUrl: Only http: and https: base URLs are
supported.`), never an `EntgeltatlasNetworkError`: it is a configuration error, not
an outage. Requests go to the base URL as WHATWG parses it (`validateBaseUrl` returns its
`href` without trailing slashes): the host lower-cased, a default port dropped, the path
percent-encoded where WHATWG does it; messages show that spelling and a custom transport gets
it. `credentialsIn` reads a userinfo where WHATWG does: after any slashes and backslashes a
special scheme skips (`http:///u:pw@h`, `https:\\u:pw@h`, `http:u:pw@h`), up to a backslash
too. `obtainKey()`'s `sourceUrl` gets the same class (`httpUrlProblem`).
`EntgeltatlasNetworkError` stays for the default transport's per-hop scheme check
and for redirect targets. `--base-url` calls the same `baseUrlProblem`.

Every value that goes into a request passes one library function for its kind (the kit's rules,
decision D8 of the 2026-10-21 round): `tokenProblem`/`normalizeToken` for a token (an id or a
code: trimmed, NFC; refused when blank — whitespace, control and format characters and combining
marks count as nothing (`isBlank`) — or when it holds a lone surrogate or any control or format
character), `textProblem`/`normalizeText` for free text (the same, but ZWJ/ZWNJ and inner
TAB/LF/CR are allowed) and `splitList`/`listProblem` for a comma list (item by item, an empty
item named). The KldB code is a token of 3–5 ASCII digits (`kldbProblem`), sent trimmed; an
`allowUnknownFilters` name is a token and its string value text. This API has no free-text
filter and no list option; the functions are exported for library callers. A refusal quotes
the value visibly (`quoteValue`); the CLI's KldB parser quotes it only for an invisible or
control character, so a key typed in its place is not echoed.

`apps/cli/test/validate.test.ts` holds the unit tests and `apps/cli/test/parity.test.ts` the parity
tests: `parity()` in `apps/cli/test/helpers.ts` runs one input through `run()` and through the
library on one recording mock transport, and a test asserts both reject without a
request, or both send the identical request.
`apps/cli/test/conformance-p24-input-corpus.test.ts` (P24) runs one corpus of tricky values
through every token that goes into a path (the KldB code; this API has no free-text filter and no
list option) on both sides, including values that hold only invisible characters or a control,
format or half character, each refused with the character shown escaped, and `conformance-p25-response-corpus.test.ts` (P25) a corpus of numbers a double can and
can't carry, and an empty body, through `entgelte` (the error naming the request); P26
(`conformance-p26-output-integrity`) checks that stdout redirected to a file and cut short is an
`ERROR` record with exit 1 (its `-o` tests are skipped, `HAS_OUTPUT_OPTION = false`: this CLI has
no `-o`), and P27 (`conformance-p27-big-and-odd-answers`) big and odd answers (8 M numbers with
`--compact` and 20 MB of DEL characters under a small heap, a text past V8's longest string once
escaped, two million one-byte chunks under a small heap, invalid text replaced with U+FFFD and a
`WARN`); their bodies are shared across the
*-cli repos. **P28–P31** (security audit 2026-10-27, reference `create-cli-template`): **P28**
hostile error answers (a number with a long run of zeros checked in linear time; server text cut
before it is cleaned; a 16 MB error message one ERROR record and millions of lone surrogates
repaired within a small heap, both in the bin, 30 s; the base URL's credentials scrubbed from
decoded error text, from a slice error's quoted kldb and from a redirect's Location, whose 302
loop ends at the redirect limit), **P29** base-URL credentials (a token userinfo scrubbed, a
backslash and a repaired scheme refused, requests to the parsed host, linear stdout redaction;
the glued-URL case is skipped: this CLI's stdout redaction matches argv's userinfo exactly and
has no pattern pass), **P30** output links (all skipped, `HAS_OUTPUT_OPTION = false`: no `-o`;
the adapter has stand-ins for the shapes the body uses), **P31** the release pipeline (read as
text), **P33** the credentials file and the other sources of the key (which one a run sends; `config`
never takes or repeats a value from argv; a refused file; no secret in a record or in `--help`;
helpers, fake ones only). The API key is scrubbed by the same code; the client's `client.test.ts` checks it for the
escaped echo, a quoted label and the Location.

### One data endpoint, a bare array

`GET /infosysbub/entgeltatlas/pc/v1/entgelte/{kldb}` with optional integer query
dims `l,r,g,a,b`. It returns a **bare JSON array** (no envelope) of
`EntgeltEntry`. `client.entgelte()` validates the KldB (3–5 digits once trimmed, `kldbProblem`) and checks the
documented shape (P9): `entgelte` must answer a JSON array of **salary rows** (each
with a `kldb` string and the five dimension objects `region`, `gender`, `ageCategory`,
`performanceLevel`, `branche`, each `{ id: <integer>, bezeichnung: <string> }`, and the
figures `entgelt`, `entgeltQ25`, `entgeltQ75`, `besetzung` each a JSON number or `null`
— a string such as `"6.123,00"` is refused; negative numbers are the API's markers and
pass, see GLOSSARY.md), and a
reference endpoint a **non-empty** array of such codes. Anything else — a single
object, an error object sent with a 200, a string, a HAL `_embedded` envelope, a salary
row where a code was expected, an empty reference list — is an `EntgeltatlasParseError`
(`GET <url>: unexpected response shape: expected a JSON array of salary rows; element 0
has no kldb text.`), and an empty or 204 body is one too
(`GET <url>: empty response body.`), never `[]`: an empty array is the documented
"suppressed" answer, so the client must not produce one by coercion. A body holding a number
JSON.parse cannot carry exactly is one too (`… the number … cannot be represented exactly.`),
never a changed figure: one out of a double's range (`1e400`), one past 2^53 that prints as a
different number, in any written form (`12345678901234567890`, which prints as
`12345678901234567000`, `…890.0`, `9007199254740993e0`, `9007199254740992.5`), a non-zero one
too small for a double (`1e-400`, which would become 0), or a subnormal one (below
2.2250738585072014e-308) that does not print as written (`3e-324`, which would become `5e-324`). Below 2^53 a decimal fraction keeps a
double's precision (a salary of `5731.5` passes). Past 2^53 the check compares the number as
written with the number as printed (`String(value)`), not with the double's exact binary value:
a double a server printed in its shortest form (`1E23`, `1.7976931348623157E308`) reads back as
the same double, prints as the same number and passes. The scan (`scanNumbers`, linear,
skipping strings, no reviver) can also deliver declared big integers: the engine option
`bigIntegerKeys` (a set of member names) makes the value of each such member its exact
literal, as a JSON string, whatever its size. This API's answers need none, so the client
declares none; every undeclared number keeps the rule above. The KldB is a
**path segment** (a string, to preserve leading zeros), not a query param.

Every error about an answer names the request, `GET <url>: …`, with the URL as the engine's
`describeUrl` gives it (absolute, so a `--base-url` mirror's host is named; userinfo redacted;
cut at 500 characters), like a network error: the shape errors above, the slice error below, a
body that is not JSON (`the answer is not valid JSON`, naming a Content-Type other than JSON:
`(expected JSON, got Content-Type "text/html")`), an empty body (`empty response body`), an
inexact number and an unknown charset (`unsupported response charset "…"`).

**The requested slice (result 02, Bug 1).** Every row carries the ids of its slice, and
`entgelte()` compares them with the dimension filters it sent
(`assertRequestedSlice`): a row whose `kldb` differs from the code requested (live, every
row's `kldb` equals it, for a 3-digit group and a 5-digit code alike; result 02 of
2026-10-21, Bug 5), or whose `performanceLevel`/`region`/`gender`/`ageCategory`/
`branche` id differs from `l`/`r`/`g`/`a`/`b`, is an `EntgeltatlasSliceError` (`GET <url>: the API
answered another slice than the one requested: r=11 was asked for, but row 0 has …`; an
`EntgeltatlasParseError` with `param` (`"kldb"` or the dimension letter), `requested`,
`received` (strings for `kldb`), `row`; CLI exit 1, an ERROR record of `entgeltatlas.api`, nothing
on stdout). A server that ignores a filter would otherwise hand back the Deutschland /
Gesamt figure as the answer. An omitted dimension is not checked: the API then answers one
row per value of it.

### Read the figures defensively

- `entgelt` is the **median** gross monthly EUR (BA does not compute a mean).
- Every numeric field is `number | null`: a **suppressed** small cell yields a negative
  marker live (`-1`, `besetzung` `-42`/`-3`; `-2` above the ceiling; `-100` a slice without
  a figure, see GLOSSARY.md), `null` per the community spec — the client and CLI pass them
  through and never coerce them to `0`.
- High earners are **censored** at `region.beitragsBemessungsGrenze`.
- The types are fully concrete (no `JsonObject`), but marked nullable because the
  OpenAPI spec is **community-reverse-engineered** and suppression behaviour is
  unverified.

### Reference vs. static codes

`regionen`/`geschlechter`/`alter`/`branchen` hit live endpoints that are **not in
the OpenAPI spec** (cross-referenced only). The library exports the same tables as
`DIMENSIONS` (`packages/client/src/codes.ts`, `DIMENSION_PARAMS` for the letters), and the
`codes` command prints them offline with each dimension's CLI flag added (and covers
`l`, which has no live endpoint) — a reliable fallback if the live reference
endpoints move.

`client.entgelte()` checks every given `l`/`r`/`g`/`a`/`b` against its table with
`dimensionCodeProblem` before any request and rejects anything else with an
`EntgeltatlasValidationError` (`Invalid r: Unknown code 31: valid codes are 1–30.`;
`NaN`, `Infinity`, fractions, `0` and negatives get `Expected a positive integer
(codes start at 1).`). What the API does with an unknown code is not live-verified:
if it ignored the parameter, the caller would silently get the unfiltered slice. The
CLI's `--level/--region/--gender/--age/--branch` parsers call the same rule, with
the flag in the message.

**Strict filters (P10).** `client.entgelte(kldb, params, options)` takes only the five
documented keys: any other key — `{ region: 11 }` (the CLI's flag name), `{ L: 4 }`,
`constructor`, a JSON-parsed `__proto__` — is an `EntgeltatlasValidationError`
(`filterKeyProblem`) before any request, because the API ignores an unknown parameter
and answers the unfiltered slice with HTTP 200. `{ allowUnknownFilters: true }` (dip-bundestag's
shape) sends a parameter the API adds later, as a string, finite number or boolean;
`__proto__`, `constructor` and `prototype` never go out, the name must be a token
(`tokenProblem`: not empty, nothing invisible) and a string value is text (`textProblem`, sent
as `normalizeText` makes it: trimmed, NFC; a blank or invisible value is refused). A dimension value must be one
integer code (an array, `NaN`, a string or `null` is rejected). In the CLI, a single-value
option given twice (`-g 2 -g 3`, `--timeout 1 --timeout 2`) is a usage error naming the
option (`rejectRepeatedOptions` in `run.ts`), not "last one wins".
`apps/cli/test/conformance-p10-strict-filters.test.ts` (from marktstammdatenregister-cli) is the
shared check.

## Live verification status

- **2026-10-06:** the cause of the empty 403s below is found: the BA replaced the
  UUID key. With the web app's `clientId` as `X-API-Key`, `regionen` and `entgelte`
  answer 200 with data from the same machine, and `obtain-key` now reads that value.
  The response shape is live-verified: `entgelte` returns one row per slice, an
  omitted dimension can return several rows (all age bands for an omitted `-a`), every
  row carries the dimension ids, and the figures are JSON numbers — negative ones are
  markers, not amounts (see GLOSSARY.md).
- 2026-07-03: `obtain-key` read the then-published key from the bundesAPI README.
- The client builds the correct request (path, dims, `X-API-Key` header) —
  confirmed against the live gateway.
- **Response shape NOT live-verified.** `rest.arbeitsagentur.de` is behind an
  **Akamai WAF** that returns **HTTP 403 with an empty body** to
  datacenter/cloud/VPN IPs, regardless of the key. A wrong or missing key gets the
  identical response (text/plain, one-space body; seen again on 2026-09-15, when
  the fetched key and a wrong UUID both got it while the Ausbildungssuche API on
  the same gateway answered 200 for its own key). `run.ts` maps 401/403 → exit 3
  with a hint naming every cause and the source of the key that was sent (a file
  by its path, `ENTGELTATLAS_API_KEY` or `--api-key`), or saying that no
  key was sent.
- **2026-09-26:** the obtained key (it matches the upstream README's `client_id`)
  got an empty 403 on `entgelte`, `regionen` and `geschlechter`; a wrong UUID and a
  browser User-Agent got the same, while the Ausbildungssuche API on the same
  gateway answered 200 from the same IP — the UUID was no longer accepted (confirmed
  2026-10-06, above). `obtain-key` says in its stderr note that it did not check the
  key. Tests use the mock `Transport` only — never the live API in CI.

## Conventions matched from the blueprint

- Zero runtime HTTP dependencies (only `commander`); strict TS + ESM.
- Exit codes (`run.ts`): 0 ok; 2 usage; 3 auth/WAF; 4 not-found; 6 network; 1 other.
- Closed pipes (`handleOutputErrors` in `io.ts`, installed by the bin shim before
  `run()`): an EPIPE on stdout (`| head`, a `jq` that exits early) exits 0 quietly; an
  EPIPE on stderr is ignored, so a failed run keeps its own exit code (`2>&1 | true` no
  longer turns a usage error into 0). Any other stdout write error is an ERROR record of
  `entgeltatlas.output` (`Could not write to stdout: …`, in the format argv asks for:
  `processLogger`) and exits 1 — also a write cut short when stdout is a regular file
  (`> out.json` under a file-size limit or on a full disk: EFBIG, ENOSPC), which
  `stdoutWriter` (`io.ts`) writes with `writeAll` and reports as stdout's `error`, where
  Node's stream ignored the short count and exited 0; any other stderr write error exits 1 silently.
  `apps/cli/test/conformance-p7-pipes-exit-codes.test.ts` spawns the built bin to check both.
- **Rendering** (`renderJson` in `shared.ts`). An answer that can't be printed is an
  `OutputError`, an ERROR record of `entgeltatlas.output` (exit `1`) that names the cause,
  never a stack overflow or "Unexpected error": "The answer is nested too deeply to
  pretty-print" (or "to print" with `--compact`), or "The answer is too large (more than
  536870888 characters of JSON) to pretty-print", V8's longest string. "; try --compact" is
  added only when the compact form of that very answer prints: it is probed, not assumed,
  because that depends on the Node version and the stack. `--compact` takes V8's fast path
  (`JSON.stringify(value)`) unless the answer holds a string or key of 64 Mi characters or
  more (`holdsHugeString`: iterative, linear, an array walked by index and an object by
  `for…in`, nothing allocated per value), which goes through the gap path (an empty gap, the
  same text): on Node 26 the fast path aborts the process on a ~250 MB string from
  JSON.parse, but it is also the only path that prints very deep nesting there.
- Printed JSON is terminal-safe (`escapeControlChars` in `shared.ts`): the characters
  `JSON.stringify` leaves raw although a terminal acts on them — DEL, the C1 range
  U+0080–U+009F and the bidi controls (`isBidiControl`, exported by the library: U+061C,
  U+200E, U+200F, U+202A–U+202E, U+2066–U+2069) — are written as `\uXXXX`. The output parses
  to the same value; a U+202E in a label prints as `\u202e`. It counts them first, refuses a text that escaped would
  pass V8's longest string ("The answer is too large to print (N characters once its control
  characters are escaped).", an ERROR of `entgeltatlas.output`), and builds the rest in 64 Ki
  chunks joined once, so 20 MB of DEL characters print within a small heap.
- The README ships in the npm tarball and is what npmjs.com shows, so a relative link in it
  points only at a file `files` ships (`LICENSING.md`, `CONTRIBUTING.md`, `DATA_LICENSE.md`,
  `LICENSE`); every other document is linked by its absolute GitHub URL.
  `apps/cli/test/conformance-p21-readme-links.test.ts` is the shared check (P21).
- Transient `429`/`503`, and a reset connection of a GET, retried up to `maxRetries` (0..`MAX_RETRIES` = 10, default 2). A reset
  that ends the request raises `GET <url> failed: socket hang up (after 2 retries)`, the transport's
  error as its `cause`. Each retry
  waits `retryDelayMs × attempt` (the floor; `retryDelayMs` 0..`MAX_RETRY_AFTER_MS`), or the
  response's `Retry-After` (delay-seconds or IMF-fixdate, `parseRetryAfter`) when that is
  longer — `Retry-After: 0` or a past date never makes a zero-delay burst. A value above
  `MAX_RETRY_AFTER_MS` (30 s) is not retried at all: the error surfaces at once and names the
  requested wait (`retryAfterTooLong`, "the server asked to wait 120 s (Retry-After) … try
  again later"). `obtainKey()` shares the policy (`transientRetryDelay`).
  `apps/cli/test/conformance-p6-retry-policy.test.ts` is the shared check. Rate limits are undocumented.
  Each retry of the engine is announced: the option `onRetry(event: RetryEvent)` (exported type:
  `{ retry` (1-based), `maxRetries`, `delayMs`, `status?` (absent for a reset), `url` (userinfo
  redacted) `}`) is called once per retry right before the sleep, never when there is none, and
  a throw in it is swallowed. The CLI's `action()` sets it to log one `WARN` record of
  `entgeltatlas.http`, `HTTP 503 from <host>: retry 1 of 3 in 2 s` (`retryMessage`; host only,
  whole seconds, ms under 1 s). `obtainKey()` has its own loop and does not call it. Tests:
  `packages/client/test/engine.test.ts`, `apps/cli/test/retry-log.test.ts`.
- **Text is never changed silently.** Bytes that are not valid in the declared (or default
  UTF-8) charset (`decodeBody` decodes with a `fatal` TextDecoder first, then lossily and
  counts what it replaced) and lone surrogates written as JSON escapes (`"\ud800"`,
  `wellFormedEscapes`, one linear pass) become U+FFFD, so the result is well-formed text that
  `jq` reads. One bad character never sinks a whole answer: it is not an error, but the engine
  option `onWarning(message)` is told the count and the request (`GET <url>: 2 characters of
  the answer were not valid text (invalid bytes or a lone surrogate) and replaced with
  U+FFFD.`), and the CLI's `action()` logs it as a `WARN` record of `entgeltatlas.api`. A throw
  in the hook is swallowed. `obtainKey()` decodes the same way; a key holding a U+FFFD does
  not match `KEY_FORMAT`. `apps/cli/test/conformance-p27-big-and-odd-answers.test.ts` (P27) checks
  it on both sides. A body too large to become one string (512 MB and more, possible only with
  `maxResponseBytes: 0` or `--max-response-bytes 0`) is an `EntgeltatlasParseError`, `GET <url>:
  the answer is too large to read as text (N bytes; the longest string is 536870888
  characters).`, not a plain `Error` ("Unexpected error" in the CLI); an error status with such a
  body keeps its `EntgeltatlasApiError`, without the body.
- A body is decoded by the charset its Content-Type declares (`decodeBody`, UTF-8 when it
  names none; a leading BOM is dropped; an unknown label is an `EntgeltatlasParseError`
  naming it), in the client and in `obtainKey()`.
- `--base-url` (and the library's `baseUrl`) accepts only `http:`/`https:`; redirects (301/302/303/307/308 with a
  usable http(s) Location, up to `maxRedirects` = 5) are followed by the engine, never
  by the transport (`HttpRequest.redirect` is `"manual"`; a response whose `url` shows
  the transport went to another origin is an `EntgeltatlasNetworkError`). Credentials —
  the credential headers and the base URL's userinfo, sent as `Authorization: Basic`
  (`splitUserinfo`), never in the URL the transport sees — are attached per hop and go
  to the start URL's origin only: a same-origin redirect (absolute `Location` included)
  keeps them, one to another scheme, host or port (http→https included) drops them for
  the rest of the chain, and `RawResponse.credentialsDropped` /
  `EntgeltatlasApiError.credentialsDropped` record it. A 401/403 after that names the
  redirect ("use an https base URL (…)" for http→https, `credentialsDroppedHint`) and the
  CLI prints it without the key hint (exit 3). A base URL on plain `http:` to a host other
  than loopback (`localhost`, `127.0.0.0/8`, `::1`) gets one stderr warning per run, before
  the first request (`cleartextProblem`, exported), a `WARN` record of `entgeltatlas.http`:
  `requests to <host> are sent unencrypted (http:, not https:)`, or naming "the API key" / "the base URL's credentials"
  when they travel — never their value. Help, version and usage errors never warn;
  `cleartextCredentialsProblem` stays as a deprecated alias.
  `apps/cli/test/conformance-p20-cleartext-warning.test.ts` is the shared check (P20).
  `obtainKey` sends a source's userinfo the same way and refuses an answer from another
  origin. `apps/cli/test/conformance-p3-redirect-credentials.test.ts` is the shared check. Any other 3xx, a missing or malformed Location, or
  the limit surface as `EntgeltatlasApiError` (exit 1) naming the target:
  `redirect to <url> not followed (stopped after 5 redirects)` /
  `redirect not followed (no Location header)`. After a redirect, every message (and
  `onRetry`'s `url`) names the request as the engine shows it, not as it was sent: the
  `Location` with the base URL's credentials and the API key scrubbed as the server sent it,
  then resolved (`shownTarget`; `obtainKey` does the same for a source's credentials).
  Resolving first would spell an echoed password anew (`'` as `%27` in a query), which no
  scrub matches. The request itself still goes to the `Location` as sent.

## MCP server (apps/mcp)

`apps/mcp` is the second published app, `@maschinenlesbar.org/entgeltatlas-mcp` (bin
`entgeltatlas-mcp`), released in lockstep with the CLI: `npm run bump` bumps every published app
under `apps/` together, one version, one tag. Its npm README is the root `MCP.md` (prepack packs
`<APP>.md` for an app that has one).

**The API key.** The kit's credentials hook (`apps/mcp/src/mcp/credentials.ts`) asks `api.ts`'s
`findCredentials` once, at the first tool call that needs the client, and builds the client with
what it returns. `findCredentials` takes the key as the CLI does, through the client's
`resolveCredentials` (`ENTGELTATLAS_API_KEY` or its `_FILE`, a systemd credential, and, only when the
server runs from its bin, never in a test, the credentials file; a value that cannot be used is an
error naming its source, never skipped), else the published key
through the client's `obtainKey` (as `entgeltatlas obtain-key`, from the BA's web app), over the
server's limited transport and inside the call's deadline; a failure there says how to set the key
instead. obtainKey's own wait before a retry is cut to 1 s there: a 429's Retry-After is the
limiter's to hold, which logs the hold (obtainKey's wait has no record). A lookup that fails is tried again at the next call. Not at start: the handshake, the tool
list, the image's smoke test and the tests that start the bin need neither the network nor a
credentials file. One INFO record of `entgeltatlas-mcp.config` names the source, never the key;
every form of the key is a secret from then on, replaced with `***` in every record the server logs
(`redactingLog`), every result (`Secrets.redactAll`) and every error message (`Secrets` in the kit's
`credentials.ts`: a value under 16 characters only as a whole occurrence, not inside a run of
letters and digits of any script, as the client's `redactSecrets` does; a longer one wherever it
stands). The server has no option for the key (argv shows in `ps`), and HTTP needs no authentication
for a public key. A 401/403 is a tool error that says what the gateway's bare 403 can mean and what
to check (`withHints` (what a 401/403, a 404, a 5xx and a request timeout mean for this API) in `tools.ts`).

| Module | Role |
|---|---|
| `packages/client/src/operations.ts` | The skills' use cases as library functions, with their traps built in. `resolveCode`: a dimension's value from its code or a name (the table's name in any case, without umlauts or with ae, oe, ue for them, an English name or abbreviation such as `Bavaria`, `BY`, `women`, `IT`, else the one name containing it; several are `ambiguous`, an exact name wins). `payRowOf`: a row with its markers read (-1 suppressed, -2 above the contribution ceiling, -100 no figure, null no figure: each a null figure with a note, never 0; a figure at or above the ceiling `censored`). `lookupPay`: names resolved, Deutschland and Gesamt by default, every level unless one is given, "all" leaves a dimension out (one row per value), one request; an occupation word instead of a KldB code is `empty` with where codes come from (`NO_NAME_SEARCH`), no request, while a blank code or one with digits that isn't 3–5 ASCII digits is a validation error; a level the 5-digit code contradicts and a branch crossed with gender or age are answered before any request; an empty answer gives the client's `emptyAnswerNote` (a 4-digit code, Ost/West) or says suppression and an unknown code look the same. `comparePay`: one dimension varied, one request with it left out, the held dimensions one value each ("all" refused), the rows picked by label (a value with several rows is `missing`, never picked), each median's gap (EUR, percent) to the base within the same level and only between two amounts: the first value with a median, `base` when it is the same in every level, else each gap's `gapTo`; Ost/West missing with the reason, levels of a 5-digit code refused, a censored side noted. `findCodes`: a name in one dimension or every one, the tables with their traps, `live` the API's own lists with the differences, and where a KldB code comes from. Public API of both packages. |
| `packages/log` | The log records (text/jsonl), shared by both apps; `createLogger({ program })`. |
| `src/mcp/tools.ts` | This repo's: the three tools (flat input schemas with limits, no root combinators; one object output schema each; descriptions under 2000 characters; `source` a path, or made from the arguments, the API base and the tool's answer), the instructions, the licence (the BA's custom terms: attribution, unaltered, own calculations labelled), the hints the server's messages give, `withHints` (what a 401/403, a 404, a 5xx and a request timeout mean for this API). `lookupPay` pages its rows (offset, limit, `nextOffset`); `comparePay` its points, which the size cap may cut (offset, `nextOffset`). |
| `src/mcp/api.ts` | This repo's: how the kit reaches the client (`EntgeltatlasClient` as `Client`, `EntgeltatlasError` as `ClientError`, `EntgeltatlasNetworkError` as `NetworkError`, `apiBase` with the service path `/infosysbub/entgeltatlas/pc/v1`) and `findCredentials` (the key, above). `EntgeltatlasKeySourceError` and `EntgeltatlasSliceError` are `ClientError`s: their messages are the call's error. This client is built without a key, so it exports no `CHECK_CLIENT_OPTIONS`: `config.ts` builds one at start to check `--base-url` and `--user-agent`, so a value the client's constructor refuses is a usage error (exit 2), never a crash. |
| `src/mcp/credentials.ts`, `auth.ts` | The kit's credentials hook: `findCredentials` read from `api.ts` when it exports one, `Secrets` (the values never shown), `redactingLog`; the HTTP bearer token of `--auth-token-file` (read once at start: no link, owned by the server's user, mode 600, one token of at least 32 characters, a regular file opened non-blocking, so a FIFO is refused at once instead of blocking the start). |
| `src/mcp/server.ts` | The McpServer factory (the client built at the first call once the credentials are found), the tool types, `callTool`: deadline (`--call-timeout`, after which a tool has a moment to answer with the part it has read) plus the client's cancellation, cleaned (a text over 2000 characters cut with a mark and `truncated`; a tool that passes long text on purpose allows more with `maxFieldLength`), redacted and fitted answers, `source` naming another origin a redirect fetched the answer from (the limiter notes each hop of the client, which follows redirects), failures as `isError` results (an upstream answer over the 16 MiB read limit says that narrower options don't help, not the result cap's `SIZE_HINT`). |
| `src/mcp/result.ts` | `cleanStrings` (control, bidi, zero-width, tag and other invisible characters dropped in values and keys, an emoji's joiners kept), `fitResult` (answers fitted under `--max-result-chars`: the page's entries dropped first, then long texts cut further, then other lists' entries, which `reason` names; `nextOffset` only for a page that lost entries; a list keeps its first entry, `notes` stay whole, and so do the lists or objects a tool names in `keepWhole` (a snapshot or a dictionary, of which a part would be wrong data; not the page); a tool error when that is not enough, naming the kept ones). |
| `src/mcp/limiter.ts` | One per process around the upstream transport: 2 in flight, 120 a minute, a pause of at most 30 s on 429 for the origin that sent it, a bounded queue; a request they would hold past its deadline refused at once. |
| `src/mcp/http.ts` | node:http adapter for the SDK's `createMcpHandler`: POST /mcp, /healthz, Host and Origin checks (the SDK does neither) and CORS for an allowed origin, 1 MiB body, 8 requests at once, timeouts. |
| `src/mcp/stdio.ts` | stdio that answers the requests it has read when stdin ends, and a line that isn't JSON-RPC with an error (-32700, -32600) and a WARN record. |
| `src/mcp/config.ts`, `run.ts`, `index.ts` | Options (`node:util` parseArgs), argv -> exit code, the bin (console into log records, SIGINT/SIGTERM, stdin's end; the environment and the credentials file for the key, from here only). |

The protocol is the SDK's: `@modelcontextprotocol/server` 2.5.0, bundled with its core, zod and `@opentelemetry/api` (telemetry stays off)
(prepack). It serves the 2026-07-28 revision and the 2025 handshake (2025-11-25, 2025-06-18)
statelessly, on stdio (`serveStdio`) and HTTP. The SDK bundles AJV 8.18 into its own code to
validate tool arguments against the input schemas; an SBOM doesn't list that copy.

**The kit.** Everything in `apps/mcp` but `tools.ts`, `api.ts`, `test/helpers.ts`,
`test/tools.test.ts` and the conformance tests' adapter blocks, plus `packages/log`,
`apps/cli/src/cli/limits.ts`, `tools/image/` (but `smoke.json`), `tools/interop/` (but
`interop.json`), `tools/bump.mjs`, `tools/pack/` and the workflows `ci.yml`, `images.yml`,
`release.yml` and `publish.yml`, is the kit of `create-cli-template` (in the api-cli workspace),
the same in every repository with an MCP server: a fix lands there first and comes here with
`npm run sync-kit -- ../entgeltatlas-cli` (run in create-cli-template; `--check` lists the drift).

Tests (`apps/mcp/test`) run in-process over the SDK's InMemoryTransport with raw JSON-RPC (the kit's
`harness.ts`, which gives every server `helpers.ts`'s `TEST_ENV`, a test key, unless a test passes
its own environment: no test reads a credentials file or obtains a key over the network). The rules
every server follows are the shared conformance tests `conformance-m1-…` to `conformance-m12-…`,
each with an adapter block naming this repo's calls and mock answers (M12: the HTTP bearer token of
`--auth-token-file`, `auth.ts`, optional here: the key is public, so `api.ts` doesn't export
`HTTP_NEEDS_AUTH_TOKEN`); M11 covers the key: nothing looked up before the first call, the
environment's key sent with one INFO record, the key never in a record, a result or an error even
when the upstream echoes it, the published key obtained once (from a page shaped like the web app's)
and tried again after a failure. `tools.test.ts` holds this server's own. The mock
(`entgeltatlasApi` in `helpers.ts`) answers the salary path and the reference lists with the
client's `test/recorded.ts`: KldB 84304 (Deutschland, Gesamt), 434 per level (Helfer -100), 434
Fachkraft per gender and per region (28 rows, Ost and West left out, small regions -1), 81302 in the
Saarland for women under 25 (suppressed), 814 per level (Q75 -2) and the region list, recorded on
2026-11-20; the operation tests (`packages/client/test/operations.test.ts`) add the traps' variants
(names in German and English, an ambiguous name, an occupation word, null figures, a median at the
ceiling, the empty answers' reasons, a branch crossed with gender, another slice than asked for,
gaps per level, a censored gap, live lists that differ). `tools/interop/` checks the built server
against the official client 2.5.0 (stdio and HTTP; legacy, auto and pinned 2026-07-28) in ci.yml's
`interop` job, with its own lockfile; `interop.json` gives both servers a test key (`env`) and
answers 84304, 434 and the region list.

## Container image

`tools/image/` builds both apps' images (Dockerfile targets `cli` and `mcp`) from their release
tarballs (`npm pack` output), never from source: `ADD` unpacks it onto distroless Node 24 (Debian
13, `nonroot`, uid 65532), so the image holds exactly the files npm users get. The base,
BuildKit, the test registry, skopeo (local runs only), syft and grype are pinned in `pins.json`;
bump them in the deps round. A Node or Debian security fix reaches the image only through a new
base digest, so it means a patch release.

| Script | What it does |
|---|---|
| `build.mjs` | Multi-arch OCI archive (amd64, arm64), reproducible: no provenance or SBOM attestation, timestamps from `SOURCE_DATE_EPOCH` (default: the HEAD commit's time). Two builds give the same index digest; compare index digests, not files. |
| `push.mjs` | Copies the archive to a registry with skopeo (`--all --preserve-digests`) and checks the digest the registry serves. Used for the local test registry and for ghcr.io. |
| `smoke.mjs` | First checks the image as it ships: its configured user, and the process's uid and gid without `--user`, must be 65532 (the Dockerfile's own `USER 65532:65532`, which holds even on a base without that user). Then runs it read-only, without capabilities, as an arbitrary uid: `--version`, `--help`, a network error (exit 6, one ERROR record), one request to a mock upstream (`smoke.json`: `entgelte 84304 -r 1 -g 1 -a 1 -b 1` against the recorded answer; the mock asks for no key, so none is sent), and `docker stop`, which must end a waiting call with 143 in under 5 s. The MCP image's checks make no tool call, so the server looks up no key. |
| `sbom.mjs` | One CycloneDX SBOM per platform with syft, and with `--gate true` grype over them: a fixable high or critical finding fails. Accepted findings go into `.grype.yaml` with a reason. CI only. |

Locally (colima; the scripts never read your docker config, so no credential helper is asked;
on macOS port 5000 is often taken by the AirPlay receiver, hence 5055):

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
npm pack --workspace apps/cli --pack-destination dist-artifacts
node tools/image/build.mjs --app cli --tarball dist-artifacts/<tarball>.tgz --out dist-artifacts/cli.oci.tar
docker run -d -p 127.0.0.1:5055:5000 <registry pin from pins.json>
node tools/image/push.mjs --archive dist-artifacts/cli.oci.tar --to 127.0.0.1:5055/entgeltatlas-cli:dev
node tools/image/smoke.mjs --app cli --image 127.0.0.1:5055/entgeltatlas-cli@<index digest>
```

In CI: `images.yml` does all of it on every push and weekly, with the arm64 image smoke-tested on
an arm64 runner and the vulnerability gate. In `release.yml` the job `image` builds from the
checked tarball and records the archive's digest, `image-sbom` makes the SBOMs (no gate: the
scanner's database changes daily), `attest` signs build provenance for the tarball, the archive
and the image index, and the release attaches the archive, the image SBOMs and `SHA256SUMS`.

## Website

The project website — <https://maschinenlesbar.org/entgeltatlas-cli/> in English and
<https://maschinenlesbar.org/entgeltatlas-cli/de/> in German — is built from `site/`
with [Jekyll](https://jekyllrb.com/), [banira](https://sebs.github.io/banira/) web components
and [Fylgja](https://fylgja.dev/) CSS, and deployed by `docs.yml` together with the TypeDoc API
reference under `/api/`. Its content comes from this repository: the README intro and quick
start, the command tree of the built CLI (`site/scripts/cli-reference.mjs`), `Usage.md`,
`GLOSSARY.md` and its German version `GLOSSARY.de.md`, the skills, and the skill examples in
`EXAMPLE.md` and `EXAMPLE.de.md`. The only repo-specific files are `site/_config.yml` (which
also says where the published manifest and the built program are: `manifest:
apps/cli/package.json`, `program: apps/cli/dist/src/cli/program.js`) and
`site/_data/project.yml` (the German intro and the access requirements); the rest of `site/` is
identical in every maschinenlesbar.org CLI. Its originals are in `kit/` of the organisation
website's repository (`maschinenlesbar-org.github.io`): change them there and copy them into
every CLI with `node kit/sync.mjs`. `site/kit.json` holds the kit's version and the
checksums; the site build stops if a shared file was edited here. When the README intro
changes, update the German intro in `site/_data/project.yml`.

The build also writes `sitemap.xml`: every page in both languages, and `/api/`. Crawlers
find it through `robots.txt` at the root of maschinenlesbar.org, which only the
organisation website can serve; its `site/_data/sites.yml` lists every site's sitemap, so a
new CLI gets a line there.

Every page carries a description and Open Graph tags for link previews, and the home
pages schema.org JSON-LD (`SoftwareApplication`); the preview image and the icons are the
organisation website's. `site/404.html` is this site's not-found page, in both languages.

```bash
npm run build                        # the CLI, for the command reference
cd site && npm ci && bundle install  # once (Node >= 22.12, Ruby 3.4, Bundler)
npm run serve                        # http://127.0.0.1:4000/entgeltatlas-cli/
```

## The log on stderr

Every diagnostic line on stderr is a log record (`apps/cli/src/cli/log.ts`): a timestamp, a level
(`ERROR`, `WARN`, `INFO`) and a topic, `entgeltatlas.<area>`. `--log-format text` (the
default) writes it log4j style, `<ISO 8601 UTC> <LEVEL padded to 5> [<topic>] <message>`;
`--log-format jsonl` writes one JSON object per line with exactly `ts`, `level`, `topic`
and `msg`. A record is always one line: `formatLogRecord` runs `escapeForRecord` over
the message (text) or the whole JSON object (jsonl), which writes CR and LF as `\r`/`\n`,
every other C0 control but TAB, DEL and C1 as `\u00XX`, and U+2028, U+2029 and the bidi
controls as `\uXXXX`, so no text that reaches a record, by whatever path (a server's
message, a value you typed, OpenSSL's EPROTO
text), can split it, forge another one or steer the terminal; `apps/cli/test/log.test.ts` tests
the helper on its own. Before that a lone surrogate (half a character, which jq rejects,
stopping the whole stream) becomes U+FFFD (`toWellFormed`), and a message longer than
`MAX_RECORD_MESSAGE` (4000 characters, exported) is cut at a code point and ends in
`… (N more characters)`. The areas are `cli` (usage errors, commander's messages, unexpected errors, Node's process warnings),
`api` (the API's answers: an error status and the 401/403 key hint, and a malformed
answer, an `EntgeltatlasParseError`: bad JSON, the wrong shape, another slice than the
one requested, an unknown charset; and text replaced with U+FFFD, as `WARN`), `http` (the connection, the size-cap
hint, the cleartext warning), `config`, `obtain-key` (its provenance note, and an
error from the key source) and `output` (a failed write to stdout, an answer too deeply
nested or too large to print). Code logs through `logOf(deps)` and never writes diagnostics
with `io.err` directly; the former `Hint: ` prefix is gone, a hint is an `INFO` record.
`run()` builds the logger from argv before commander parses it (`logFormatFromArgv`: the
first `--log-format`, the value of one of the program's own value options skipped, used only for the
records of a parse error; a `preAction` hook then sets the format commander parsed, so
`--user-agent --log-format=jsonl` logs text), so commander's own usage errors are records
too: its `error: …` an ERROR of `cli` (a `(Did you mean …?)` line
joined to it), the help it shows after one an INFO record per line, and a command group
run without its subcommand (or the program with global options only) an ERROR "missing
command: `entgeltatlas config <subcommand>`" before that help, so every failed run has an
ERROR record (`writeCommanderErr`). The log is built with the run's redaction (`withRedactedOutput`), which
replaces a secret in the message only, before it is escaped: the frame is never touched,
and a secret is kept out of the log in either format. What happens outside `run()`, in the
bin shim — a failed write to stdout (`handleOutputErrors`), Node's process warnings
(`installWarningLog`: Node's default listener is removed, its warning becomes a WARN
`(node) <name>: <message>`; checked on Node 22, 24 and 26) and the last-resort
`Unexpected error` (a rejected `run()`) — is logged through `processLogger(argv)`, in
the same format and with the same redaction. In `defaultDeps` a record waits for stdout
(`stderrAfterStdout`): it is held while stdout has a backlog and written, in order, once
it is gone, so with `2>&1 |` and a slow reader it never lands inside the data.
`CliDeps.now` makes the timestamps testable.
stdout carries data only. One thing on stderr is not a record: the no-echo prompt of
`config set` (`readSecret`), which is interaction, not a diagnostic. Conformance test
P23 checks all of this, and its body is shared across the *-cli repos.
