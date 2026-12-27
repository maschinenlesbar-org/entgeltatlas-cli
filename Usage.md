# Usage

`entgeltatlas <command> [options]`. Every command prints JSON (pretty by default,
single-line with `--compact`). The API needs an `X-API-Key` — see
[README](README.md) — except `codes`, which is offline.

## Global options

| Flag | Meaning |
|---|---|
| `--api-key <key>` | X-API-Key (else `ENTGELTATLAS_API_KEY` or the file `ENTGELTATLAS_API_KEY_FILE` names, else the key stored with `entgeltatlas config set api-key`); a blank value is a usage error, not "no key"; an error never repeats the key |
| `--base-url <url>` | API base (default `https://rest.arbeitsagentur.de`); `http:`/`https:` only, a path prefix is fine, a query (`?`), fragment (`#`), a backslash, surrounding whitespace, a scheme not followed by exactly `//` and the host (`http:host`, `http:///host`) or a `%` in the password that isn't an escape (write `%25`) is a usage error. Requests go to the URL as a URL parser reads it (host lower-cased, a default port dropped). A `user:password@` part is sent as Basic auth but shown as `***@` in everything the CLI prints, usage errors included. The key and the userinfo go to the base URL's origin only: a redirect to another host, port or scheme (http→https included) drops them, and a 401/403 then says so. A plain `http:` base URL other than loopback gets one warning on stderr per run, a `WARN` record of `entgeltatlas.http` (`… unencrypted to <host> (http:, not https:)`), naming the API key or the base URL's credentials when they travel (never their value) |
| `--timeout <ms>` · `--max-response-bytes <n>` | time limit for a whole request (default 30 s, `0` = none) · cap on a response body (default 100 MiB, `0` = none); running out of either ends in `GET <url> failed: <reason>` (exit 6) |
| `--max-retries <n>` | retries for a transient 429/503 or a reset connection, `0`–`10` (default 2); each waits 200 ms × attempt, or the server's `Retry-After` (seconds or HTTP-date) when that is longer — never less, so `Retry-After: 0` can't cause a burst. A `Retry-After` above 30 s is not retried: the error names the requested wait and says to try again later. Each retry logs one WARN record of `entgeltatlas.http` before it waits (`HTTP 503 from host: retry 1 of 3 in 2 s`); a reset that outlasts them ends in `GET <url> failed: socket hang up (after 2 retries)` |
| `--user-agent <ua>` | User-Agent header |
| `--compact` | single-line JSON; prints nesting too deep to pretty-print (which is a clean error suggesting `--compact`) |
| `--log-format <format>` | How errors, warnings and notes are written to stderr: `text` (default; log4j style, `2026-10-09T14:03:12.481Z WARN  [entgeltatlas.http] …`) or `jsonl` (one JSON object per line: `ts`, `level`, `topic`, `msg`). stdout is not affected |

`--api-key` and `--user-agent` (and `ENTGELTATLAS_API_KEY`) must be sendable as an HTTP
header: a blank value, a control character (CR/LF, DEL; for `--user-agent` a tab is fine) or a
character above U+00FF is a usage error (exit 2) before any request, and so is whitespace inside
the key (a tab or space from a paste: a key is one token). A command name in place of the key
(`--api-key $EMPTY entgelte 84304` with an empty variable) is a usage error that says the key is
missing. The key, from the flag or the env var,
is trimmed first, as the library does, so a trailing CR/LF from a key file is dropped
rather than rejected. A rejected value is never echoed raw: the key is shown as `***`,
and control characters in any echoed value as `\uXXXX` (`\n` for a line break). A
rejected numeric value (the KldB code, a dimension code, `--timeout`, …) is shown only
when it reads like a number, an unknown command only when it reads like a command name,
and surplus arguments not at all, so a key typed in the wrong place — a stored one too —
is not repeated.

## config — the key in a credentials file

```bash
entgeltatlas config set api-key                         # typed at a prompt, without echo
entgeltatlas obtain-key --save                          # or the published key
entgeltatlas config set api-key --helper '<command>'    # or a command that prints it (a password manager's)
entgeltatlas config get api-key [--reveal]
entgeltatlas config list
entgeltatlas config unset api-key
```

