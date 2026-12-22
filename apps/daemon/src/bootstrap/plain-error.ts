/** D3: an error from the database that names no cause, said so you know what to do. Other messages pass unchanged. */
export function plainError(message: string): string {
  return /attempt to write a readonly database/i.test(message)
    ? "This project cannot be saved to right now: another EF window has it open. Close that window, then try again."
    : message;
}
