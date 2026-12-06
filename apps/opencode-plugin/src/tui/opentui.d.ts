/**
 * The two opentui Solid calls the TUI part uses. OpenCode's terminal provides `@opentui/solid` at runtime (the bundle
 * keeps it external); it is not a devDependency because `@opentui/core` requires Node >= 26.4, and this workspace
 * installs with `engine-strict` on Node 22.
 */
declare module "@opentui/solid" {
  /** Creates an opentui element, such as `text`. */
  export function createElement(tag: string): object;
  /** Renders `value` into `parent` and keeps it current. */
  export function insert(parent: object, value: () => string): void;
}
