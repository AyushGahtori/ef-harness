/**
 * Arguments for `cmd.exe` that start a .cmd or .bat file. Spawn them with `windowsVerbatimArguments: true`: the line is
 * already quoted, and Node would escape the quotes again. `/s` strips exactly the outer pair, so a path with spaces
 * stays whole, and every value is inside quotes, so `&`, `|`, `<`, `>` and `^` in one never start a second command.
 */
export function batchCommandArgs(file: string, args: readonly string[]): string[] {
  const quote = (value: string): string => `"${value.replaceAll('"', '""')}"`;
  // A bare name ("codex") stays unquoted: quoted and found on the PATH, a batch file reads its own folder wrongly.
  const line = [/^[\w.-]+$/.test(file) ? file : quote(file), ...args.map(quote)].join(" ");
  return ["/d", "/s", "/c", `"${line}"`];
}
