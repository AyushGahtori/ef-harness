---
task_id: "Task-240"
branch: "task/240-opencode-plugin-bridge"
base_commit: "4e298bb9d32ea8d6831e5313c3f798319ea7411a"
owned_paths:
  - "packages/ipc/src/transport/json-rpc.ts"
  - "packages/ipc/src/transport/named-pipe-client.ts"
  - "packages/ipc/src/transport/named-pipe-server.ts"
  - "packages/ipc/src/transport/index.ts"
  - "packages/ipc/tests/transport/hello-shapes.test.ts"
  - "apps/opencode-plugin/**"
status: "in_progress"
commit_only_never_merged: true
---

# Task 240 handoff (WIP): Fusion Phase 1 plugin bridge

## Done

- NamedPipeClient fix (S1 finding): `readHelloResult` accepts harnessd's string-list `capabilities` (new `features`, `pid`),
  the client emits `notification` and `events` for `events.batch` pushes, and `request(method, params, opId)` also puts
  `op_id` into params (harnessd reads it there). New `readNotification`. Quick tests: ipc `hello-shapes` + `named-pipe` pass (12/12).

## Not started

- `apps/opencode-plugin` package (server part per plan section 7), live tests against stock OpenCode v2.4.5 and real harnessd.
- Live test against the real daemon for the client fix (`pipe-client.live.test.ts`).

## Next steps

1. Scaffold apps/opencode-plugin (package.json and tsconfig.json are harmony-frozen paths: request wiring here).
2. harnessd/launch.ts + client.ts (use fixed NamedPipeClient), project-map, brain-model, question-bridge, progress, commands.
3. Needs Ayush: approval to download official opencode-windows-x64.zip v2.4.5 (sha256 81c16317...04c20) into scratch.
