// Run the CLI and resolve to a process exit code. Kept separate from the bin
// shim so tests can call run() directly with injected deps and assert on the
// captured output and exit code without spawning a subprocess.

import { CommanderError, type Command } from "commander";
import { buildProgram, defaultDeps } from "./program.js";
import { logOf, type CliDeps } from "./io.js";
import { DEFAULT_LOG_FORMAT, LOG_PROGRAM, createLogger, logFormatFromArgv, type LogFormat, type Logger } from "./log.js";
import { API_KEY_ENV_VAR } from "./io.js";
import { CredentialsError, type CredentialPlace } from "./credentials.js";
import { COMMAND_NAMES, OutputError } from "./shared.js";
import {
  EntgeltatlasApiError,
  EntgeltatlasError,
  EntgeltatlasKeySourceError,
  EntgeltatlasNetworkError,
  EntgeltatlasParseError,
  EntgeltatlasValidationError,
  credentialsIn,
  echoedCredentialForms,
  redactCredentials,
  redactSecrets,
  quoteValue,
  typedUrlCredentials,
} from "@maschinenlesbar.org/entgeltatlas-client/internal/errors";
import { looksLikeApiKey } from "@maschinenlesbar.org/entgeltatlas-client/internal/obtain-key";

/**
 * Process exit codes. Distinct codes let scripts tell apart a usage error, an
 * auth/WAF rejection, a missing resource, a transport failure, and a catch-all.
 */
const EXIT = {
  /** Usage / parse / client-side validation error. */
  USAGE: 2,
  /** 401/403 — the request was rejected (bad key OR a WAF/IP block). */
  AUTH: 3,
  /** 404 — resource not found. */
  NOT_FOUND: 4,
  /** Network / transport failure (DNS, connection, timeout, size-cap). */
  NETWORK: 6,
  /** Any other error. */
  OTHER: 1,
} as const;

/**
 * Apply exitOverride + output redirection to every command in the tree.
 * commander does not propagate these to subcommands, so a parse error on a
 * subcommand would otherwise call process.exit() and bypass our error handling.
 */
function configureTree(command: Command, deps: CliDeps, state: { errorLogged: boolean } = { errorLogged: false }): void {
  command.exitOverride();
  rejectRepeatedOptions(command);
  command.configureOutput({
    writeOut: (str) => deps.io.out(str.replace(/\n$/, "")),
    writeErr: (str) => writeCommanderErr(command, deps, state, str),
    // The error message alone (help after an error goes through writeErr): escape it,
    // keeping the line break before commander's own "(Did you mean …?)" hint.
    outputError: (str, write) => write(escapeCommanderError(withoutStrayValues(str.replace(/\n$/, "")))),
  });
  for (const child of command.commands) configureTree(child, deps, state);
}

/**
 * The names (long and short) of the program's own options that require a value
 * (`--user-agent`). Only the program's: commander takes them out of argv wherever they
 * stand, before a subcommand sees the rest, so a subcommand's `--level` never swallows
 * a `--log-format` after it.
 */
function valueOptionsOf(program: Command): Set<string> {
  const names = new Set<string>();
  for (const option of program.options) {
    if (!option.required) continue;
    if (option.long !== undefined) names.add(option.long);
    if (option.short !== undefined) names.add(option.short);
  }
  return names;
}

/** `entgeltatlas config`: the command's name with its parents'. */
function commandPath(command: Command): string {
  const names: string[] = [];
  for (let c: Command | null = command; c !== null; c = c.parent) names.unshift(c.name());
  return names.join(" ");
}

/**
 * commander's stderr output as log records, one per line. Its `error: …` is an ERROR of
 * `cli`, with a following `(Did you mean …?)` line appended to that same record; the
 * help it shows after an error is one INFO record per non-blank line. A command group
 * run without its subcommand (or the program with global options only) makes commander
 * show the help as an error (exit 1, so 2 here) with no `error:` line: an ERROR record
 * "missing command: `entgeltatlas config <subcommand>`" comes first, so every failed run
 * has one.
 */
