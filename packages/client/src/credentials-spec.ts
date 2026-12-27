// What credentials.ts (the kit) needs to know about this API: its credentials, their variables and
// flags, and the names messages use. Per repository.

import { apiKeyProblem } from "./validate.js";
import type { CredentialSpec } from "./credentials.js";

export { EntgeltatlasError as ClientError, EntgeltatlasValidationError as UsageError } from "./errors.js";

/** The CLI's command, as messages name it (`entgeltatlas config set …`), in the MCP server too. */
export const PROGRAM = "entgeltatlas";

/** The directory of the credentials file, below $XDG_CONFIG_HOME or ~/.config. */
export const CONFIG_DIR_NAME = "entgeltatlas";

/** What the credentials are, in the middle of a sentence. */
export const SUBJECT = "the Entgeltatlas API key";

/** An example of piping a value into `config set`, for its help. */
export const PIPE_EXAMPLE = "entgeltatlas obtain-key | entgeltatlas config set api-key";

/** `--api-key` takes the key itself: it is public, the same for everybody (`entgeltatlas obtain-key`). */
export const CREDENTIALS: readonly CredentialSpec[] = [
  { name: "api-key", env: "ENTGELTATLAS_API_KEY", flag: "--api-key", argv: "value", kind: "key", problem: apiKeyProblem },
];
