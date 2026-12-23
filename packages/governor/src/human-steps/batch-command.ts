/**
 * Arguments for `cmd.exe` that start a .cmd or .bat file. Spawn them with `windowsVerbatimArguments: true`: the line is
 * already quoted, and Node would escape the quotes again. `/s` strips exactly the outer pair, so a path with spaces
 * stays whole, and every value is inside quotes, so `&`, `|`, `<`, `>` and `^` in one never start a second command.
 */
export function batchCommandArgs(file: string, args: readonly string[]): string[] {
  const line = [file, ...args].map((value) => `"${value.replaceAll('"', '""')}"`).join(" ");
  return ["/d", "/s", "/c", `"${line}"`];
}
