# The product plan step: what the first version is, and why

Status: agreed design, being built. The owner's priority: the architecture and the plan files are the product. Code quality comes second.

## 1. What was wrong (a real bakery run)

The owner said: customers see breads and cakes with prices, order for pickup, need no account; I see the orders and mark them ready.

- **The architect never got product requirements.** It got 78 lines such as `ALL ea|admin|normal|admin => allow`. No line said that a customer sees the products with their prices.
- **Some lines said the opposite of the owner.** "A visitor who creates an order gets 401", "a customer may update and delete orders". The matrices fill cells from general rules, not from what the owner said. The settled answer lost against the generated one, or was left as an "open question" in the architecture.
- **The feature planner never saw the owner's words**, only a slice of those lines.
- **No feature research.** Research starts only when an answer contains a technical word such as `stripe` or `oauth`. An ordinary app gets 0 sources and no thought about what this kind of app needs.
- **"MVP" was a label.** Nothing decided what is in the first version, what waits, and why. The plan got a "settings" feature that returns constants and five tasks of personal data export for a shop that keeps one e-mail address.

A better model hides some of this. It cannot repair it: the wrong input is EF's.

## 2. The step

`product-plan@1`: one model call at the end of spec expansion, before research and architecture. It uses the architect's model. It reads the owner's own messages word for word, every settled answer with its basis, the exclusions and the domain outline. It returns one JSON object:

| Key | Content |
| --- | --- |
| `problem`, `success` | One or two sentences each. `success`: what a person can do when version 1 is good. |
| `actors` | name, what they want, `signs_in` true or false |
| `patterns` | The feature research. For this kind of product: what good apps do, the usual mistake, `use`: `now`, `later` or `no`, and the reason. `source` is `general_knowledge` or a fetched source id. General knowledge is never presented as a source. |
| `capabilities` | id `CAP-place-order`, title, actor, story, `priority`: `must`, `should`, `later` or `no`, reason, basis (decision ids, or `proposed`), `acceptance` (given, when, then), `failure_cases` (what goes wrong, what the person sees) |
| `permissions` | actor, action, object, allowed, basis. The only authority on who may do what. |
| `lifecycles` | thing, states, moves (from, to, actor) |
| `rules` | id `RULE-...`, text a tester can check, basis |
| `assumptions` | what was decided without the owner, why, what changes if it is wrong |
| `settled_conflicts` | two inputs that disagree, which one wins and why. An explicit answer always wins over a delegated or generated one; the newest explicit answer wins over an older one. |

## 3. Checks by code, one repair round

1. Every explicit decision is cited by a capability, rule, permission, lifecycle or exclusion, or named in `settled_conflicts`.
2. Every `must` has at least two acceptance cases and one failure case, and names what a person sees.
3. Every capability's actor exists and has a permission that allows it. An actor with `signs_in: false` is never asked to sign in by a permission, rule or acceptance case.
4. Nothing excluded by the owner is `must` or `should`.
5. A lifecycle has no state that cannot be reached and no move from or to an unknown state.
6. `later` or `no` holds at least one item with a reason, or `success` says why nothing was left out. No `must` or `should` without a person who uses it: settings that return constants, "platform" and "compliance" are not capabilities.
7. Ids are unique, texts are not empty and not copied from the matrix (`ALL `, `M01`, `ea/`).

What still fails after one repair is recorded and shown as degraded, never hidden. Only when there is no usable object at all does EF fall back to the old list, and it says so.

## 4. Who uses it

- **Requirements for architecture and planning** (`buildArchitectureRequirements`, the single place both use): with a product plan the list is made from it, in plain words: one per `must` and `should` capability with its acceptance and failure cases, one per rule, one per lifecycle, one per actor with everything they may and may not do, and a short fixed set of quality requirements that apply (screen states, keyboard and names, error envelope, double submit), each once. The settled technical answers stay in the decisions section, not repeated as requirements. Matrix cells stay in the database for tracing but are no longer requirements.
- **Universal rules** given to workers: permission lines from the product plan replace the generated `M01` lines.
- **Architect**: also gets `product`. A `later` item gets no table, route, screen or feature, but the design must not block it. Every feature serves at least one capability. A question that a contract, table or task depends on is decided with its reason, not left open.
- **Feature planner**: gets the owner's brief, its own capabilities with acceptance and failure cases, and the permissions that touch it. The journey proves the acceptance cases.
- **Files**: `.ef-harness/plans/PRODUCT.md`, first in the reading order: the problem, who it is for, what version 1 does and why, what comes later and why, what it will not do, who may do what, rules, assumptions with "if this is wrong", feature research with honest sources. Linked from ARCHITECTURE.md and the master plan.
- **Plan preview**: version 1, later, and the assumptions, so that a person can correct them before the build.

A change to the plan by the owner makes the product plan again, with the earlier one as input, and unchanged ids stay.

## 5. The walk-through reviews (second part)

Counting finds missing pieces. It does not find that "Save" overwrites the only product, or that nobody can tell whose order is whose. Those are found by walking through the app on paper. A reviewer who did not write the plan does that, twice.

**After the architecture (one call).** For every `must` and `should` capability, go through each acceptance and failure case step by step: which screen, which control, which contract, which columns are read and written, what the person sees. Then for every kind of thing the app keeps: the first one, the second one, changing it, hiding it and getting it back, removing it, finding it again, telling two of them apart. Then for every actor: how they get in, where that is stored, what checks it on each protected route, how they get out. Then what happens when a request is sent twice or its answer is lost. A finding names the case, the step that breaks, the section at fault and the change that repairs it. It is `blocks` (the case cannot work) or `weak`.

