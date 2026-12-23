# Real-Model Proof Progress

## Status
- Branch: `feat/real-model-proof` in `C:\Users\Ayush\Desktop\ef-wt\real-model-proof`
- Initial `pnpm build`: PASSED (exit 0)
- Step 1 (`tools/real-model/relay.ts` and `tools/real-model/run.ts`): completed, smoke-tested (daemon + relay + DPAPI vault + custom loopback provider + clean shutdown verified), committed.
- Step 3 Run A (to-do list app): starting next.
- Step 3 Run B (bakery shop app): pending
- Step 3 Run C (follow-up edits on A): pending
- Step 4 fixes & re-runs: pending
- Final report (`docs/handoff/real-model-report.md`) & `docs/handoff/real-model-DONE.md`: pending

## Design notes
- `tools/real-model/relay.ts` serves an OpenAI-compatible Chat Completions API on `127.0.0.1` (`/v1/chat/completions`, `/v1/models`, `/status`, `/health`).
- Immediately flushes `text/event-stream` headers and emits `: keepalive` comments every 5 s while waiting for `answers/NNN.json`, resetting `worker-loop`'s `IDLE_TIMEOUT_MS` and satisfying `HEADER_TIMEOUT_MS` without changing product defaults.
- `tools/real-model/run.ts` boots the real EF daemon on a temporary `EF_HARNESS_PROFILE` and temporary `EF_HARNESS_PIPE`, seeds a `custom` provider connection pointing to `http://127.0.0.1:<port>/v1` (with `EF_HARNESS_CHAT_BASE_URL` also set to the relay and `openCodeBinaryPath` disabled so EF's native `worker-loop` runs), sets `planningParallelism: 1` and `maxAgents: 1` for sequential answering and 16 GB laptop safety, and exposes non-blocking user commands (`send`, `answer`, `accept-recommended`, `plan`, `start-build`, `status`, `rpc`, `stop`).

## Questions for the lead
- None yet. Using the `custom` OpenAI-compatible loopback provider path (rather than the OpenCode host text bridge) so EF exercises real SSE streaming, real native tool calling, real usage receipts, and real provider relay behavior end-to-end.
