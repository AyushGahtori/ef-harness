import type { ActionForms, FormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import { claimOffer } from "./offer-claim.js";

/**
 * Welcome-back on a cold open (Vision sections 3 and 11, MUST item 8). `project.open` returns the reconciled summary from
 * steering's `reconcileOnOpen`, which engages `NoRunUntilResumeGate` for a project with build work. This module shows that
 * summary in a native form with two actions: Resume and Inspect changes first. Nothing here calls harnessd until Resume is
 * clicked. Resume is `build.resume`, the same call the Resume button in the build controls makes.
 */

export const RESUME = "Resume";
export const INSPECT_FIRST = "Inspect changes first";

export interface WelcomeBackView {
  readonly showWelcome: boolean;
  readonly blockedUntilResume: boolean;
  readonly projectName: string;
  readonly lastActiveLabel: string;
  readonly whereWeLeftOff: readonly string[];
  readonly whatChanged: readonly string[];
  readonly readyLines: readonly string[];
  readonly interruptedTaskIds: readonly string[];
  readonly activeBuildWork: boolean;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const lines = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : []);

/** Reads the welcome-back section `project.open` returns; anything malformed reads as null. */
export function readWelcomeBack(value: unknown): WelcomeBackView | null {
  const body = rec(value);
  if (typeof body.showWelcome !== "boolean") return null;
  return {
    showWelcome: body.showWelcome,
    blockedUntilResume: body.blockedUntilResume === true,
    projectName: typeof body.projectName === "string" ? body.projectName : "This project",
    lastActiveLabel: typeof body.lastActiveLabel === "string" ? body.lastActiveLabel : "earlier",
    whereWeLeftOff: lines(body.whereWeLeftOff),
    whatChanged: lines(body.whatChanged),
    readyLines: lines(body.readyLines),
    interruptedTaskIds: lines(body.interruptedTaskIds),
    activeBuildWork: body.activeBuildWork === true,
  };
}

/** Offered once, when the reconciled state says the person should look and resume. A clean reopen gets no form. */
export function shouldOfferWelcomeBack(view: WelcomeBackView | null): view is WelcomeBackView {
  return view !== null && view.showWelcome && view.blockedUntilResume;
}

/** The form's text: what happened while away, what changed, what is pending. */
export function welcomeBackText(view: WelcomeBackView): { readonly title: string; readonly description: string } {
  const parts: string[] = [`Last active ${view.lastActiveLabel}.`];
  if (view.whereWeLeftOff.length > 0) parts.push(`Where we left off: ${view.whereWeLeftOff.join("; ")}.`);
  if (view.whatChanged.length > 0) parts.push(`While you were away: ${view.whatChanged.join("; ")}.`);
  if (view.readyLines.length > 0) parts.push(`Waiting for you: ${view.readyLines.join("; ")}.`);
  if (view.interruptedTaskIds.length > 0) parts.push(`${view.interruptedTaskIds.length} build task(s) stopped and will not restart until you resume.`);
  parts.push("Nothing runs until you choose Resume.");
  return { title: `Welcome back to ${view.projectName}`, description: parts.join(" ") };
}

export interface WelcomeBackHost {
  readonly client: HarnessdClient;
  readonly forms: ActionForms;
  say(sessionID: string, text: string): Promise<void>;
}

/**
 * Opens the welcome-back form in `sessionID`. Returns the form id, or undefined when OpenCode created none. This call makes
 * no harnessd request: the summary already came from `project.open`.
 */
export async function offerWelcomeBack(host: WelcomeBackHost, sessionID: string, view: WelcomeBackView): Promise<string | undefined> {
  // Another window of this project already offered this run: nothing to show here. A failed claim still offers, because
  // a build left blocked with no form would have no way to resume.
  const mayOffer = await claimOffer(host.client, "welcome_back").catch(() => true);
  if (!mayOffer) return undefined;
  const text = welcomeBackText(view);
  return host.forms.open(
    {
      sessionID,
      title: text.title,
      metadata: { kind: "ef.welcome_back" },
      fields: [
        {
          key: "decision",
          type: "string",
          title: text.title,
          description: text.description,
          required: true,
          default: RESUME,
          custom: false,
          options: [
            { value: RESUME, label: RESUME, description: "Resume the stopped build work" },
            { value: INSPECT_FIRST, label: INSPECT_FIRST, description: "Look at what changed first. Nothing resumes." },
          ],
        },
      ],
    },
    (reply: FormReply) => answerWelcomeBack(host, sessionID, view, reply),
  );
}

/** The Resume click runs `build.resume` once (the form is consumed before this runs). Inspect runs nothing. */
export async function answerWelcomeBack(host: WelcomeBackHost, sessionID: string, view: WelcomeBackView, reply: FormReply): Promise<void> {
  if (reply.decision !== RESUME) {
    await host.say(sessionID, "Nothing has resumed. Ask me what changed, or say Resume when you are ready.");
    return;
  }
  if (!view.activeBuildWork && view.interruptedTaskIds.length === 0) {
    await host.say(sessionID, "Nothing was waiting to resume.");
    return;
  }
  // Resume runs once per run, whichever window clicks it first. A failed claim propagates: a Resume that cannot be checked
  // does not run (the form handler reports the error).
  if (!(await claimOffer(host.client, "resume"))) {
    await host.say(sessionID, "Resume was already requested from another window of this project.");
    return;
  }
  const result = rec(await host.client.call("build.resume", { action: "Resume" }, { timeoutMs: 120_000 }));
  const status = typeof result.resumedBuildStatus === "string" ? `Build ${result.resumedBuildStatus}.` : "Resume requested.";
  await host.say(sessionID, status);
}
