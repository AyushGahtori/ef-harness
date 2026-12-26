/**
 * The risks no app may leave unsaid: an address a stranger can send data to, and a table with details about people.
 * The architect is asked for them; what it still leaves out is said by code, as accepted, which is always true.
 * The data file and passwords over Wi-Fi get EF's own sentences, which promise nothing that nobody does.
 */
import { SAVE_LIMIT_WORDS } from "../phase0/handlers.js";
import { type ArchitectureViolation, type SystemSkeleton, violation } from "./types.js";

export interface CoverContract {
  readonly id: string;
  readonly producer: string;
  readonly method: string;
  readonly route: string;
  readonly statuses: readonly { readonly code: number }[];
}
export interface CoverEntity {
  readonly id: string;
  readonly table: string;
  readonly owner: string;
  readonly columns: readonly string[];
}
export interface CoverRisk {
  readonly id: string;
  readonly text: string;
  readonly impact?: string;
  readonly mitigation?: string;
  readonly ownerFeature?: string;
  readonly covers?: readonly string[];
}
export interface CoverPlan {
  readonly contracts: readonly CoverContract[];
  readonly entities: readonly CoverEntity[];
  readonly risks: readonly CoverRisk[];
}

/** A column that names a person or says how to reach one. */
export const PERSON_COLUMN = /^(?:customer|user|guest|member|client|patient|student|visitor|contact)_(?:name|first_name|last_name)$|(?:^|_)(?:phone|email|e_mail|birth(?:day|_date)?|street|home_address|postal_address)(?:_|$)/;
export const PEOPLE_TABLE = /^(?:customers|users|members|clients|guests|patients|students|contacts|people)$/;

export const personColumns = (table: string, columns: readonly string[]): string[] =>
  columns.filter((column) => PERSON_COLUMN.test(column) || (PEOPLE_TABLE.test(table) && /name$/.test(column)));

/** Signing in and setting up are open to strangers even though a wrong password is answered 401. */
const WAY_IN = /sign-?in|log-?in|sign-?up|register|set-?up|password|session/i;
const WAY_OUT = /sign-?out|log-?out/i;

export function openWrites(contracts: readonly CoverContract[]): CoverContract[] {
  return contracts.filter((contract) => {
    if (!/^(?:POST|PUT|PATCH|DELETE)$/i.test(contract.method) || WAY_OUT.test(contract.route)) return false;
    if (/^DELETE$/i.test(contract.method) && WAY_IN.test(contract.route)) return false;
    return WAY_IN.test(contract.route) || !contract.statuses.some((one) => one.code === 401 || one.code === 403);
  });
}

const said = (risk: CoverRisk): string => `${risk.text} ${risk.mitigation ?? ""}`;
const names = (risk: CoverRisk, ...ids: string[]): boolean => (risk.covers ?? []).some((one) => ids.includes(one));
/** A risk without a way of meeting it, or an honest word that nothing does, says too little. */
const answered = (risk: CoverRisk): boolean => (risk.mitigation ?? "").trim() !== "";

export function uncovered(plan: CoverPlan): { writes: CoverContract[]; tables: { entity: CoverEntity; columns: string[] }[] } {
  const writes = openWrites(plan.contracts).filter(
    (contract) => !plan.risks.some((risk) => answered(risk) && (names(risk, contract.id) || said(risk).includes(contract.route))),
  );
  const tables = plan.entities.flatMap((entity) => {
    const columns = personColumns(entity.table, entity.columns);
    if (columns.length === 0) return [];
    const word = new RegExp(`\\b${entity.table.replace(/s$/, "")}s?\\b`, "i");
    const about = /\b(?:name|phone|e-?mail|address|birth\w*|personal|details? about)\w*/i;
    const met = plan.risks.some((risk) => answered(risk) && (names(risk, entity.id, entity.table) || (word.test(said(risk)) && about.test(said(risk)))));
    return met ? [] : [{ entity, columns }];
  });
  return { writes, tables };
}

export const coverPlanOf = (skeleton: SystemSkeleton): CoverPlan => ({
  contracts: skeleton.contracts.map((one) => ({ id: one.id, producer: one.producer, method: one.method ?? "", route: one.route ?? "", statuses: one.statuses ?? [] })),
  entities: skeleton.entities.map((one) => ({ id: one.id, table: one.table, owner: one.owner, columns: one.fields.map((field) => field.name) })),
  risks: skeleton.risks,
});

export function missingRisks(plan: CoverPlan): ArchitectureViolation[] {
  const { writes, tables } = uncovered(plan);
  if (writes.length + tables.length === 0) return [];
  const list = [
    ...writes.map((contract) => `${contract.id} (anyone can send it, also made-up data or again and again)`),
    ...tables.map(({ entity, columns }) => `${entity.id} (keeps ${columns.join(", ")})`),
  ].join("; ");
  return [
    violation(
      "risk_missing",
      `No risk covers ${list}. Add risks with "covers" holding these ids and a mitigation that a contract or screen does, or one that starts with "Accepted:" or "The owner".`,
      [...writes.map((contract) => contract.id), ...tables.map((one) => one.entity.id)],
    ),
  ];
}