function writeCommanderErr(command: Command, deps: CliDeps, state: { errorLogged: boolean }, str: string): void {
  const log = logOf(deps);
  const text = str.replace(/\n$/, "");
  // The blank line commander writes between an error and the help it shows after.
  if (text.trim() === "") return;
  if (text.startsWith("error: ")) {
    state.errorLogged = true;
    log.error("cli", text.slice("error: ".length).replace(/\n(\(Did you mean .*\?\))$/, " $1"));
    return;
  }
  if (!state.errorLogged) {
    state.errorLogged = true;
    log.error("cli", `missing command: \`${commandPath(command)} <subcommand>\``);
  }
  for (const line of text.split("\n")) if (line.trim() !== "") log.info("cli", line.trimEnd());
}

/**
 * Commander's usage errors repeat what the user typed. Where that may be a key typed in
 * the wrong place — the stored key above all, which the run learns only when an action
 * reads the credentials file, after parsing, too late for the redaction — say what went
 * wrong without the value:
 *
 * - a rejected value of a numeric option (`--timeout <ms>`, `--max-retries <n>`,
 *   `-r, --region <code>`, …) or command argument (`entgelte <kldb>`) is shown only
 *   when it reads like a number, so a typo stays visible and a key does not;
 * - `too many arguments for 'x'. Expected 0 arguments but got 1: <values>.` loses the
 *   values;
 * - `unknown option '--x=<value>'` keeps the option name, not the value;
 * - `unknown command '<value>'` shows the value only when it reads like a command name
 *   (lower-case letters and hyphens), so a typo such as `regionn` still is.
 */
