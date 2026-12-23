/** D3: an error from the database that names no cause, said so you know what to do. Other messages pass unchanged. */
export function plainError(message: string): string {
  return /attempt to write a readonly database/i.test(message)
    ? "This project cannot be saved to right now: another EF window has it open, or its file is read-only. Close the other window, or remove the read-only setting, then try again."
    : message;
}

/** A rejected request as one sentence, not the checker's list of objects. */
export function plainZodError(issues: readonly { readonly path: readonly (string | number)[]; readonly message: string }[]): string {
  const said = issues.map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`));
  return `EF could not read that request. ${[...new Set(said)].join("; ")}`;
}
