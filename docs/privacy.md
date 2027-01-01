# Privacy notice

Responsible: [owner name]. Contact: [contact address]. In effect from: [date].

**DRAFT for the owner. Not legal advice, not yet published.** It describes what the code does as read on 2026-12-23. It
was not checked by watching network traffic. The name of who is responsible, the contact address, and the legal basis and
rights your users have are for the owner to add.

## The short version

EF Harness runs on your PC. We found no EF Harness server: the code does not send your project, your keys or usage
statistics to the makers of EF Harness. It does send data to other companies, listed below, so that it can work.

## What is sent, and to whom

| When | What is sent | To whom |
| --- | --- | --- |
| You chat, plan or build | Your messages and answers, the plan, parts of your project's files, error output, and files or pictures you attach | The AI provider you chose, such as Anthropic, OpenAI, Google (Gemini), OpenRouter, DeepSeek or GitHub Copilot. If you connect a command-line tool (such as Claude Code, Codex, Gemini CLI or Cursor), the company behind it |
| You use a model on your PC (Ollama, LM Studio) | The same | A program on your PC. That program's own settings decide what it does next |
| You use an OpenCode model | The same | OpenCode (opencode.ai). This needs your own OpenCode key. Its free models without a key are off unless you set `OPENCODE_DISABLE_FREE_MODELS=0` |
| You connect or check an account | Your key or sign-in, and requests for the list of models | That provider |
| You save a key for your app (for example Stripe, Resend, SendGrid) | The key, to test that it works | That service |
| EF installs your app's packages | Package names and versions | The npm registry, or the registry your settings name |
| The app looks for models | A request for the model list | models.opencode.ai |
| The app checks for updates or shows what is new | A request for the latest release or the release notes | GitHub |
| EF plans your app (on unless you turn off "Look things up on the web while planning"), and your AI provider has a web search EF can use | The kind of product and common words for its people and things, never your own text. The provider runs the search and charges for it | That provider, and the search service it uses |
| The same, and your AI provider has no such search | The same words | Wikipedia (en.wikipedia.org, run by the Wikimedia Foundation) |
| A web search tool is used | The search words | A search service (Exa, Parallel or Firecrawl) |
| You ask EF to publish your code | Your code | Your GitHub repository |

Each of these also sees your IP address, as any internet service does. What they keep, for how long, and whether they
train on it is set by their own terms and your account settings with them.

EF tries to remove keys it recognises before it sends text to a model. This can miss things. Do not put secrets in
your project files or messages.

## Code that runs on your PC

The AI writes code, and EF runs it (tests, builds, previews) with your user rights. That code can read your files and
use the network. Your app may then send data wherever its code says.

## What stays on your PC

- Projects, plans, chat history, spending records and logs, in your project folders and in your Windows user profile.
- Keys you give EF, protected by Windows (Credential Manager or DPAPI).

To delete it, remove your projects and EF's data folders, and remove the saved entries in Windows Credential Manager.
Data already sent to a provider must be deleted with that provider.

## Not checked

- How the desktop app (built on OpenCode) stores keys and sign-ins added on its own provider screen.
- The desktop app contains error-reporting (Sentry) and tracing (OpenTelemetry) code. The release build sets no Sentry
  address, and tracing sends only if an `OTEL_EXPORTER_OTLP_ENDPOINT` variable is set on your PC.
- Plugins, MCP servers and other add-ons you install. They can send data anywhere they choose.

## For the owner before publishing

1. Fill in [owner name], [contact address] and [date] at the top.
2. Read the current terms of each provider listed, and have the notice reviewed.