const words = (column: string): string => column.replace(/^(?:customer|user|guest|member|client|patient|student|visitor|contact)_/, "").replace(/_/g, " ");
const list = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`);

export interface Running {
  /** The app keeps its data in the starter's one SQLite file. */
  readonly dataFile: boolean;
  /** Others open it from their own devices on the owner's Wi-Fi, without https. */
  readonly overWifi: boolean;
  /** The app has the starter's router, which limits the writes anyone may send. */
  readonly saveLimit?: boolean;
}

const TOO_MANY = /too many|in a short time|again and again|rate.?limit/i;
const ABOUT_PASSWORDS = /password|passcode|sign.?in|log.?in|setup code/i;

/** The risk of losing what the app keeps: it says so in its own text, or covers the file. */
const DATA = "(?:data ?base(?: file)?|data file|db/app\\.sqlite|all (?:the )?data|the data)";
const LOST = "(?:lost|loses?|losing|damaged|deleted|corrupt\\w*|broken|gone|no (?:copy|back-?up))";
const DATA_LOST = new RegExp(`\\b${DATA}\\b[^.]{0,60}\\b${LOST}\\b|\\b${LOST}\\b[^.]{0,40}\\b${DATA}\\b`, "i");
const losesData = (risk: CoverRisk): boolean => names(risk, "data-file") || DATA_LOST.test(risk.text);

/** The plain sentence about the data file. Only what a person can really do. */
export const DATA_FILE_STEP =
  "The owner's own step: everything the app keeps is in the file db/app.sqlite in the app's folder. To keep a copy, stop the app and copy that file to another drive. To bring it back, stop the app, copy the file into the db folder again and start the app.";

/** The risks with EF's own sentences added for what the design did not say. */
export function withOwnRisks(plan: CoverPlan, running: Running): CoverRisk[] {
  let risks = [...plan.risks];
  if (running.dataFile) {
    // Whatever the design promised about copies and restoring, only this sentence is kept by someone.
    const at = risks.findIndex(losesData);
    if (at < 0) risks.push({ id: "risk:data-file", text: "The data file is lost or damaged, and everything the app keeps with it.", mitigation: DATA_FILE_STEP, covers: ["data-file"] });
    else risks = risks.map((risk, index) => (index === at ? { ...risk, mitigation: DATA_FILE_STEP } : risk));
  }
  // A risk that speaks of too many requests says how many, unless it is about guessing a password.
  if (running.saveLimit) {
    risks = risks.map((risk) =>
      TOO_MANY.test(said(risk)) && !ABOUT_PASSWORDS.test(said(risk)) && !/\d/.test(risk.mitigation ?? "") && (risk.mitigation ?? "").trim() !== ""
        ? { ...risk, mitigation: `${risk.mitigation!.replace(/[.\s]*$/, "")}. The limit is ${SAVE_LIMIT_WORDS}.` }
        : risk,
    );
  }
  const { writes, tables } = uncovered({ ...plan, risks });
  for (const contract of writes) {
    risks.push({
      id: `risk:open-${contract.id.replace(/^contract:/, "")}`,
      text: `Anyone who can open the app can send ${contract.method.toUpperCase()} ${contract.route}, also with made-up data or again and again.`,
      mitigation: running.saveLimit && !WAY_IN.test(contract.route) ? `The app refuses more than ${SAVE_LIMIT_WORDS}; the computer it runs on is not limited.` : "Accepted for this version: the design plans nothing against it.",
      ownerFeature: contract.producer,
      covers: [contract.id],
    });
  }
  for (const { entity, columns } of tables) {
    risks.push({
      id: `risk:details-${entity.table}`,
      text: `The app keeps the ${list(columns.map(words))} of people (${entity.table.replace(/_/g, " ")}). Whoever gets the data file or a copy can read them.`,
      mitigation: "The owner's own step: keep the computer and every copy of the data file to yourself.",
      ownerFeature: entity.owner,
      covers: [entity.id],
    });
  }
  const secret = plan.entities.some((entity) => entity.columns.some((column) => /password|phone/.test(column)));
  if (running.overWifi && secret && !risks.some((risk) => /wi-?fi|https|unencrypted/i.test(said(risk)))) {
    risks.push({
      id: "risk:open-wifi",
      text: "The app is reached over the Wi-Fi without encryption: someone on the same network could read passwords and phone numbers while they are sent.",
      mitigation: "The owner's own step: use it only on a Wi-Fi with its own password, and do not give that password to customers.",
      covers: ["wifi"],
    });
  }
  return risks;
}