Precedence is *command line > environment variable or its `_FILE` > `$CREDENTIALS_DIRECTORY` > credentials file > none*:
`ENTGELTATLAS_API_KEY_FILE` names a file that holds the key (Docker's and Kubernetes' secrets), and a
systemd service gets it with `LoadCredential=api-key:<path>`. Setting a variable and its `_FILE` is a
usage error. `config`
keeps the key in `$XDG_CONFIG_HOME/entgeltatlas/credentials` (else
`~/.config/entgeltatlas/credentials`), mode 0600, written atomically. `config set` reads
the value from a prompt without echo or from stdin (at most 64 KiB), never from the command line (an
extra argument, or a key given with `--api-key`, is a usage error, exit 2, and is not repeated; so is a mistyped name or a
surplus argument to any `config` command — the error names the valid names, never what
was typed); a blank value, or one with
whitespace or a character no header can carry, is refused (exit 2). `config get` shows it
masked (`abcd…wxyz`; `****` below 20 characters, so for the published key; `--reveal`
prints it whole); `config list` prints the masked values on stdout and
the file's path on stderr; `config unset` removes it. A missing name, a link, another
user's file or one others can read (`chmod 600` fixes it) exits 1, and so does a
hand-edited value `config set` would refuse (naming the file; `config get` and `config
list` refuse it too, so `config get api-key` exits 0 only for a usable key) — and the file is read
only when no earlier source gave a key, so a problem with it never stops
such a run.

## entgelte — salary statistics

```bash
entgeltatlas entgelte <kldb> [-l <n>] [-r <n>] [-g <n>] [-a <n>] [-b <n>]
```

`<kldb>` is the **numeric KldB-2010 code** (3–5 digits, e.g. `84304`) — not an
occupation name. It is sent trimmed (`" 84304 "` asks for `84304`); a code with an invisible
or control character in it (a zero-width space, a soft hyphen) is refused, the character
shown escaped (`"843\u200b04"`). Use 3 digits (the group, one row per level) or 5 (the occupation, its fifth digit
the level): every 4-digit code tried answered no rows, and the CLI then adds a `WARN` record of
`entgeltatlas.api` naming the 3- and 5-digit forms (stdout keeps the `[]`, the exit code 0). Each dimension flag narrows the slice. Code `1` is `Gesamt` only
for `-g`, `-a` and `-b`; for `-l` it is Helfer and for `-r` Deutschland. An
omitted flag sends no parameter, and the API answers one row per value of that
dimension (all four age bands for an omitted `-a`; recorded live on 2026-10-06), so pass
the dimensions you mean. Every row is checked against the flags given: if the API
answers another slice (a `Deutschland` row for `-r 11`, a row of another occupation), nothing is printed and the exit
code is `1` ("GET <url>: the API answered another slice than the one requested"). Run
`entgeltatlas codes` to see all the numbers.

| Flag | Dimension | Values |
|---|---|---|
| `-l, --level <n>` | Anforderungsniveau | 1 Helfer · 2 Fachkraft · 3 Spezialist · 4 Experte |
| `-r, --region <n>` | Region | 1 Deutschland … 30 (irregular; see `codes`/`regionen`); 2 Ost and 3 West never answer rows |
| `-g, --gender <n>` | Geschlecht | 1 Gesamt · 2 Männer · 3 Frauen |
| `-a, --age <n>` | Alter | 1 Gesamt · 2 <25 · 3 25–<55 · 4 ≥55 |
| `-b, --branch <n>` | Branche | 1 Gesamt … 11 |

A code outside these tables (the ones `codes` prints) is a usage error (exit 2) before
any request: what the API does with an unknown code is not live-verified, and if it
ignored the parameter you would silently get the unfiltered slice. Each flag takes one
value: giving one twice (`-g 2 -g 3`) is a usage error too — run one call per slice.

