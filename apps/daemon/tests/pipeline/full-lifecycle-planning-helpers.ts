function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function swipeMatchSpecs() {
  const titles = [
    ["F-Platform", "platform", "Platform"],
    ["F-Feed", "feed", "Feed"],
    ["F-Chat", "chat", "Chat"],
    ["F-Profiles", "profiles", "Profiles"],
  ] as const;
  const features = titles.map(([id, slug, title]) => ({
    id,
    slug,
    title,
    dependsOn: [] as string[],
    verticalSlice: true,
    surface: "web" as const,
    writePaths: [`src/${slug}/index.ts`],
  }));
  const requirements = titles.flatMap(([id, slug]) =>
    Array.from({ length: 3 }, (_, index) => {
      const ordinal = String(index + 1).padStart(2, "0");
      return {
        id: `REQ-${slug}-${ordinal}`,
        featureId: id,
        title: `${slug} behavior ${ordinal}`,
        ears: `When ${slug} behavior ${ordinal} runs, the app shall record outcome ${ordinal}.`,
        oracleSketch: `Outcome ${ordinal} is visible.`,
        touches: ["interactive_ui"] as const,
        kind: "ui" as const,
        entryPoint: `role=main[name=${slug}]`,
        files: [`src/${slug}/${ordinal}.ts`],
      };
    }),
  );
  return { features, requirements };
}

export function poisonPlan(input: Record<string, unknown>): Record<string, unknown> {
  const requirements = Array.isArray(input.requirements) ? input.requirements : [];
  const requirementIds = requirements.flatMap((item) => (isRecord(item) && typeof item.id === "string" ? [item.id] : []));
  const leaf = (id: string, owns: string[]) => ({
    id,
    goal: "Serve the platform HTTP surface",
    write_scope: ["src/platform"],
    files: ["src/platform/http.ts"],
    touches: ["route"],
    requirements: owns,
    depends_on: [],
    level: "Junior",
    behaviors: ["Serve HTTP"],
    task_type: "leaf",
    checks: [
      {
        id: `check-${id}`,
        kind: "api",
        requirement_ids: owns,
        visibility: "visible",
        entry_point: "GET /api/platform/health",
        example: { input: { method: "GET" }, expected: "200", assertion: "the caller is greeted in plain English" },
      },
    ],
    integration_slot: null,
    contract_ids: [],
    entity_ids: [],
  });
  const journey = {
    id: "journey-platform",
    kind: "api",
    requirement_ids: [],
    visibility: "visible",
    entry_point: "GET /api/platform/health",
    example: { input: { method: "GET" }, expected: "200", assertion: "the journey works" },
  };
  return {
    schema: "feature-planner@1",
    tasks: [leaf("task-platform-a", requirementIds), leaf("task-platform-b", []), leaf("task-platform-c", [])],
    wiring_tasks: [],
    journey_check: journey,
    feature_integration: {
      id: "task-platform-int",
      goal: "Integrate the platform",
      write_scope: ["src/platform"],
      files: ["src/platform/http.ts"],
      touches: ["route"],
      requirements: [],
      depends_on: ["task-platform-a", "task-platform-b", "task-platform-c"],
      level: "Senior",
      behaviors: ["Wire the platform"],
      task_type: "feature_integration",
      checks: [
        {
          id: "check-platform-other",
          kind: "api",
          requirement_ids: [],
          visibility: "visible",
          entry_point: "GET /api/platform/health",
          example: { input: { method: "GET" }, expected: "200", assertion: "integration is fine" },
        },
      ],
      integration_slot: "096",
      contract_ids: [],
      entity_ids: [],
    },
  };
}

export function poisonOracle(): Record<string, unknown> {
  return {
    schema: "oracle-author@1",
    held_back: [
      {
        check_id: "sealed-platform-happy",
        requirement_ids: ["REQ-platform-01"],
        input: "ok",
        expected: "200",
        rule_id: null,
        diversity: "happy",
        kind: "api",
        entry_point: "GET /api/platform/health",
        assertion: "looks fine",
      },
    ],
    rubrics: [{ check_id: "missing-rubric", criteria: "weak", threshold: "1" }],
  };
}