**After the task details (one call for each feature).** The same walk, over the task texts: does every step have a task that does it, do the names, routes, methods and shapes agree between the tasks, can the journey steps pass with the data they use.

Design findings of both kinds, and `blocks` findings about tasks, go through the existing repair of that section or task, once, and the walk is checked again for those cases only. What is left is shown to the person in the plan preview in plain words. The review never adds features: a repair that needs something outside version 1 becomes a `later` item in PRODUCT.md.

**Checked by code, without a model**, in the existing gates, with a repair message: a sign-in with no place for its sessions and no check on protected routes; the same path with different methods or status sets in two places; a task that uses another feature's route without depending on it; a journey step that uses an id nothing created; setup work that fits no decision, such as tenants in an app for one shop.

How the status check works: a rule, convention, flow or screen text that names one route and another status than its contract lists is a fault of the design; a journey that expects another success status than the contract answers is asked for again.

## 6. How we know it is better

A scorecard run by code on the finished plan files of the same project, before and after: explicit answers contradicted (goal 0), capabilities without owner, task or journey step (goal 0), machine text in requirements (goal 0), open questions a task depends on (goal 0), features without a capability (goal 0), tables a contract needs that do not exist (goal 0), plus calls, tokens and number of tasks.

## 7. Feature research with real sources

### What EF had before

- **Research stage** (`research-stage.ts`, `packages/research-engine`): runs only when a technical risk fires (a library, a database, an outside service). It fetches a documentation page whose address is already known, through its own fetcher with an allow list, and checks the quote against the page. It cannot search, and the allow list holds documentation sites, so it cannot find out how apps of a kind work.
- **Provider search**: the Anthropic and Gemini APIs can search by themselves; EF's adapters sent function tools only. The OpenAI-compatible adapter talks to Chat Completions, which has no search tool. The ChatGPT sign-in, the subscription CLIs (EF asks them for text and turns no web tool on) and the OpenCode host return text only.
- **Settings and offline**: there is no setting or consent for web research. `researchNetwork: "denied"` keeps the research stage off the network.

### What is built

One call before the product plan, with an **Anthropic or OpenAI API key**. The provider runs at most 3 searches and EF keeps at most 8 facts, each with its address. A fact is kept only when its address is http(s) and was among the pages the provider returned. Its quote is kept only when the provider cited those words from that page; OpenAI's citations mark words of the model's answer, not of the page, so its facts carry no quote. EF does not fetch the page itself. The search is told the kind of product in a few common words and the words for its people and things, never the owner's text or a name. It asks what users of such an app expect, the usual mistakes, and what comparable apps put in their first version.

The product plan names a fact where it shapes something: the capability takes the address as its source and says in its reason what changed. PRODUCT.md lists only the facts the plan uses. When there is none, it says why in one sentence: switched off, a service without search, planned offline, the kind of app not yet clear, the look-up failed, or no usable page. The plan is then made as before.

The OpenAI look-up is the one call that goes to the Responses API; every other OpenAI call stays on Chat Completions.

| Planner connection | Look-up | Why |
| --- | --- | --- |
| Anthropic API key | yes | search in the Messages API |
| OpenAI API key | yes | `web_search` in the Responses API |
| Gemini API key | no | its terms (below) |
| OpenRouter, DeepSeek, custom address | no | no search of their own in the Chat Completions protocol EF speaks; OpenRouter's search add-on uses a further search service |
| ChatGPT sign-in | no | that route takes no hosted tool in EF's rules, and it cannot be tried without an account |
| GitHub Copilot sign-in, local models, OpenCode host | no | text only, no search |
| Command-line tools (Codex, Claude Code, Gemini, Copilot, Cursor, OpenCode) | no | see below |

**Gemini is left out.** Its terms for Grounding with Google Search forbid to "cache, frame, syndicate, resell, analyze, train on, or otherwise learn from Grounded Results or Search Suggestions", allow storing the answer's text but not its links, and require the results to be shown with Google's search suggestions to the person who asked (ai.google.dev/gemini-api/terms, read December 2026 through a search tool's summary of the page). EF keeps the links in a file and hands the facts to the planner, so it cannot keep to them.

**Command-line sign-ins** (not built):
- *Codex with a ChatGPT plan.* The CLI has web search, the plan covers `codex exec`, and the search runs on OpenAI's side, so the read-only sandbox does not stop it (developers.openai.com/codex, read December 2026 through search summaries). Missing: a way to get the list of pages the search returned. Without it EF cannot tell a real source from an invented one. It needs a test with a real account.
- *Claude Code.* EF connects it with a Console API key only, because Anthropic bars other products from using a consumer plan's sign-in (code.claude.com/docs/en/legal-and-compliance, read December 2026 through a search summary). A person with such a key can connect it as an API key and gets the look-up.

**Cost.** The number of searches comes from the provider's reply. Each adds 0.01 USD to the call's cost (`WEB_SEARCH_MICRO_USD` in `model-catalog.ts`), and so counts against the spending cap. For OpenAI every search call in the reply is counted, opened pages too, so never less than the bill. The call does not start when the cap is reached or the fee of three searches would not fit under it. A call whose stream breaks off is not recorded, neither its tokens nor its searches.

**Switch.** "Look things up on the web while planning", on the EF settings page and under Models & Budget. On by default, because the search goes to the same provider that already gets the whole plan. Off means no call. The first time a look-up runs, the activity feed says so.