export function withoutStrayValues(message: string): string {
  const numberLike = /^[\s\d.,+\-eExX]{0,24}$/;
  return message
    .replace(/^(error: option '[^']*<(?:ms|n|code)>' argument )'([\s\S]*?)'( is invalid\.)/, (whole, head: string, value: string, tail: string) =>
      numberLike.test(value) ? whole : `${head}(not shown: not a number)${tail}`,
    )
    .replace(/^(error: command-argument value )'([\s\S]*?)'( is invalid for argument )/, (whole, head: string, value: string, tail: string) =>
      numberLike.test(value) ? whole : `${head}(not shown: not a number)${tail}`,
    )
    .replace(/^(error: too many arguments for '[^']*'\. Expected \d+ arguments? but got \d+): [\s\S]*?\.(\n|$)/, "$1.$2")
    .replace(/^(error: unknown option '-[^=']*=)[\s\S]*?'(\n|$)/, "$1…'$2")
    .replace(/^error: unknown command '([\s\S]*?)'(\n|$)/, (whole, value: string, end: string) =>
      /^[a-z][a-z-]{0,39}$/.test(value) ? whole : `error: unknown command (not shown: it is not a command name)${end}`,
    );
}

/**
 * Make a repeated single-value option a usage error (P10). Commander keeps the last
 * value of `-g 2 -g 3` without a word, so a user comparing Männer and Frauen in one
 * call silently gets one slice. Every option of `command` that takes a value counts its
 * occurrences (commander emits `option:<name>` once per occurrence, after its value
 * parser); the second one throws — naming the option, never the value.
 */
function rejectRepeatedOptions(command: Command): void {
  for (const option of command.options) {
    if (!(option.required || option.optional) || option.variadic) continue;
    let seen = 0;
    command.on(`option:${option.name()}`, () => {
      seen += 1;
      if (seen > 1) {
        throw new EntgeltatlasValidationError(
          `option '${option.flags}' was given more than once; it takes one value` +
            (["level", "region", "gender", "age", "branch"].includes(option.name())
              ? " (run one call per slice)."
              : "."),
        );
      }
    });
  }
}

/**
 * Escape the characters a terminal acts on in one commander error message: CR and LF
 * become `\r` and `\n` (as in every log record, see `escapeForRecord`), the other C0
 * controls (tab excepted), DEL, C1 and Unicode format characters (bidi overrides,
 * zero-width characters) `\uXXXX`. Commander repeats a rejected value raw (`option
 * '--user-agent <ua>' argument '<value>' is invalid`), and an ESC in it would clear the
 * screen or set the window title.
 */
export function escapeTerminalText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]|\p{Cf}/gu, (ch) =>
    ch === "\r"
      ? "\\r"
      : ch === "\n"
        ? "\\n"
        : Array.from({ length: ch.length }, (_, i) => `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""),
  );
}

/**
 * escapeTerminalText for one commander error message, except for the
 * `\n(Did you mean …?)` line commander appends after an unknown command or option:
 * that hint is built from this CLI's own names and can only end the message.
 */
export function escapeCommanderError(message: string): string {
  const hint = /\n\(Did you mean [^\n]*\?\)$/.exec(message);
  if (hint === null) return escapeTerminalText(message);
  return escapeTerminalText(message.slice(0, hint.index)) + hint[0];
}

/** The options whose value is a secret on its own (no `@` to anchor a redaction on). */
const SECRET_FLAGS = ["--api-key"];

/**
 * The options whose value is the base URL: a `user:password@host` given there without
 * its scheme is still a credential (anywhere else a bare `a:b@c` is not).
 */
const BASE_URL_FLAGS = ["--base-url"];

/** The values of the `flags` in `argv`, in both forms (`--flag value`, `--flag=value`). */
function flagValues(argv: readonly string[], flags: readonly string[]): string[] {
  const found: string[] = [];
  argv.forEach((token, i) => {
    const next = argv[i + 1];
    if (flags.includes(token) && next !== undefined) found.push(next);
    const eq = token.indexOf("=");
    if (eq > 0 && flags.includes(token.slice(0, eq))) found.push(token.slice(eq + 1));
  });
  return found;
}

/** The secrets of a run, and the two ways they are replaced. */
export interface Redaction {
  /** stdout text: the userinfo of every URL argument replaced (`***@`). */
  out(text: string): string;
  /** stderr text, a record's message: that, and every secret value replaced (`***`). */
  err(text: string): string;
  /**
   * Make `value` a secret of the run from now on (on stderr), like a flag or env value:
   * for a secret the run learns after argv, such as the key read from the credentials file.
   */
  addSecret(value: string): void;
}

/**
 * The secrets of the run in `argv` and `env`. Commander echoes a rejected value in its
 * usage errors (`option '--api-key <key>' argument '<the key>' is invalid`) and names
 * an unknown command or option as typed, so whatever path a secret takes to the
 * terminal it is replaced:
 *
 * - the userinfo of every URL argument and `--opt=value` value (as `credentialsIn`
 *   finds it, parseable or not: only a value with a scheme, or the `--base-url` value)
 *   becomes `***@`, on stdout and stderr;
 * - the value of `--api-key` (both forms), the `ENTGELTATLAS_API_KEY` value and any
 *   argument shaped like a UUID key (`looksLikeApiKey`: a key typed without
 *   `--api-key`) become `***` on stderr. Not on stdout: `obtain-key` prints the key
 *   there, and it may well be the one already in `ENTGELTATLAS_API_KEY`.
 *
 * Each secret is matched as given, trimmed, terminal-escaped (commander's messages are
 * escaped first, see escapeTerminalText) and JSON-escaped. A pattern alone can't
 * delimit a password with spaces, quotes, `#`, `?` or `/`; the exact strings can.
 * Without secrets the text passes through unchanged.
 */
export function redactionFor(argv: readonly string[], env: Record<string, string | undefined>): Redaction {
  // An `--option=value` token is echoed as its value alone.
  const values = argv.map((token) =>
    token.startsWith("-") && token.includes("=") ? token.slice(token.indexOf("=") + 1) : token,
  );
  const envKey = env[API_KEY_ENV_VAR] ?? "";
  // As given, as commander's echo (escapeTerminalText) and a refusal (quoteValue) show it, and JSON-escaped.
  const forms = (value: string): string[] => [
    value,
    escapeTerminalText(value),
    JSON.stringify(value).slice(1, -1),
    quoteValue(value, Number.MAX_SAFE_INTEGER).slice(1, -1),
  ];
  const userinfo = new Set<string>();
  const echoed = new Set<string>();
  const passwords = new Set<string>();
  // A base URL typed without its scheme is read as if it had one.
  // Read as a URL however its scheme is typed: missing, special without "//", or mistyped
  // (`http//u:pw@h`, the colon left out): typedUrlCredentials.
  const baseUrls = flagValues(argv, BASE_URL_FLAGS);
  for (const found of [...[...values.flatMap(urlsWithin), envKey].map(credentialsIn), ...baseUrls.map(typedUrlCredentials)]) {
    for (const secret of found) {
      for (const form of forms(secret)) userinfo.add(form);
      // As a request URL in an error record carries it: percent-encoded, with its "@".
      echoed.add(encodeURIComponent(`${secret}@`));
      // What a server echoes back: the Basic value and the decoded user:password on
      // stdout and stderr, the password alone (it may well occur in the data) on stderr.
      const [basic, pair, password] = echoedCredentialForms(secret);
      if (basic !== undefined) echoed.add(basic);
      if (pair !== undefined) for (const form of forms(pair)) echoed.add(form);
      if (password !== undefined) passwords.add(password);
    }
  }
  const keys = new Set<string>();
  const addKey = (value: string | undefined): void => {
    if (value === undefined) return;
    for (const trimmed of [value, value.trim()]) for (const form of forms(trimmed)) keys.add(form);
  };
  addKey(envKey);
  for (const password of passwords) addKey(password);
  // A command name after --api-key is a missing key, not a secret (parseApiKey says so):
  // redacted, it turned the command in the help into ***.
  for (const value of flagValues(argv, SECRET_FLAGS)) if (!(COMMAND_NAMES as readonly string[]).includes(value)) addKey(value);
  for (const value of values) if (looksLikeApiKey(value)) addKey(value);
  const urlList = [...userinfo];
  // Longest first, so a key is never left half-replaced by one of its own substrings.
  const sortedKeys = (): string[] => [...keys].sort((a, b) => b.length - a.length);
  let keyList = sortedKeys();
  const echoedList = [...echoed].sort((a, b) => b.length - a.length);
  const out = (text: string): string => redactSecrets(redactCredentials(text, urlList), echoedList);
  return {
    out,
    err: (text) => redactSecrets(out(text), keyList),
    addSecret: (value) => {
      addKey(value);
      keyList = sortedKeys();
    },
  };
}

/** The most URLs `urlsWithin` reads inside one argument, after the one it may start with. */
const MAX_URLS_WITHIN = 64;

/** A character a URL scheme may hold after its first letter. */
const SCHEME_CHAR = /[A-Za-z0-9+.-]/;

/**
 * `value` and the rest of it from each place a URL starts inside it (`<scheme>://`, the scheme
 * starting with a letter), for `credentialsIn`, which reads a URL at the start of its input only.
 * A refusal quotes a value whole, so a URL after a control character, inside a phrase (a
 * User-Agent the server echoes) or after a dash reached the messages that quote the value with
 * its password. Each `://` is found with indexOf and its scheme by walking back, never by a
 * pattern retried at every position (quadratic in a long argument); at most MAX_URLS_WITHIN are
 * read from one argument, since each is parsed whole.
 */
function urlsWithin(value: string): string[] {
  const found = [value];
  for (let at = value.indexOf("://"); at !== -1 && found.length <= MAX_URLS_WITHIN; at = value.indexOf("://", at + 3)) {
    let start = at;
    while (start > 0 && SCHEME_CHAR.test(value[start - 1] as string)) start--;
    while (start < at && !/[A-Za-z]/.test(value[start] as string)) start++;
    if (start > 0 && start < at) found.push(value.slice(start));
  }
  return found;
}

/**
 * `deps` that keep the secrets of this run (`redactionFor`) out of everything they
 * print: `io.out` is redacted, and the log (`deps.log`) replaces them in each record's
 * message before formatting it, then writes to the raw `io.err`, so the frame is never
 * touched. `io.err` itself is redacted too, for anything that writes to stderr without
 * the log.
 */
export function withRedactedOutput(deps: CliDeps, argv: readonly string[]): CliDeps {
  const redaction = redactionFor(argv, deps.env ?? process.env);
  const { out, err } = deps.io;
  return {
    ...deps,
    io: { ...deps.io, out: (text) => out(redaction.out(text)), outRaw: deps.io.outRaw ?? out, err: (text) => err(redaction.err(text)) },
    addSecret: redaction.addSecret,
    log: createLogger({
      format: logFormatFromArgv(argv),
      write: err,
      redact: redaction.err,
      ...(deps.now === undefined ? {} : { now: deps.now }),
    }),
  };
}

/**
 * The words every rejected-key hint ends with: an empty 403 is ambiguous, and the BA
 * changed the key in 2026.
 */
const EMPTY_403_CAUSES =
  "An empty 403 looks the same for a wrong key, a stale one and a refused network (WAF/IP block). " +
  "The BA changed the key in 2026: the UUID client_id the bundesAPI README still " +
  "publishes is refused, and `obtain-key` reads the current one from the BA web app. " +
  "See the README's 403 heads-up.";

/**
 * The 401/403 hint when a key was sent: it names where that key came from — the
 * credentials file (its path), `ENTGELTATLAS_API_KEY` or `--api-key` — so the user
 * checks the key that was actually sent, not one of three candidates.
 */
function rejectedKeyHint(status: number, place: CredentialPlace): string {
  const rejected = `the API rejected the request (${status})`;
  if (place.kind === "file" || place.kind === "helper") {
    return (
      `${rejected} with the API key stored in ${place.where}. Check it against \`entgeltatlas obtain-key\`: ` +
      "`entgeltatlas obtain-key --save` stores the current one " +
      `(--api-key and ${API_KEY_ENV_VAR} take precedence over the file). ${EMPTY_403_CAUSES}`
    );
  }
  const from = place.kind === "env" ? `the ${place.where} env var` : place.where;
  return `${rejected} with the key from ${from}. Check it against \`entgeltatlas obtain-key\`. ${EMPTY_403_CAUSES}`;
}

/** The 401/403 hint when no key was sent. */
function noKeyHint(status: number): string {
  return (
    `the API rejected the request (${status}) and no X-API-Key was sent. ` +
    `Pass --api-key, set ${API_KEY_ENV_VAR}, or store it with \`entgeltatlas config set api-key\` ` +
    "(`entgeltatlas obtain-key` prints the published key)."
  );
}

/**
 * The log for what happens outside `run()`, in the bin shim: a stdout write error
 * (`handleOutputErrors`), Node's process warnings and a rejected `run()`. Its format is
 * the one argv asks for (`logFormatFromArgv`, knowing which of the program's options take a value, as
 * `run()` reads it), and it replaces the secrets of argv and `env` like the run's own
 * log; it writes to the raw stderr.
 */
export function processLogger(argv: readonly string[], env: Record<string, string | undefined> = process.env): Logger {
  return createLogger({
    format: logFormatFromArgv(argv, valueOptionsOf(buildProgram({ ...defaultDeps, env }))),
    write: (line) => process.stderr.write(line + "\n"),
    redact: redactionFor(argv, env).err,
  });
}

/**
 * The log area of an `EntgeltatlasError` that is neither an API error, a network error
 * nor a usage error: a malformed answer (`api`: bad JSON, the wrong shape, another slice
 * than the one requested, an unknown charset — the API's answer as much as an error
 * status is), an answer that can't be printed (`output`: nested too deeply, too large),
 * else `cli`.
 */
function areaOf(err: EntgeltatlasError): string {
  if (err instanceof EntgeltatlasParseError) return "api";
  if (err instanceof OutputError) return "output";
  if (err instanceof CredentialsError) return "config";
  return "cli";
}

export async function run(argv: string[], deps: CliDeps = defaultDeps): Promise<number> {
  // In the container image the entrypoint is the program, so `docker run <image> entgelte 84304`;
  // people copy the npm form and type `docker run <image> entgeltatlas entgelte 84304`. A leading
  // program name is dropped, so both work (no command is named like the program).
  if (argv[0] === LOG_PROGRAM) argv = argv.slice(1);
  // The log replaces the secrets of the run in every message, in either format.
  deps = withRedactedOutput(deps, argv);
  const program = buildProgram(deps);
  configureTree(program, deps);
  // For the records of a parse error: the scan of argv, now knowing which of the program's
  // options take a value, as commander reads them.
  if (deps.log !== undefined) deps.log.format = logFormatFromArgv(argv, valueOptionsOf(program));
  // One source for the format once commander has parsed argv: its value, not the scan
  // of argv (an option's value can look like --log-format; `--` ends the scan, not
  // commander's parse of a value). Ancestors' hooks run first, so this precedes every
  // other preAction check.
  const log = deps.log;
  program.hook("preAction", (_program, actionCommand) => {
    const format = (actionCommand.optsWithGlobals() as { logFormat?: LogFormat }).logFormat;
    if (log !== undefined) log.format = format ?? DEFAULT_LOG_FORMAT;
  });

  // A bare invocation (no command) is a help request, not an error: print help
  // to stdout and exit 0, matching `--help`.
  if (argv.length === 0) {
    deps.io.out(program.helpInformation().replace(/\n$/, ""));
    return 0;
  }

  try {
    await program.parseAsync(argv, { from: "user" });
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) {
      // Help/version requests exit 0; every genuine usage/parse error maps to a
      // single USAGE code (commander's own exitCode is 1, indistinguishable from
      // the catch-all).
      return err.exitCode === 0 ? 0 : EXIT.USAGE;
    }
    const log = logOf(deps);
    // Client-side validation (e.g. a malformed KldB code) — a usage error.
    if (err instanceof EntgeltatlasValidationError) {
      log.error("cli", err.message);
      return EXIT.USAGE;
    }
    // obtain-key could not read the published key: a 404 is "not found", but a
    // 401/403 from the key source says nothing about an API key (so not exit 3).
    if (err instanceof EntgeltatlasKeySourceError) {
      log.error("obtain-key", err.message);
      return err.status === 404 ? EXIT.NOT_FOUND : EXIT.OTHER;
    }
    if (err instanceof EntgeltatlasApiError) {
      log.error("api", err.message);
      if (err.status === 404) return EXIT.NOT_FOUND;
      if (err.status === 401 || err.status === 403) {
        // A redirect to another origin (an http: base URL answered with https: is the
        // usual case) dropped the key: the message says so and what to do, and the
        // key itself is fine, so no key hint.
        if (err.credentialsDropped !== undefined) return EXIT.AUTH;
        // An empty-body 403 is ambiguous: the rest.arbeitsagentur.de gateway sends the
        // same text/plain 403 for a wrong, stale or missing X-API-Key and for a refused
        // network (WAF). The stale case is real: in 2026 the BA replaced the UUID
        // client_id the bundesAPI README still publishes, and the gateway refuses it
        // (investigated 2026-10-06). Say which key situation applies — no key, or
        // the source of the one sent — and name every cause without ruling one out.
        log.info("api", deps.keyPlace !== undefined ? rejectedKeyHint(err.status, deps.keyPlace) : noKeyHint(err.status));
        return EXIT.AUTH;
      }
      return EXIT.OTHER;
    }
    if (err instanceof EntgeltatlasNetworkError) {
      log.error("http", err.message);
      if (/maxResponseBytes/.test(err.message)) {
        log.info(
          "http",
          "the response exceeded the size cap. Raise it with --max-response-bytes <n> (0 = unlimited).",
        );
      }
      return EXIT.NETWORK;
    }
    if (err instanceof EntgeltatlasError) {
      log.error(areaOf(err), err.message);
      return EXIT.OTHER;
    }
    log.error("cli", `Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.OTHER;
  }
}
