// Test helper: a STAND-IN for Google's `agy`, not the real one. It is a small program put first on PATH that speaks the
// protocol of agy's print mode, and asks this test process what to say. The answers are the scripted model's.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { goodAnswer } from "./good-model.js";

/** Seen from the real program: a resumed conversation, the answer twice under --json-schema, running totals, and a finished turn with no words. */
const PROGRAM = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), http = require('http');
const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('1.6.7'); process.exit(0); }
if (argv[0] === 'models') { console.log('gemini-4-hydrogen-high'); process.exit(0); }
if (argv[0] === 'usage') process.exit(0);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const body = JSON.stringify({ argv, cwd: process.cwd(), said: JSON.parse(stdin).message.content });
  const request = http.request(process.env.AGY_STANDIN, { method: 'POST' }, (response) => {
    let text = '';
    response.on('data', (c) => (text += c));
    response.on('end', () => say(JSON.parse(text)));
  });
  request.end(body);
});
function say(turn) {
  const id = turn.id;
  const out = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
  out({ event: 'init', conversation_id: id, init: { model: flag('--model'), cwd: process.cwd() } });
  Object.entries(turn.files).forEach(([file, content], index) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    out({ event: 'step_update', step_update: { conversation_id: id, step_index: index + 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { name: 'write_file', parameters: { Path: file } } } });
  });
  out({ event: 'step_update', step_update: { conversation_id: id, step_index: 100, state: 'DONE', step_type: 'agent_response', text_delta: turn.response, usage: turn.usage } });
  out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: turn.response, usage: turn.total } });
}
`;

export interface AgyCall {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly said: string;
  readonly mode: string;
  readonly response: string;
  readonly files: readonly string[];
  /** Whether the owner had accepted the warning when this call arrived. */
  readonly accepted: boolean;
}

export async function startAgyStandIn(bin: string) {
  const calls: AgyCall[] = [];
  const state = { accepted: false };
  const conversations = new Map<string, { said: string[]; total: { input_tokens: number; output_tokens: number; cache_read_tokens: number } }>();
  let coding = 0;

  const answer = (mode: string, history: readonly string[]): { response: string; files: Record<string, string> } => {
    const latest = history.at(-1)!;
    // A resumed conversation is sent only what is new; the stage is named either there or in its first message.
    const text = latest.includes("prompt_id:") ? latest : history.join("\n\n");
    if (mode === "accept-edits") {
      const scope = /Write scope: (.+?)\. Edit only files/.exec(text)?.[1] ?? "";
      const said = goodAnswer({ role: "worker", text: `write scope ${scope}\n${text}`, turns: [] }).text;
      const made = (JSON.parse(said) as { tool_calls: { name: string; arguments: { path: string; content: string } }[] }).tool_calls;
      return { response: "Done.", files: Object.fromEntries(made.filter((call) => call.name === "write_new_file").map((call) => [call.arguments.path, call.arguments.content])) };
    }
    const turns = text
      .split(/^\[(?:USER|ASSISTANT)\]\n/m)
      .map((turn) => turn.split("\n\nReturn ONLY")[0]!.trim());
    const role = text.includes("You are the EF Harness system architect") ? "architect" : "other";
    return { response: goodAnswer({ role, text, turns }).text, files: {} };
  };

  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const sent = JSON.parse(body) as { argv: string[]; cwd: string; said: string };
      const at = (name: string): string | undefined => (sent.argv.includes(name) ? sent.argv[sent.argv.indexOf(name) + 1] : undefined);
      const mode = at("--mode") ?? "";
      const id = at("--conversation") ?? `agy-standin-${String(conversations.size + 1)}`;
      const held = conversations.get(id) ?? { said: [], total: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0 } };
      conversations.set(id, held);
      held.said.push(sent.said);
      const made = answer(mode, held.said);
      // Every other coding turn ends with no words, as a finished turn of agy can.
      if (mode === "accept-edits") made.response = coding++ % 2 === 0 ? "" : made.response;
      else if (at("--json-schema") !== undefined) made.response = `${made.response}\n${made.response}`;
      const usage = { input_tokens: 100, output_tokens: 10, thinking_tokens: 0, cache_read_tokens: held.said.length > 1 ? 900 : 0 };
      held.total = {
        input_tokens: held.total.input_tokens + usage.input_tokens,
        output_tokens: held.total.output_tokens + usage.output_tokens,
        cache_read_tokens: held.total.cache_read_tokens + usage.cache_read_tokens,
      };
      calls.push({ argv: sent.argv, cwd: sent.cwd, said: sent.said, mode, response: made.response, files: Object.keys(made.files), accepted: state.accepted });
      response.end(JSON.stringify({ id, ...made, usage, total: held.total }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  const script = path.join(bin, process.platform === "win32" ? "agy.cjs" : "agy");
  fs.writeFileSync(script, PROGRAM);
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "agy.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0agy.cjs" %*\r\n`);
  else fs.chmodSync(script, 0o755);
  const address = server.address();
  return {
    url: `http://127.0.0.1:${String(typeof address === "object" && address ? address.port : 0)}/`,
    calls,
    state,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
