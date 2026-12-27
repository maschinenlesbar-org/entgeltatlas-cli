# entgeltatlas-cli

[![CI](https://github.com/maschinenlesbar-org/entgeltatlas-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/maschinenlesbar-org/entgeltatlas-cli/actions/workflows/ci.yml)
[![Release](https://github.com/maschinenlesbar-org/entgeltatlas-cli/actions/workflows/release.yml/badge.svg)](https://github.com/maschinenlesbar-org/entgeltatlas-cli/actions/workflows/release.yml)
[![npm](https://img.shields.io/npm/v/@maschinenlesbar.org/entgeltatlas-cli)](https://www.npmjs.com/package/@maschinenlesbar.org/entgeltatlas-cli)

**Website:** [English](https://maschinenlesbar.org/entgeltatlas-cli/) · [Deutsch](https://maschinenlesbar.org/entgeltatlas-cli/de/) — command reference, guides and API docs

A TypeScript **API client and CLI** for the **Bundesagentur für Arbeit
Entgeltatlas API** — German **median gross-monthly salary statistics** by
occupation ([KldB-2010](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/GLOSSARY.md)), sliced by requirement level, region,
gender, age, and industry.

Read-only, zero runtime HTTP dependencies (built on `node:http`/`https`), strict
TypeScript, ESM.

```bash
npm install -g @maschinenlesbar.org/entgeltatlas-cli
```

This installs the **`entgeltatlas`** command. Requires **Node.js 22.12+**. If the shell
can't find it, run `npm prefix -g` and add its `bin/` subdirectory to your `PATH` (on
Windows, the directory itself).

## Docker

From 0.10.0 every release is also a container image for linux/amd64 and linux/arm64 on the
GitHub Container Registry, made from the same tarball as the npm package. It needs no Node.js and no
install. Pass the key through the environment (the image has no credentials file):

```bash
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  -e ENTGELTATLAS_API_KEY ghcr.io/maschinenlesbar-org/entgeltatlas-cli:latest entgelte 84304 -r 1
```

The image's entrypoint is the program, so the command follows the image name directly;
`… entgeltatlas-cli:latest entgeltatlas entgelte …` works too.

In a container with a memory limit (`--memory`) the default `--max-response-bytes` is an eighth
of that limit (at most the usual 100 MiB), so an oversized answer is refused with a clear
error instead of the container being killed for memory. The CLI needs at least 12 processes and
threads (`--pids-limit 12`): below that it refuses with an error, and with 4 or fewer Node.js
itself hangs before the CLI can check.

`latest` is the newest release. For scripts, name a release and pin its digest, which the
[release notes](https://github.com/maschinenlesbar-org/entgeltatlas-cli/releases) give:
`…/entgeltatlas-cli:0.10.0@sha256:<digest>`. Each image carries signed build provenance;
check it with

```bash
gh attestation verify oci://ghcr.io/maschinenlesbar-org/entgeltatlas-cli:latest \
  --repo maschinenlesbar-org/entgeltatlas-cli
```

## MCP server

From 0.10.0 the Entgeltatlas is also an [MCP](https://modelcontextprotocol.io/) server for AI
agents, `@maschinenlesbar.org/entgeltatlas-mcp` (command `entgeltatlas-mcp`, image
`ghcr.io/maschinenlesbar-org/entgeltatlas-mcp`): three read-only tools, to look up what an
occupation earns in a slice (median, quartiles, headcount), compare pay across one dimension
(gender, region, level, age or branch) with the gap to the first value, and find the codes the
API needs, on stdio or Streamable HTTP. The tools handle the skills' traps: no occupation-name
search (a KldB code is never guessed), irregular region codes and the Ost/West regions that answer
no rows, negative figures that are markers and never amounts, censoring at the contribution
ceiling, a branch never crossed with gender or age. The server finds the public key by itself:
`ENTGELTATLAS_API_KEY` (or `ENTGELTATLAS_API_KEY_FILE`), else a systemd credential, else the key
stored with `entgeltatlas config set api-key`, else the published one, obtained at the first call (never bundled). Setup for Claude Code, Claude Desktop
and VS Code: [MCP.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/MCP.md).

```bash
npm i -g @maschinenlesbar.org/entgeltatlas-mcp
claude mcp add entgeltatlas -- entgeltatlas-mcp
```

Every result carries the terms of the Statistik der Bundesagentur für Arbeit: attribution,
figures unaltered, own calculations labelled as such; running the server as a service for others
may need the BA's permission.

## API key

The API needs a static **`X-API-Key`** (the public `clientId` of the BA's own
Entgeltatlas web app).
No key is bundled with this tool — see **[Obtain key](#obtain-key)** below.

The CLI looks for a key in this order, and the first source that has one wins:
*command line > environment variable or its `_FILE` > `$CREDENTIALS_DIRECTORY` > credentials file > none*.

- **On the command line**: `--api-key <key>` (visible in `ps` and kept in the shell history).
- **In the environment**: `ENTGELTATLAS_API_KEY`, or `ENTGELTATLAS_API_KEY_FILE` naming a file that holds the key
  (Docker's and Kubernetes' secrets). Setting both is a usage error (exit `2`); a blank variable
  counts as unset.
- **From systemd**: a file named `api-key` in `$CREDENTIALS_DIRECTORY`
  (`LoadCredential=api-key:<path>`).
- **Stored once**, in a credentials file of its own:

```bash
entgeltatlas obtain-key --save                       # the published key, stored without being shown
entgeltatlas config set api-key                      # or your own: typed at a prompt, without echo, or piped in
entgeltatlas config get api-key                      # masked: **** (abcd…wxyz from 20 characters; --reveal prints it whole)
entgeltatlas config list                             # what is stored, and where
entgeltatlas config unset api-key
```

`config set` never takes the value from the command line, so it reaches neither shell history
nor `ps`. The file is `$XDG_CONFIG_HOME/entgeltatlas/credentials` (else
`~/.config/entgeltatlas/credentials`): mode 0600 in a directory of mode 0700, replaced
atomically by one writer at a time (`credentials.lock` beside it). A link (as the file and as the
`entgeltatlas` directory alike), another user's file or one others can read is refused, naming the
fix. A value edited into the file by hand that `config set` would refuse (blank, whitespace inside,
a line break, an escape sequence) is refused when it is read, by the data commands, `config get` and
`config list` alike, naming the file (exit `1`).

The file holds the key in plain text. To keep a key of your own in a password manager instead, store a
command that prints it:

```bash
entgeltatlas config set api-key --helper 'pass show example'
```

The command runs through `/bin/sh` each time the key is needed: the first line it prints is the key,
it has 60 seconds, and its own prompt can show on the terminal. `config get` and `config list` show
the command, not the key (`config get --reveal` runs it). Not on Windows. Nothing here asks a
password manager or keychain by itself.

The
`codes` command works with no key at all — and, like `--help` and `obtain-key`, also
when `ENTGELTATLAS_API_KEY` holds something malformed; only the commands that send a
request look for the key and check it (the error names the source; exit 2 for the flag and the
variable, 1 for a file).

A `--base-url` on plain `http:` to a host other than loopback (`localhost`, `127.0.0.0/8`,
`::1`) gets one warning on stderr before the first request, a `WARN` record of
`entgeltatlas.http` — `… WARN  [entgeltatlas.http] the API key is sent
unencrypted to mirror.example (http:, not https:)`, or `requests to … are sent unencrypted`
when no key or `user:password@` travels. Neither value is ever printed; stdout and the exit
code are unchanged.

## Obtain key

The Bundesagentur für Arbeit publishes one community key for public use. It is
**not a secret** — the same value for everyone, stated as `clientId` in the page of
its own [Entgeltatlas web app](https://web.arbeitsagentur.de/entgeltatlas/) — but
finding and copying it shouldn't be your job either. `obtain-key` reads it from that
page at run time and prints it:

```bash
entgeltatlas obtain-key      # -> a short name such as infosysbub-ega  (provenance note on stderr)
```

The UUID `client_id` that the community docs at
[bundesAPI/entgeltatlas-api](https://github.com/bundesAPI/entgeltatlas-api) still
print is **no longer accepted** (an empty 403 since 2026); don't use it.

**From obtaining the key to having it where it is used, in one line:**

```bash
# this shell only
eval "$(entgeltatlas obtain-key --export)"

# or stored in the credentials file: every later run finds it
entgeltatlas obtain-key --save

# or in the shell profile — appends one `export …` line to your shell profile
entgeltatlas obtain-key --export >> ~/.zshrc     # ~/.bashrc on bash
```

`--export` prints a single shell-quoted `export ENTGELTATLAS_API_KEY='…'` line on
stdout (the "obtained from …" note goes to stderr, so it never lands in your
profile). `--save` stores the key as `entgeltatlas config set api-key` would, replacing a stored one,
and prints only where it went; the two cannot be combined. The plain form composes too:

```bash
export ENTGELTATLAS_API_KEY="$(entgeltatlas obtain-key)"
```

Because the key is fetched rather than compiled in, a rotated key needs no
release of this CLI. If the source is unreachable or stops publishing a key,
`obtain-key` fails loudly with a non-zero exit rather than printing a guess.
`obtain-key` does not check the key against the API, so a successfully obtained key
is no guarantee the API will answer: see the 403 heads-up below.

> **Heads-up — an empty 403.** `rest.arbeitsagentur.de` answers with **HTTP 403 (empty
> body)** for a wrong, stale or missing key and for a network its WAF refuses
> (datacenter/cloud/VPN IPs). The stale case is real: in 2026 the BA replaced the UUID
> `client_id` (still printed by the bundesAPI README and in releases of this CLI up to
> 0.1.0, which read the key from there) with the short `clientId` its web app uses, and
> the gateway refuses the UUID. If you get an empty 403 (exit code `3`), re-run
> `entgeltatlas obtain-key` and retry with what it prints (the hint on stderr names
> where the rejected key came from: `--api-key`, `ENTGELTATLAS_API_KEY` or a file
> by its path); if a freshly obtained key still gets the 403, your network is the
> likelier cause. The upstream's OAuth
> client-credentials flow is not needed. `codes` keeps working offline.

## Quickstart

```bash
entgeltatlas codes                              # dimension code tables (offline, no key)
entgeltatlas entgelte 84304                     # salary stats; omitted dimensions are left to the server
entgeltatlas entgelte 84304 -l 4 -r 1 -g 1      # Experte, Deutschland, all genders
entgeltatlas regionen                           # live region codes
# every row with its labels — check them rather than assuming .[0] is the slice you meant
entgeltatlas entgelte 84304 -l 4 -r 1 -g 1 -a 1 -b 1 --compact \
  | jq '.[] | {level: .performanceLevel.bezeichnung, region: .region.bezeichnung, entgelt}'
```

Each dimension flag takes one value; a repeated one (`-g 2 -g 3`) is a usage error, so
compare slices with one call each. In the library, `entgelte()` rejects any params key
other than `l`, `r`, `g`, `a`, `b` (the API would ignore it and answer the unfiltered
slice).

`entgelte <kldb>` takes the **numeric KldB-2010 code**, not an occupation name —
this API has **no name search**. Resolve a name to a code via the BERUFENET/DKZ
sibling APIs or the [KldB catalogue](https://www.klassifikationsserver.de/).

See **[Usage.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/Usage.md)** for the full command reference and
**[GLOSSARY.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/GLOSSARY.md)** for the dimensions, the KldB system, and how to
read censored/suppressed figures.

Data goes to stdout; errors, warnings and notes go to stderr. Each line on stderr is a
**log record**: a timestamp (UTC), a level (`ERROR`, `WARN`, `INFO`) and a topic, the
program and the area it comes from (`entgeltatlas.cli` for usage errors,
`entgeltatlas.api` for the API's answers (a malformed one included) and the 401/403 hint, `entgeltatlas.http` for
the connection, `entgeltatlas.config`, `entgeltatlas.obtain-key`, `entgeltatlas.output` for
a failed or cut-short write to stdout and an answer too deeply nested or too large to print). An error about an answer names the request
(`GET <url>: the answer is not valid JSON`). Text in an answer is never changed silently:
bytes that are not valid in its charset and half characters (lone surrogates) are replaced
with U+FFFD, so the output stays readable for `jq`, and a `WARN` record of
`entgeltatlas.api` says how many. By default it is
written log4j style; `--log-format jsonl` writes one JSON object per line instead. A
record is always one line: a line break, a control character or a bidi control in a
message (a server's text, a value you typed) is written as an escape (`\n`, `\u001b`,
`\u202e`), so it can neither split a record nor forge another one, nor steer the terminal;
a message longer than 4000 characters is cut and ends in `… (N more characters)`:

```text
2026-10-09T14:03:12.481Z WARN  [entgeltatlas.http] the API key is sent unencrypted to mirror.example (http:, not https:)
2026-10-09T14:03:12.902Z ERROR [entgeltatlas.api] HTTP 403 for GET https://rest.arbeitsagentur.de/infosysbub/entgeltatlas/pc/v1/entgelte/84304
```

```bash
entgeltatlas --log-format jsonl entgelte 84304 2>log.jsonl   # {"ts":"…","level":"ERROR","topic":"entgeltatlas.api","msg":"HTTP 403 …"}
```

## Library use

```ts
import { EntgeltatlasClient } from "@maschinenlesbar.org/entgeltatlas-cli";

const ea = new EntgeltatlasClient({ apiKey: process.env.ENTGELTATLAS_API_KEY });
// Pass every dimension for exactly one row: an omitted one comes back as one row per value.
const rows = await ea.entgelte("84304", { l: 4, r: 1, g: 1, a: 1, b: 1 });
// rows[0].entgelt is the MEDIAN gross monthly EUR — unless negative: then it is a marker
// (-1 suppressed, -2 above the contribution ceiling, -100 no figure), not an amount.
```

Errors are typed (`EntgeltatlasApiError`, `EntgeltatlasNetworkError`,
`EntgeltatlasValidationError`, `EntgeltatlasParseError`). A row of another slice than
the one requested — e.g. a `Deutschland` row for `r: 11`, as from a server that ignored
the filter, or a row of another occupation (`kldb`) — is an `EntgeltatlasSliceError` (an `EntgeltatlasParseError`; CLI exit 1),
never the answer. A custom `transport` (e.g. one
built on `fetch`) gets the same guarantees as the built-in one: the engine enforces
`timeoutMs` (passing an `AbortSignal` in `request.signal`) and `maxResponseBytes`, reads
`Headers` objects and any header case, accepts any byte-array body, and turns whatever
the transport throws or returns malformed into an `EntgeltatlasNetworkError`. A transport
must not follow redirects (`request.redirect` is `"manual"`): the engine follows them and
sends the key only to the base URL's origin.

## Read the numbers correctly

- `entgelt` is the **median** (not the mean), in **EUR gross per month**, full-time.
- **A negative figure is a marker, not an amount.** Recorded live, a suppressed slice
  (too few observations) comes back as `-1` (`besetzung` negative too), a quartile
  above the contribution ceiling as `-2`, and a slice without a figure as `-100` on all
  four figures (its meaning is not documented). `null` means the same: no figure. An empty
  array is no figure too, but it has several causes — a 4-digit code, region 2 Ost or 3 West,
  a level the 5-digit code contradicts, a branch crossed with gender or age, an unknown code —
  and the CLI names the ones it can recognise in a `WARN` record. Never report these as € or treat them as `0`; see [GLOSSARY.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/GLOSSARY.md).
- High earners are **censored** at the social-insurance ceiling
  (`region.beitragsBemessungsGrenze`), so the top can look artificially flat.

## Notes

- **The data is the BA's, not ours** — custom BA terms (attribution, no
  modification). See **[DATA_LICENSE.md](DATA_LICENSE.md)**. This is not an
  official API (community-reverse-engineered).
- **Code license:** AGPL-3.0-or-later **OR** commercial — see
  [LICENSING.md](LICENSING.md). External code contributions are not accepted
  ([CONTRIBUTING.md](CONTRIBUTING.md)); bug reports and forks are welcome.

## Claude Code skills

Three [Agent Skills](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/SKILLS.md) teach Claude Code to use this CLI for real questions:
look up what an occupation earns (**entgelt-lookup**), compare salaries by gender, region or
level (**entgelt-gap-analyzer**), and resolve the codes the API needs
(**entgelt-code-finder**). Install them from the maschinenlesbar.org marketplace:

```
/plugin marketplace add maschinenlesbar-org/plugins
/plugin install entgeltatlas@maschinenlesbar
```

See **[SKILLS.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/SKILLS.md)** for details.

## Development

```bash
npm install
npm run build      # tsc -b -> each workspace's dist/
npm test           # builds, then node --test on each workspace's dist/test
npm run typecheck
```

See [DEVELOPING.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/DEVELOPING.md) for architecture and API specifics. The MCP server: [MCP.md](https://github.com/maschinenlesbar-org/entgeltatlas-cli/blob/main/MCP.md).
