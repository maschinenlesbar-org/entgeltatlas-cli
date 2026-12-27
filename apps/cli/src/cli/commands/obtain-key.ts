import type { Command } from "commander";
import { storeCredential, storeOf } from "../credentials.js";
import { logOf, type CliDeps } from "../io.js";
import { API_KEY_ENV_VAR, KEY_SOURCE_URL, obtainKey, shellQuoteSingle } from "@maschinenlesbar.org/entgeltatlas-client/internal/obtain-key";
import { EntgeltatlasValidationError } from "@maschinenlesbar.org/entgeltatlas-client/internal/errors";
import type { GlobalOptions } from "../shared.js";

/**
 * `obtain-key` — fetch the public X-API-Key and print it (or, with `--save`, store it in the
 * credentials file and print only where it went).
 *
 * Deliberately does NOT build a client: it must work before a key exists, which
 * is the whole point. stdout carries only the key (so `$(...)` composes), while
 * the provenance note goes to stderr.
 */
export function registerObtainKeyCommands(program: Command, deps: CliDeps): void {
  program
    .command("obtain-key")
    .description(
      "Obtain the public X-API-Key this API requires and print it. The key is " +
        "published by the Bundesagentur für Arbeit and is not a secret; none is " +
        "bundled with this package, so it is read from the source at run time.",
    )
    .option("--export", `print "export ${API_KEY_ENV_VAR}=<key>" for use with eval`)
    .option("--save", "store the key in the credentials file (as `entgeltatlas config set api-key` does) instead of printing it")
    .action(async (...args: unknown[]) => {
      const command = args[args.length - 1] as Command;
      const global = command.optsWithGlobals() as GlobalOptions;
      const opts = command.opts();
      if (opts["save"] === true) {
        if (opts["export"] === true) throw new EntgeltatlasValidationError("--save stores the key instead of printing it, so it cannot be combined with --export.");
        // Before any request: a run without a credentials file has nowhere to put the key.
        storeOf(deps);
      }
      const { key, sourceUrl } = await obtainKey({
        ...(deps.transport !== undefined ? { transport: deps.transport } : {}),
        ...(global.timeout !== undefined ? { timeoutMs: global.timeout } : {}),
        ...(global.maxRetries !== undefined ? { maxRetries: global.maxRetries } : {}),
        ...(global.maxResponseBytes !== undefined ? { maxResponseBytes: global.maxResponseBytes } : {}),
        ...(global.userAgent !== undefined ? { userAgent: global.userAgent } : {}),
      });
      // The key is not checked against the API (an empty 403 cannot tell a dead key
      // from a refused network), so say so rather than imply it works.
      logOf(deps).info(
        "obtain-key",
        `Obtained the public key from ${sourceUrl} (not checked against the API; ` +
          "if the API answers an empty 403, see the README's 403 heads-up).",
      );
      if (opts["save"] === true) return storeCredential(deps, "api-key", key);
      deps.io.out(
        opts["export"] ? `export ${API_KEY_ENV_VAR}=${shellQuoteSingle(key)}` : key,
      );
    });
}

export { KEY_SOURCE_URL };
