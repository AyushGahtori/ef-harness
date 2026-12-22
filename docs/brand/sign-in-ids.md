# Sign-in IDs (brand plan R23)

These sign-ins use an app ID that came with OpenCode's code. The company's sign-in page may show another app's
name, and if the owner of an ID turns it off, that sign-in stops working for every EF user.

Only the owner can register new ones, with the owner's own accounts. Keep the old ID until the new one is tested.
People who are already signed in must sign in once more, so tell them in the release notes.

| Sign-in | File in `packages/core/src/plugin/provider/` | What to do | Where to register |
|---|---|---|---|
| GitHub Copilot | `github-copilot.ts` | Register your own OAuth app (device flow on) | GitHub, Settings, Developer settings. Copilot may accept only approved apps: test first |
| ChatGPT (Codex, older way) | `openai.ts` | Cannot be registered by you. Use "Sign in with ChatGPT", which registers itself as EF Harness, or an API key | none |
| ChatGPT (Sign in with ChatGPT) | `chatgpt.ts` | Nothing: it registers itself, now with the name EF Harness | automatic |
| Google AI plan | `google-ai-plan.ts` | Register an OAuth client of type "desktop app". Google may not give it the same access: offer the API key meanwhile | Google Cloud console |
| xAI (SuperGrok) | `xai.ts` | Ask xAI, or use an API key | no public registration known to us |
| Poe | `poe.ts` | Register your own client, or use an API key | Poe developer pages |
| DigitalOcean | `digitalocean.ts` | Register your own OAuth app | DigitalOcean control panel, API, OAuth applications |
| GitLab | `gitlab.ts` | Register your own application | GitLab, Preferences, Applications |
| Snowflake | `snowflake-cortex.ts` | Nothing: uses Snowflake's built-in local application | none |

The "where to register" column has not been checked against each company's current pages.

## Names sent with requests that still need a real test

The app now introduces itself as `ef-harness`. Send one real message with each provider you use. If one refuses,
use its API key (decision 7). The lines to undo are in the file named.

| Provider | What changed | File |
|---|---|---|
| ChatGPT subscription | `originator` | `openai.ts` |
| Google AI plan | user agent | `google-ai-plan.ts` |
| xAI | `referrer` at sign-in | `xai.ts` |
| OpenRouter, Kilo, Zenmux, NVIDIA, LLM Gateway | website and title headers | `attribution.ts`, `openrouter.ts` |
| Cerebras | integration header | `attribution.ts` |
| Connected tools (MCP) | app name, website, logo; OpenCode's client metadata address is no longer used | `../../mcp/oauth.ts` |

The logo address for connected tools works only after `docs/brand/inko-512.png` is on GitHub.
