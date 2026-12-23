/**
 * P9: answers that cannot both be true, found by rule (no model call). Each topic says what an answer that rules it out
 * looks like, and what an answer that depends on it looks like. A pair of the two is a conflict.
 *
 * A wrong alarm stops planning and asks the owner about nothing, so both sides are read strictly: a clause with an
 * exception ("no login for visitors") rules nothing out, and a negated clause ("no reminders") asks for nothing.
 */
import type { ParsedDecisionInfo, SpecExpansionConflict } from "./spec-expansion-stage.js";

interface Topic {
  readonly id: string;
  readonly denies: RegExp;
  readonly needs: RegExp;
  /** A criterion about this topic whose whole answer is "none" rules it out. */
  readonly criterion?: RegExp;
  readonly why: string;
  readonly options: readonly [string, string];
}

const TOPICS: readonly Topic[] = [
  {
    id: "WP13:no-login-vs-separate-people",
    denies: /\b(no|without( a| any)?) (log[- ]?in|sign[- ]?in|user accounts?|accounts?)\b|\bsingle shared (user )?(role|account)\b/i,
    needs: /\bownership\b|\bowner[- ]only\b|\badmin(istrator)?s?\b|\bmultiple (user )?roles\b|\brole[- ]based\b|\bper[- ]user\b|\b(sign|log)[- ]?in with\b|\btheir own (account|login)\b|\bpassword (reset|login)\b/i,
    criterion: /(^|\.)(auth|login|accounts?)(\.|_|$)/i,
    why: "Without a sign-in the app cannot tell people apart, so it cannot give them owners or different rights.",
    options: ["No sign-in: everyone who opens the app can do everything", "Add a sign-in, so each person has their own rights"],
  },
  {
    id: "P9:payments",
    denies: /\bno (online )?(payments?|billing|purchases)\b/i,
    needs: /\b(stripe|paypal|(paid|monthly|annual|yearly) (plan|tier|subscription)s?|subscription (fee|billing)|pay(s)? (online|by card|with a card)|charge[sd]? (the )?(users?|customers?))\b/i,
    criterion: /payment|billing/i,
    why: "Taking money needs the payment handling the other answer rules out.",
    options: ["Keep it free, with no payments", "Take payments, as the other answer says"],
  },
  {
    id: "P9:server",
    denies: /\b(no (server|back[- ]?end)|static (site|page)s? only|client[- ]side only|(a )?single html file)\b/i,
    needs: /\b(sync(s|ed|ing)? (across|between) (devices|users|computers|phones)|real[- ]time (sync|updates|collaboration|chat)|send(s)? (an? )?(e-?mails?|sms|text messages?)|(email|sms) (reminders?|notifications?)|server[- ]side)\b/i,
    why: "That has to run on a server, and the other answer says there is none.",
    options: ["No server: leave out what needs one", "Add a server for it"],
  },
  {
    id: "P9:storage",
    denies: /\b(nothing (is |gets |should be )?(saved|stored|persisted)|no (database|persistence|data storage)|(don't|do not|never) (save|store|keep) (any|the )?(data|anything))\b/i,
    needs: /\b(saved? (for|until) later|remember(s|ed)? (between|after)|persist(s|ed)?|stays? after (a )?(reload|restart|closing)|(keeps?|shows?) (a )?history|(is|are) (saved|stored))\b/i,
    criterion: /persist|storage|database/i,
    why: "That needs the data to be kept, and the other answer says nothing is.",
    options: ["Keep nothing: leave out what needs saved data", "Save the data it needs"],
  },
  {
    id: "P9:internet",
    denies: /\b(offline[- ]only|(works?|runs?) only offline|no internet( connection| access)?( at all)?|never (connects|goes) (to the internet|online))\b/i,
    needs: /\b(cloud (sync|storage|backup)|sync(s|ed)? (to|with) the cloud|real[- ]time (sync|updates|collaboration|chat)|live (prices|feed|weather|data)|(external|third[- ]party|online) api|(sign|log)[- ]?in with (google|github|apple|microsoft)|stripe|paypal)\b/i,
    why: "That needs the internet, and the other answer says the app never uses it.",
    options: ["Stay offline: leave out what needs the internet", "Allow the internet for it"],
  },
  {
    id: "P9:notifications",
    denies: /\bno (notifications?|reminders?)\b/i,
    needs: /\b(send(s)? (a |an )?(reminder|notification)s?|(push|email|sms) (notification|reminder)s?|remind(s)? (the )?(users?|people|them|me))\b/i,
    criterion: /notification|reminder/i,
    why: "One answer asks for messages to be sent, the other for none.",
    options: ["Send no notifications", "Send the notifications the other answer asks for"],
  },
  {
    id: "P9:uploads",
    denies: /\bno (file |photo |image )?uploads?\b/i,
    needs: /\b(users? (can )?(upload|attach)(es|s)?|upload (a |their )?(photo|image|file|document|picture|avatar)s?)\b/i,
    criterion: /upload/i,
    why: "One answer lets people upload, the other rules uploads out.",
    options: ["No uploads", "Allow the uploads the other answer asks for"],
  },
  {
    id: "P9:platform",
    denies: /\b(web( app| site)? only|browser only|no (mobile|native) app)\b/i,
    needs: /\b(ios app|android app|app store|play store|native mobile app)\b/i,
    why: "A store app is a second program, and the other answer allows only the web one.",
    options: ["Build the web app only", "Also build the mobile app"],
  },
  {
    id: "P9:language",
    denies: /\b(english only|only (in )?english)\b/i,
    needs: /\b(multiple languages|multilingual|(spanish|french|german|hindi|arabic|chinese) (version|translation|support))\b/i,
    why: "One answer asks for more than one language, the other for English only.",
    options: ["English only", "Support the other languages too"],
  },
  {
    id: "P9:single-user",
    denies: /\b(single[- ]user|only one person (uses|will use)|just for me|only for me)\b/i,
    needs: /\b(multiple users|teammates|invite (others|people|friends|members)|collaborat(e|ion|ors?))\b/i,
    why: "That needs other people in the app, and the other answer says there is one.",
    options: ["One person only", "Let other people use it too"],
  },
];

const EXCEPTION = /\b(for(?! me\b)|except|unless|other than|apart from|besides|until|yet|later|at first|to (browse|view|read))\b/i;
const NEGATION = /\b(no|not|never|without|none|nobody)\b|n't\b/i;

const answerText = (decision: ParsedDecisionInfo): string => (decision.value ?? decision.text).trim();
const clauses = (decision: ParsedDecisionInfo): string[] => answerText(decision).replaceAll("_", " ").split(/[.;!?\n]+|,? but |,? however /i);

function rulesOut(topic: Topic, decision: ParsedDecisionInfo): boolean {
  if (topic.criterion?.test(decision.criterionId) && /^(none|no)$/i.test(answerText(decision))) return true;
  return clauses(decision).some((clause) => topic.denies.test(clause) && !EXCEPTION.test(clause));
}

function dependsOn(topic: Topic, decision: ParsedDecisionInfo): boolean {
  return clauses(decision).some((clause) => !topic.denies.test(clause) && !NEGATION.test(clause) && topic.needs.test(clause));
}

/** One conflict per topic at most: the answer that rules it out, against the first one that depends on it. */
export function topicConflicts(settled: readonly ParsedDecisionInfo[]): SpecExpansionConflict[] {
  const out: SpecExpansionConflict[] = [];
  for (const topic of TOPICS) {
    const denying = settled.find((decision) => rulesOut(topic, decision));
    if (!denying) continue;
    const needing = settled.find((decision) => decision.nodeId !== denying.nodeId && !rulesOut(topic, decision) && dependsOn(topic, decision));
    if (!needing) continue;
    out.push({
      id: topic.id,
      layer: 1,
      nodeIds: [denying.nodeId, needing.nodeId],
      criterionIds: [denying.criterionId, needing.criterionId],
      plainEnglishConflict: `One answer says "${answerText(denying)}", another says "${answerText(needing)}".`,
      concreteCounterexample: topic.why,
      resolutionOptions: [...topic.options],
    });
  }
  return out;
}
