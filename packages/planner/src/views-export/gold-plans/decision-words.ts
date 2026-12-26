/**
 * DECISIONS.md is read by the owner: a stored choice ("last_save_wins") is shown as the sentence its question offers,
 * never as the name the code uses for it.
 */
import { SHOP_WORDING } from "@ef-harness/shared-contracts";

interface Decision {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly basis: string;
}

interface Table {
  readonly table: string;
  readonly columns: readonly { readonly name: string }[];
}

/** The built-in questions, which have no other words of their own. */
const BUILT_IN: Readonly<Record<string, string>> = {
  manage_entries: "Create, view and change their own entries",
  browse_content: "Find and read what is already there",
  known_group: "A known group of owners or team members",
  public_users: "Any visitor",
  show_saved_result: "Save it and show it in their list",
  start_next: "Save it and let them start the next one",
  mobile_first_web: "A web app in a browser, made for phones first",
  desktop_web: "A web app in a browser, made for large screens first",
  single_role: "Everyone who uses it sees the same",
  owner_and_admin: "Separate accounts for owners and an administrator",
  owner_only: "Only you sign in; the people who order or book need no account",
  sample_plus_add: "People add and change entries, with a few examples to start",
  sample_only: "People only look at the examples",
  mvp: "A clean first version that runs on your computer",
  prototype: "A quick version to try the idea",
  sqlite: "Web pages with one data file on your computer (SQLite)",
  custom_stack: "A server built for this app",
  local_browser: "Opened in a browser on your computer",
  hosted_cloud: "Put on the internet under a web address",
};

const normal = (name: string): string => name.replace(/[._]/g, "-");

/** The words for each option, by the question's node id ("D-corpus-data-backup" asks "data.backup"). */
function optionsFor(decisionId: string): Readonly<Record<string, string>> {
  const asked = normal(decisionId.replace(/^D-(?:corpus-)?/, ""));
  return Object.entries(SHOP_WORDING).find(([criterion]) => normal(criterion) === asked)?.[1].options ?? {};
}

/** A column that holds a person's name or a way to reach them. A product's "name" is not one. */
const ABOUT_PEOPLE = /(?:^|_)(?:phone|e_?mail|address|birth_?\w*)(?:_|$)|^(?:customer|client|member|guest|patient|student|person|contact|first|last|full)_name$/i;

const SNAKE = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g;

export function decisionWords(decision: Decision, tables: readonly Table[]): string {
  const value = decision.text.trim();
  const option = value.replace(/\.$/, "");
  // What the design stores is later and surer than a choice made before the person said it.
  if (option === "no_personal_data" && tables.some((table) => table.columns.some((column) => ABOUT_PEOPLE.test(column.name)))) {
    return "Names, phone numbers or e-mail addresses, because the app stores them";
  }
  const excluded = /^STRICTLY EXCLUDED because the user said so: (.*?)\.?$/.exec(value)?.[1];
  if (excluded !== undefined) return `Left out because you said so: ${excluded.replace(SNAKE, (word) => word.replaceAll("_", " "))}.`;
  if (!/^[a-z0-9_]+$/.test(option)) return value;
  const known = optionsFor(decision.id)[option] ?? BUILT_IN[option];
  if (known !== undefined) return known;
  if (!option.includes("_")) return value;
  const words = option.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const BASIS_WORDS: Readonly<Record<string, string>> = {
  explicit: "You said it",
  derived: "Follows from the design",
  delegated: "EF chose it for you",
  defaulted: "The usual choice",
  observed: "Seen in your code",
};

export const basisWords = (basis: string): string => BASIS_WORDS[basis] ?? basis;
