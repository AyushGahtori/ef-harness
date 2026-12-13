/**
 * Who builds: how many agents run at once, and the model and thinking level for each task level. Chosen with
 * `/build agents=3 L1=low L3=deepseek-v4-pro:max`, saved in global.db and reused by later builds and resumes.
 */
export const BUILD_CREW_SETTING = "build_crew";
export const MAX_BUILD_AGENTS = 8;

const LEVELS = ["L1", "L2", "L3"] as const;
const EFFORTS = ["off", "low", "high", "max"] as const;
type Effort = (typeof EFFORTS)[number];

export interface CrewChoice {
  readonly model?: string;
  readonly effort?: Effort;
}

export interface BuildCrew {
  readonly maxAgents?: number;
  readonly levels?: Partial<Record<(typeof LEVELS)[number], CrewChoice>>;
}

export const BUILD_CREW_USAGE = `Use: /build agents=1-${MAX_BUILD_AGENTS} L1=<thinking> L2=<model> L3=<model>:<thinking>, or install to allow package downloads. Thinking is ${EFFORTS.join(", ")}.`;

const isEffort = (value: string): value is Effort => (EFFORTS as readonly string[]).includes(value);

/** Applies the words after `/build` on top of the saved choice. Throws on anything it does not understand. */
export function parseBuildCrew(text: string, saved: BuildCrew = {}): BuildCrew {
  let maxAgents = saved.maxAgents;
  const levels: NonNullable<BuildCrew["levels"]> = { ...saved.levels };
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const [key = "", value = ""] = word.split("=", 2);
    if (key.toLowerCase() === "agents") {
      const count = Number(value);
      if (!Number.isInteger(count) || count < 1 || count > MAX_BUILD_AGENTS) throw new Error(`"${word}": ${BUILD_CREW_USAGE}`);
      maxAgents = count;
      continue;
    }
    const level = LEVELS.find((name) => name === key.toUpperCase());
    if (!level || value.length === 0) throw new Error(`"${word}": ${BUILD_CREW_USAGE}`);
    const colon = value.lastIndexOf(":");
    const tail = value.slice(colon + 1).toLowerCase();
    // `opencode:provider/model` names an app subscription model: its only colon is part of the name.
    const appModel = value.startsWith("opencode:") && value.indexOf(":") === colon;
    if (colon < 0 || appModel) levels[level] = isEffort(tail) && !appModel ? { effort: tail } : { model: value };
    else if (isEffort(tail)) levels[level] = { model: value.slice(0, colon), effort: tail };
    else throw new Error(`"${word}": ${BUILD_CREW_USAGE}`);
  }
  return { ...(maxAgents === undefined ? {} : { maxAgents }), levels };
}

/**
 * The app subscription model to use when no API key is saved: the Workers model from EF settings, else the first one a
 * level names. Null when the developer picked none, so there is no way to reach a model.
 */
export function subscriptionWorkerModel(crew: BuildCrew, workerRole: string | undefined): string | null {
  const named = [workerRole, ...LEVELS.map((level) => crew.levels?.[level]?.model)];
  return named.find((model) => model?.startsWith("opencode:") === true) ?? null;
}

/** Takes what the settings page sends; anything unknown is dropped. */
export function buildCrewFrom(value: unknown): BuildCrew {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const count = record["maxAgents"];
  const levels: NonNullable<BuildCrew["levels"]> = {};
  const given = typeof record["levels"] === "object" && record["levels"] !== null ? (record["levels"] as Record<string, unknown>) : {};
  for (const level of LEVELS) {
    const choice = given[level] as { model?: unknown; effort?: unknown } | undefined;
    const model = typeof choice?.model === "string" && choice.model.length > 0 ? choice.model : undefined;
    const effort = typeof choice?.effort === "string" && isEffort(choice.effort) ? choice.effort : undefined;
    if (model !== undefined || effort !== undefined) levels[level] = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }
  const maxAgents = typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= MAX_BUILD_AGENTS ? count : undefined;
  return { ...(maxAgents === undefined ? {} : { maxAgents }), levels };
}

export function readBuildCrew(store: { getSetting(key: string): unknown } | null | undefined): BuildCrew {
  const raw = store?.getSetting(BUILD_CREW_SETTING);
  if (typeof raw !== "string") return {};
  try {
    return JSON.parse(raw) as BuildCrew;
  } catch {
    return {};
  }
}
