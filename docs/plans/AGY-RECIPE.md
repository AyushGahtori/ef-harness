# agy offload recipe (owner rules, mandatory for every agent)

- Model: ALWAYS `--model gemini-4-hydrogen-high`. NEVER any claude-*/Opus/Sonnet model inside agy.
- Read-only: always `--mode plan`, and start every prompt with "READ-ONLY MODE".
- Stay inside the workspace: tell agy "Only read files inside C:\Users\Ayush\Desktop\ef harness". A read outside it gets denied and ends the turn with an EMPTY answer.
- Ask for a final report: end every prompt with "Your FINAL message in this turn must be the complete answer (no narration-only ending)."
- One session per agent: the first call has no `--conversation`. Save `conversation_id`, then reuse it with `--conversation "<id>"` (keep `--model gemini-4-hydrogen-high` on EVERY call).

## Exact command (Bash tool, run_in_background: true)
```
cd "C:/Users/Ayush/Desktop/ef harness/ef-harness" && agy --output-format json --mode plan --model gemini-4-hydrogen-high [--conversation "<id>"] -p "READ-ONLY MODE: Only read files inside C:\Users\Ayush\Desktop\ef harness. <your question>. Your FINAL message in this turn must be the complete answer (no narration-only ending)." > "<scratch>/agy-<agent>-<n>.json" 2>&1
```
Then STOP and WAIT for the background-task completion notification. Do NOT poll, sleep, tail, or do other token-burning work while agy thinks. Deep thinking is agy's job; you just wait.

## Reading the answer (cheap: prints only the final answer)
```
node -e "const t=require('fs').readFileSync(process.argv[1],'utf8');const j=JSON.parse(t.slice(t.indexOf('{')));console.log('id',j.conversation_id,'status',j.status);console.log(j.response)" "<scratch>/agy-<agent>-<n>.json"
```
- If `response` is only a narration sentence or is empty: send ONE follow-up in the same conversation, "Continue with your read-only tools; your final message must be the complete answer." Then wait again.
- Verify agy's file/line claims by reading only those exact lines before editing. You do all the edits and tests.

## Hand-off quota (owner rule, 2026-12-07): agy does 50–60% of the work
Agents were doing too much themselves, so the Claude usage limit is climbing. From now on:
1. **Why agy answers came back empty:** headless agy AUTO-DENIES the shell (Bash/run_command) and MCP tools, and one denial ends the turn with an empty answer. Every prompt MUST say: "Use ONLY your file read / list / grep / search tools. Do NOT use shell, terminal, or MCP tools."
2. **One agy call per MUST item, BEFORE you touch the code.** Ask agy for the complete implementation blueprint for that item: exact files, exact functions, full code for new functions, exact edits as before→after snippets, the test cases to add (with their code), and the commands to verify. You then apply the blueprint, reading only the exact lines it cites.
3. **Ask agy to review after editing.** Before running tests, tell agy which files you changed and ask it to review them for bugs, missed edge cases, and spec mismatches (read-only). Fix what it finds.
4. **Send failures to agy.** When a test fails, give agy the failing test name + the error text (≤ 40 lines) and ask for the root cause + the fix. Don't explore on your own first.
5. **Don't do your own wide searches.** No multi-file grep sweeps, no reading whole files to "understand". That's agy's job. You read only what agy points to.
6. **The report MUST include:** the number of agy calls, the number of agy calls that returned an empty or denied answer, and an estimate of the share of investigation and design agy did (target 50–60%).
