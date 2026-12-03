import { describe, expect, it } from "vitest";
import { parseProjectLocalCriticOutput } from "../../src/prompts/index.js";

describe("project-local-critic", () => {
  it("filters out generic boilerplate, excluded payment questions, and duplicates while keeping domain edge cases", () => {
    const parsed = parseProjectLocalCriticOutput(
      {
        questions: [
          {
            criterion_id: "project.mutual_match_race",
            question_id: "Q-PROJ-MATCH-RACE",
            title: "Simultaneous right-swipe behavior",
            question: "When two horse owners swipe right on each other simultaneously, how should matches notify?",
            why_it_matters: "Requires an idempotent unique pair key and atomic match-creation transaction.",
            risk_tier: "critical",
            options: [
              {
                id: "atomic_both_notify",
                label: "Create single canonical match row and notify both owners",
                consequence: "Unique ordered pair constraint guarantees one match row and chat thread.",
                recommended: true,
              },
              {
                id: "second_swiper_wins",
                label: "Notify only the second swiper immediately",
                consequence: "First user discovers the match on chat list refresh.",
                recommended: false,
              },
            ],
          },
          {
            criterion_id: "project.db_choice",
            question_id: "Q-PROJ-DB",
            title: "Database choice",
            question: "Which database should we use?",
            why_it_matters: "Stores data.",
            risk_tier: "medium",
            options: [
              { id: "sqlite", label: "SQLite", consequence: "Local file", recommended: true },
              { id: "pg", label: "Postgres", consequence: "Server", recommended: false },
            ],
          },
          {
            criterion_id: "project.boost_billing",
            question_id: "Q-PROJ-STRIPE",
            title: "Profile boost subscription",
            question: "Should horse owners pay with Stripe for profile boosts?",
            why_it_matters: "Requires checkout.",
            risk_tier: "medium",
            options: [
              { id: "stripe", label: "Stripe", consequence: "Paid", recommended: true },
              { id: "none", label: "None", consequence: "Free", recommended: false },
            ],
          },
          {
            criterion_id: "workflows.primary",
            question_id: "Q-PROJ-DUP",
            title: "Duplicate settled criterion",
            question: "What happens after match?",
            why_it_matters: "Already settled.",
            risk_tier: "high",
            options: [
              { id: "a", label: "Option A", consequence: "A", recommended: true },
              { id: "b", label: "Option B", consequence: "B", recommended: false },
            ],
          },
        ],
      },
      new Set(["workflows.primary"]),
      ["no_payments", "local_only"],
    );

    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions[0]?.criterion_id).toBe("project.mutual_match_race");
    expect(parsed.questions[0]?.options).toHaveLength(2);
  });

  it("preserves distinct critic questions when the model reuses the same project criterion_id", () => {
    const parsed = parseProjectLocalCriticOutput(
      {
        questions: [
          {
            criterion_id: "project.shopswipe",
            question_id: "Q-SHOP-1",
            title: "Photo carousel vs card swipe",
            question: "How should photo browsing and card swipes split gestures?",
            why_it_matters: "Prevents accidental likes while swiping photos.",
            risk_tier: "critical",
            options: [
              { id: "tap_photos", label: "Tap edges for photos, drag card for swipe", consequence: "Zero ambiguity", recommended: true },
              { id: "buttons_only", label: "Buttons below card", consequence: "No gesture ambiguity", recommended: false },
            ],
          },
          {
            criterion_id: "project.shopswipe",
            question_id: "Q-SHOP-2",
            title: "Over-budget right-swipe behavior",
            question: "What happens when a user swipes right on an item above their max budget?",
            why_it_matters: "Defines whether price secrecy holds during swipe.",
            risk_tier: "critical",
            options: [
              { id: "silent_skip", label: "Drop silently to protect price secrecy", consequence: "Keeps price hidden", recommended: true },
              { id: "over_budget_toast", label: "Show over-budget notice without exact price", consequence: "Gives feedback", recommended: false },
            ],
          },
        ],
      },
      new Set(),
      [],
    );

    expect(parsed.questions).toHaveLength(2);
    expect(new Set(parsed.questions.map((q) => q.criterion_id)).size).toBe(2);
  });
});
