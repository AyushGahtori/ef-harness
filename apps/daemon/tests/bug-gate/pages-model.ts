// Test helper: the shop of shop-model, built for real: every part has a page, a server address and a menu entry, all
// listed in src/server.ts by the last task. "Take out the news" is a new answer the product plan follows.
import { ASK, shopModel, shopPlan } from "./shop-model.js";
import { goodAnswer, jsonTurn } from "./good-model.js";
import type { Answer, ModelRequest, Said } from "./scripted-host.js";

export const PARTS = ["counter", "news", "orders", "products"] as const;

const block = (file: string, search: string, replace: string): string => `${file}\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;
const reply = (calls: object[]): Said => ({ text: JSON.stringify({ say: "ok", tool_calls: calls }) });
const SUBMIT = [{ name: "harness.submit_candidate", arguments: {} }];
const write = (path: string, content: string) => ({ name: "write_new_file", arguments: { path, content } });
const edit = (...blocks: string[]) => ({ name: "search_replace", arguments: { blocks: blocks.join("\n") } });
const title = (part: string): string => part[0]!.toUpperCase() + part.slice(1);

/** `shared`: the orders-to-get-ready page also shows the news, so more than whole lines point at them. */
function source(file: string, brief: string, shared: boolean): string {
  if (file.startsWith("tests/") || file.startsWith("e2e/")) return 'import { test } from "node:test";\n\ntest("the task has a test of its own", () => {});\n';
  if (file.includes("/contracts/")) {
    const name = /([^/]+)\.ts$/.exec(file)![1]!.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
    return `export function ${name}(): string {\n  return "${/expect\(result\)\.toBe\("([^"]*)"\)/.exec(brief)?.[1] ?? "unknown"}";\n}\n`;
  }
  const [, part, name] = /src\/([^/]+)\/([^/]+)\.ts$/.exec(file)!;
  if (name === "index") return 'export * from "./work.ts";\n';
  if (name === "work") return `export function ${part}Work(value: string = "x"): string {\n  return \`${part}Work:\${value}\`;\n}\n`;
  const news = shared && part === "counter";
  return [
    `import { ${part}Work } from "./work.ts";`,
    ...(news ? ['import { newsPage } from "../news/page.ts";'] : []),
    "",
    `export function ${part}Page(): string {`,
    news ? `  return "<h1>${title(part!)}</h1>" + ${part}Work("today") + newsPage();` : `  return "<h1>${title(part!)}</h1>" + ${part}Work("today");`,
    "}",
    "",
    `export function ${part}List(): Response {`,
    `  return Response.json({ ok: true, data: ${part}Work("list") });`,
    "}",
    "",
  ].join("\n");
}

/** The last task: the one file that lists every address, page and menu entry. */
function wire(): Said {
  const imports = PARTS.map((part) => `import { ${part}List, ${part}Page } from "./${part}/page.ts";`);
  const table = [
    "export const routes: readonly Route[] = [",
    ...PARTS.map((part) => `  { method: "GET", path: "/api/${part}", handler: ${part}List },`),
    "];",
    "",
    "export const pages: Record<string, () => string> = {",
    ...PARTS.map((part) => `  "/${part}": ${part}Page,`),
    "};",
    "",
    "export const menu = [",
    ...PARTS.map((part) => `  { href: "/${part}", words: "${title(part)}" },`),
    "];",
  ];
  const router = 'import { answer, serve, type Route } from "./http/router.ts";';
  return reply([edit(block("src/server.ts", router, [router, ...imports].join("\n")), block("src/server.ts", "export const routes: readonly Route[] = [];", table.join("\n")))]);
}

export function pagesModel(options: { readonly shared?: boolean } = {}) {
  const base = shopModel();
  const state = { takeOutJobs: 0 };

  const worker = (request: ModelRequest): Said => {
    const text = request.text;
    const step = Number([...text.matchAll(/^step (\d+)/gm)].at(-1)?.[1] ?? "1");
    // The job EF hands over when more than whole lines point at what it takes out.
    if (text.includes("Its files are already deleted")) {
      if (step > 1) return reply(SUBMIT);
      state.takeOutJobs += 1;
      return reply([
        edit(
          block("src/counter/page.ts", 'import { newsPage } from "../news/page.ts";\n', ""),
          block("src/counter/page.ts", ' + newsPage();', ";"),
        ),
      ]);
    }
    const scope = ([...text.matchAll(/^write scope (.+)$/gm)].at(-1)?.[1] ?? "").split(/[,\s]+/).filter(Boolean);
    if (step > 1) return reply(SUBMIT);
    if (scope.includes("src/server.ts")) return wire();
    const files = scope.filter((file) => file.endsWith(".ts"));
    return reply(files.length > 0 ? files.map((file) => write(file, source(file, text, options.shared === true))) : SUBMIT);
  };

  const answer: Answer = (request) => {
    const { text, role } = request;
    if (role === "worker") return worker(request);
    // A new answer that says to take the news out: the plan is the one without them.
    if (text.includes("You are product-plan@1") && text.includes(ASK.remove)) {
      const data = /<data source="product">\n([\s\S]*?)\n<\/data>/.exec(text)![1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
      const input = JSON.parse(data) as { decisions: { id: string; value: string; basis: string }[] };
      const asked = input.decisions.find((item) => item.value === ASK.remove)!;
      const cited = input.decisions.filter((item) => item.basis === "explicit" && item !== asked).map((item) => item.id);
      return { text: JSON.stringify(shopPlan(cited.length > 0 ? cited : ["proposed"], [{ id: asked.id, text: ASK.remove }])) };
    }
    if (text.includes("executing oracle-author@1")) {
      const input = jsonTurn(request.turns) as { featureId?: string; requirements: { id: string; trivial?: boolean }[] } | null;
      if (!input) return undefined;
      const part = input.featureId!.slice(2).toLowerCase();
      const held = input.requirements
        .filter((requirement) => !requirement.trivial)
        .flatMap((requirement) =>
          (["happy", "boundary", "negative"] as const).map((diversity) => ({
            check_id: `sealed-${part}-${requirement.id}-${diversity}`,
            requirement_ids: [requirement.id],
            input: diversity,
            expected: `"${part}Work:${diversity}"`,
            rule_id: null,
            diversity,
            kind: "unit",
            entry_point: `./src/${part}/work.ts`,
            export_name: `${part}Work`,
            assertion: `expect(${part}Work("${diversity}")).toBe("${part}Work:${diversity}")`,
          })),
        );
      return { text: JSON.stringify({ schema: "oracle-author@1", held_back: held, rubrics: [] }) };
    }
    if (text.includes("executing feature-planner@1")) {
      const said = base.answer(request) as { text: string } | undefined;
      if (!said) return undefined;
      const plan = JSON.parse(said.text) as { tasks: { files: string[] }[] };
      const work = plan.tasks[0]!.files[0]!;
      plan.tasks[0]!.files.push(work.replace("work.ts", "page.ts"));
      return { text: JSON.stringify(plan) };
    }
    return base.answer(request) ?? goodAnswer(request);
  };
  return { answer, state };
}
