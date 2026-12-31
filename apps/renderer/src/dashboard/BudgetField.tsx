import { useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

export const dollars = (microUsd: number): string => `$${(microUsd / 1_000_000).toFixed(2)}`;

/** A typed amount in dollars, or why it is not one. An empty box is neither. */
export function parseDollars(text: string): { microUsd: number | null; error: string | null } {
  const typed = text.trim();
  if (typed === "") return { microUsd: null, error: null };
  const bad = (error: string) => ({ microUsd: null, error });
  if (typed.startsWith("-")) return bad("The limit must be more than $0.");
  const match = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d*)(\.\d{0,2})?$/.exec(typed);
  const amount = match ? Number(`${match[1]!.replaceAll(",", "")}${match[2] ?? ""}`) : Number.NaN;
  if (!Number.isFinite(amount) || !/\d/.test(typed)) return bad("Type a number of dollars, for example 25 or 12.50.");
  if (amount <= 0) return bad("The limit must be more than $0.");
  if (amount > 1_000_000) return bad("The limit can be at most $1,000,000.");
  return { microUsd: Math.round(amount * 1_000_000), error: null };
}

interface BudgetFieldProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly label: string;
  readonly method: "budget.setCap" | "budget.setDailyCap";
  /** Null: no limit set. Undefined: not read yet, so nothing is said about it. */
  readonly current: number | null | undefined;
  readonly spent: number | null | undefined;
  /** False where the current limit and the spend are already written beside the box. */
  readonly facts?: boolean;
}

/** One spending limit: what it is, what is used, and a box for any new amount. Spending more asks first. */
export function BudgetField({ view, onCommand, label, method, current, spent, facts: showFacts = true }: BudgetFieldProps) {
  const [text, setText] = useState("");
  const { microUsd, error } = parseDollars(text);
  const command = control(method, { capMicroUsd: microUsd ?? 0 });
  const below = microUsd !== null && typeof spent === "number" && microUsd <= spent;
  const facts = !showFacts ? [] : [
    current === undefined ? null : current === null ? "none set" : dollars(current),
    typeof spent === "number" && current !== undefined ? `${dollars(spent)} spent${method === "budget.setDailyCap" ? " today" : " so far"}` : null,
  ].filter(Boolean);
  return (
    <div className="ef-budget" data-budget={method}>
      <div className="ef-budget-facts">
        <strong>{label}</strong>
        {facts.map((fact) => (
          <span key={fact}>{fact}</span>
        ))}
      </div>
      <div className="ef-budget-entry">
        <label className="ef-budget-box">
          <span aria-hidden="true">$</span>
          <input
            className="ef-input"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-label={`New ${label.toLowerCase()} in dollars`}
            aria-invalid={error !== null}
            placeholder="New amount"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {current != null && microUsd !== null && microUsd > current ? (
          <ConfirmButton
            view={view}
            command={command}
            onCommand={onCommand}
            question={`Raise the ${label.toLowerCase()} from ${dollars(current)} to ${dollars(microUsd)}? EF may then spend up to ${dollars(microUsd)} on AI calls.`}
            confirmLabel="Raise it"
          >
            Save
          </ConfirmButton>
        ) : (
          <ActionButton view={view} command={command} onCommand={onCommand} disabled={microUsd === null} title={microUsd === null ? "Type an amount above zero" : ""}>
            Save
          </ActionButton>
        )}
      </div>
      {error ? <p className="ef-budget-note error" role="alert">{error}</p> : null}
      {below ? (
        <p className="ef-budget-note warn" role="status">
          {dollars(spent!)} is already spent. With this limit no more AI calls are made.
        </p>
      ) : null}
    </div>
  );
}