**An empty array has several causes** (see GLOSSARY.md), none of them a figure: a 4-digit code,
`-r 2`/`-r 3` (below), a level that contradicts a 5-digit code's fifth digit (`84304 -l 2`), a
branch other than 1 with a gender or age other than 1 (the API answers a branch only for gender
and age Gesamt), and a code that doesn't exist (`99999`, no note). For each but the last the CLI
adds a `WARN` record of `entgeltatlas.api` naming the cause; stdout keeps the `[]`, exit code 0.

**Ost (`-r 2`) and West (`-r 3`) answer no rows.** The API lists them (`regionen`, `codes`),
but every request for them answered `[]` (84304, 434 and 71402, 2026-10-21), and an answer for
all regions leaves both out. The CLI then adds a `WARN` record of `entgeltatlas.api` saying
so (stdout keeps the `[]`, exit code 0): it is not a suppressed figure. For East vs West,
compare Länder (4–19) or cities (20–30).

```bash
entgeltatlas entgelte 84304 -l 4 -r 11 -g 2      # Experte, Baden-Württemberg, Männer
```

Returns a JSON **array** of observations, each with `entgelt` (median),
`entgeltQ25`/`entgeltQ75` (quartiles), `besetzung` (headcount), and the labelled
dimensions. **A negative figure is a marker, not an amount** — **never `0`** or €: `-1` on the
three figures (with a negative `besetzung`, `-42` or `-3`) is a suppressed slice (too few
observations), `-2` (on a quartile, once on the median) a value above the contribution ceiling,
and `-100` on all four figures (the Helfer row of 434, a branch of 84304) a slice without a
figure whose meaning the API does not document. An empty array is no figure either; see
above for its causes. See GLOSSARY.md.

## Reference lists (live)

```bash
entgeltatlas regionen       # region codes (r)
entgeltatlas geschlechter   # gender codes (g)
entgeltatlas alter          # age-band codes (a)
entgeltatlas branchen       # branch codes (b)
```

Each returns an array of `{ id, bezeichnung }`. These are not in the official
spec — if one is unavailable, use `codes` instead.

## codes — offline dimension tables

```bash
entgeltatlas codes          # all of l/r/g/a/b, no API key, no network
```

Prints the static code tables (including `l`, which has no live endpoint). Use it
to look up the numbers for the `entgelte` flags.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | success (help/version/bare invocation included) |
| `1` | other API or parse error (incl. a 2xx answer without the documented shape — not an array of salary rows or of `{id, bezeichnung}` codes, an empty reference list — or an empty body) |
| `2` | usage error (bad KldB code, bad flag) |
| `3` | 401/403 — no key sent, a wrong or stale key (re-run `obtain-key`), **or** a WAF/IP block (see README) |
| `4` | 404 — not found |
| `6` | network/transport failure (timeout, size cap) |

A reader that stops early (`| head`, `| jq` exiting on the first match) ends the run
quietly with `0`. If stderr's reader goes away, a failed run still exits with its own code.

`obtain-key` talks only to the key source (the BA's Entgeltatlas web app,
`https://web.arbeitsagentur.de/entgeltatlas/`), never to the API:
it exits `4` when the source answers 404, `6` on a network failure, and `1` for any
other failure (another status, no key stated, conflicting keys) — never `3`. Library
users get an `EntgeltatlasKeySourceError` (an `EntgeltatlasApiError` with `status`/`url`).

## Gotchas

- **No name search** — you must supply the numeric KldB code. Resolve names via
  the BERUFENET/DKZ sibling APIs or the KldB catalogue.
- **`entgelt` is a median, in EUR/month gross**, censored at the social-insurance
  ceiling — see [GLOSSARY.md](GLOSSARY.md).
- **Region numbering is irregular** (Bund/Ost/West + 16 states + 11 cities), not
  1..16 — check `codes`/`regionen`.
- **An empty 403 is ambiguous** — a wrong or stale key and a WAF block of your network
  look the same. The BA changed the key in 2026: the UUID `client_id` the bundesAPI
  README still prints is refused. Re-run `entgeltatlas obtain-key`; see the README's
  403 heads-up.
