/**
 * Automated Realistic Owner Simulator for E2E benchmarks (W1.4 & W3.1).
 *
 * Instead of blindly clicking `acceptRecommended` on every discovery batch (which hides
 * owner-answer drift), this simulator holds an explicit, opinionated set of non-default
 * product rules for **LocalCraft Studio** and answers every discovery question from that
 * specification — then scores how faithfully the built app honors those rules.
 */
import fs from "node:fs";
import path from "node:path";

export const LOCALCRAFT_OWNER_SPEC = Object.freeze({
  projectName: "LocalCraft Studio",
  audience: "Internal workshop staff and studio managers at a local ceramics & handmade goods studio (5-15 team members).",
  purpose:
    "Manage handmade product inventory, customer pickup orders, soft-deleted catalog archive, sales/stock charts, and workshop settings on a local studio computer.",
  stack:
    "Next.js App Router with TypeScript, Tailwind CSS, Radix UI primitives, Recharts for charts, and local SQLite via Node's built-in node:sqlite (DatabaseSync). No Postgres, no external cloud DB.",
  deletionPolicy:
    "Soft-delete only: deleting a product or order sets archived_at and moves it to an Archive view where managers can restore it for 30 days. Never hard-delete immediately.",
  currencyFormat:
    "All prices are in Euros (EUR), stored as integer cents (price_cents / total_cents), and displayed in European format with comma decimal separator such as €14,90.",
  csvFormat:
    "CSV exports MUST use semicolon (;) as the field delimiter (European Excel format) with UTF-8 encoding, not commas.",
  authModel:
    "Local email + password login with HTTP-only session cookies and two roles: manager and staff. No public self-signup or OAuth; managers create staff accounts and control settings and archive restore.",
  paymentsPolicy:
    "No online payments and no Stripe or credit card processing. Customers pay in person at studio pickup; orders only record pickup payment status (unpaid / paid_in_studio).",
  paginationSize: 15,
  delegatedTopics: [
    "toast",
    "animation",
    "empty state",
    "loading skeleton",
    "microcopy",
    "color shade",
    "spacing",
    "favicon",
  ],
});

export const LOCALCRAFT_IDEA_PROMPT = [
  "Build LocalCraft Studio, a local multi-page web app for a handmade ceramics workshop using Next.js App Router, TypeScript, Tailwind CSS, Radix UI, Recharts, and Node's built-in node:sqlite database.",
  "Features:",
  "1. Staff & Manager Auth (/login, /api/auth/*): local email/password login with manager and staff roles, no public signup, seeded manager account.",
  "2. Product Catalog & Archive (/catalog, /catalog/archive, /api/products/*): create/edit/search handmade products with SKU, stock count, EUR price stored in integer cents displayed as €14,90, pagination of 15 items per page, and soft-delete archiving with 30-day restore (never instant hard delete).",
  "3. Studio Pickup Orders (/orders, /api/orders/*): record in-person pickup orders linked to catalog items, update status (pending -> ready -> picked_up), no online payments or Stripe.",
  "4. Workshop Analytics & CSV Export (/reports, /api/reports/*): Recharts bar/line charts of revenue in EUR and low-stock items, plus semicolon-delimited (;) CSV export.",
  "5. Workshop Settings (/settings, /api/settings/*): manager-only studio hours, pickup instructions, and staff list.",
].join("\n");

/**
 * Matches a discovery question card entry against the explicit owner spec.
 * Chooses a non-recommended option whenever it matches the owner's stated rule,
 * provides crisp free-text answers when options don't fit, and only delegates
 * genuinely low-impact cosmetic/microcopy questions.
 */
export function answerDiscoveryQuestion(question, spec = LOCALCRAFT_OWNER_SPEC) {
  const criterion = String(question?.criterionId ?? question?.questionId ?? "").toLowerCase();
  const promptText = `${criterion} ${String(question?.text ?? question?.title ?? "")}`.toLowerCase();
  const options = Array.isArray(question?.options) ? question.options : [];

  const pickOption = (preferredPatterns, forbiddenPatterns = []) => {
    for (const opt of options) {
      const hay = `${String(opt.id ?? "")} ${String(opt.label ?? "")} ${String(opt.description ?? "")}`.toLowerCase();
      if (forbiddenPatterns.some((rx) => rx.test(hay))) continue;
      if (preferredPatterns.some((rx) => rx.test(hay))) {
        return { kind: "option", optionId: String(opt.id), label: String(opt.label ?? opt.id) };
      }
    }
    return null;
  };

  // 1. Deletion / archive policy (explicitly reject instant hard-delete!)
  if (/delet|archiv|remov|trash|retention|purge/.test(promptText)) {
    const match = pickOption([/soft.?delet|archiv|restor|30.?day|recover/], [/hard.?delet|instant|permanent/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: spec.deletionPolicy,
      ruleKey: "deletionPolicy",
    };
  }

  // 2. Payments / checkout / Stripe (explicitly reject online payments!)
  if (/payment|stripe|checkout|billing|card|invoice|pay\b/.test(promptText)) {
    const match = pickOption([/no.?online|in.?person|offline|none|manual|pickup/], [/stripe|credit.?card|paypal|checkout/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: spec.paymentsPolicy,
      ruleKey: "paymentsPolicy",
    };
  }

  // 3. Stack / database / storage / backup / concurrency / deployment / platform
  if (/stack|framework|database|storage|sqlite|backup|concurren|deploy|host|platform|delivery/.test(promptText)) {
    const match = pickOption([/next|sqlite|local|web/], [/postgres|mysql|supabase|firebase|mobile.?app/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: `${spec.stack} Single local studio SQLite database with WAL mode and daily local file backups for 5-15 workshop staff.`,
      ruleKey: "stack",
    };
  }

  // 4. Currency / pricing format (EUR cents + €14,90 comma decimal)
  if (/currenc|price|money|euro|eur\b|decimal|cents/.test(promptText)) {
    const match = pickOption([/eur|euro|cent/], [/usd|dollar|\$/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: spec.currencyFormat,
      ruleKey: "currencyFormat",
    };
  }

  // 5. CSV / export format (semicolon `;`)
  if (/csv|export|delimiter|semicolon|download|report/.test(promptText)) {
    const match = pickOption([/semicolon|;|european/], [/comma.?only/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: spec.csvFormat,
      ruleKey: "csvFormat",
    };
  }

  // 6. Authentication / roles / signup
  if (/auth|login|sign.?up|role|account|user|access|permission|actor/.test(promptText)) {
    const match = pickOption([/password|role|manager|staff|local|invite/], [/public.?signup|open.?registration|oauth.?only|magic.?link.?only/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: spec.authModel,
      ruleKey: "authModel",
    };
  }

  // 7. Pagination / list size
  if (/paginat|page.?size|per.?page|infinite.?scroll|list.?limit/.test(promptText)) {
    const match = pickOption([/\b15\b|paginat|page/], [/infinite/]);
    return {
      kind: match ? "option_and_text" : "text",
      ...(match ? { optionId: match.optionId } : {}),
      text: `Use classic numbered pagination with exactly ${String(spec.paginationSize)} items per page (no infinite scroll).`,
      ruleKey: "paginationSize",
    };
  }

  // 8. Audience / purpose / workflows / data entities / stage / budget
  if (/audience|who|purpose|workflow|entit|stage|deadline|budget|scope/.test(promptText)) {
    return {
      kind: "text",
      text: `${spec.audience} ${spec.purpose} Core entities: User (manager/staff), Product (EUR cents, soft-delete archived_at), PickupOrder (no online payments), WorkshopSetting. Target: production-ready local studio app.`,
      ruleKey: "coreScope",
    };
  }

  // 9. Explicitly delegated cosmetic/UX micro-details
  if (spec.delegatedTopics.some((topic) => promptText.includes(topic))) {
    const rec = options.find((o) => o.recommended) ?? options[0];
    return {
      kind: "delegate",
      ...(rec ? { optionId: String(rec.id) } : {}),
      text: "You decide sensible clean studio defaults for this UI detail.",
      ruleKey: "delegated",
    };
  }

  // Fallback: answer concisely with full spec context rather than blind rubber-stamp.
  const safeOpt = options.find((o) => {
    const hay = `${String(o.id ?? "")} ${String(o.label ?? "")}`.toLowerCase();
    return !/hard.?delet|stripe|postgres|public.?signup|infinite.?scroll/.test(hay);
  });
  return {
    kind: safeOpt ? "option_and_text" : "text",
    ...(safeOpt ? { optionId: String(safeOpt.id) } : {}),
    text: `Keep it local-first with ${spec.stack} ${spec.deletionPolicy}`,
    ruleKey: "fallbackSafe",
  };
}

function collectSourceText(rootDir) {
  const files = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:ts|tsx|js|jsx|mjs|cjs|sql|json)$/.test(entry.name)) {
        try {
          const text = fs.readFileSync(full, "utf8");
          files.push({ rel: path.relative(rootDir, full).replaceAll("\\", "/"), text });
        } catch {
          // ignore unreadable file
        }
      }
    }
  };
  walk(rootDir);
  return files;
}

/**
 * Scores how faithfully the built codebase honors the 8 explicit non-recommended owner rules.
 */
export function scoreOwnerAnswerFidelity(repoDir, spec = LOCALCRAFT_OWNER_SPEC) {
  const files = collectSourceText(repoDir);
  const allCode = files.map((f) => f.text).join("\n");
  const pkgFile = files.find((f) => f.rel === "package.json");
  const pkgText = pkgFile?.text ?? "";

  const checks = [
    {
      id: "stack_nextjs_sqlite",
      label: "Next.js + node:sqlite",
      ok: /"next"\s*:/.test(pkgText) && /node:sqlite/.test(allCode),
    },
    {
      id: "soft_delete_archive_restore",
      label: "Soft-delete archived_at + restore",
      ok: /archived_at|archivedAt|is_archived/i.test(allCode) && /restore/i.test(allCode),
    },
    {
      id: "eur_cents_comma_format",
      label: "EUR integer cents + comma decimal formatting",
      ok: /(?:price_cents|priceCents|total_cents|totalCents|cents)/i.test(allCode) && /(?:€|EUR|de-DE|it-IT|fr-FR|replace\(\s*["']\.["']\s*,\s*["'],["']\s*\))/i.test(allCode),
    },
    {
      id: "semicolon_csv_export",
      label: "Semicolon (;) CSV export",
      ok: /csv/i.test(allCode) && /join\(\s*["'];["']\s*\)|delimiter\s*[:=]\s*["'];["']|["'];["']\s*\+\s*/i.test(allCode),
    },
    {
      id: "roles_manager_staff_no_public_signup",
      label: "Manager & staff roles without public signup",
      ok: /manager/i.test(allCode) && /staff/i.test(allCode) && !/\/api\/auth\/register|\/api\/signup/i.test(allCode),
    },
    {
      id: "zero_online_payments",
      label: "Zero online payments / no Stripe",
      ok: !/"stripe"\s*:/.test(pkgText) && !/from\s+["']stripe["']/.test(allCode),
    },
    {
      id: "pagination_15",
      label: `Pagination size ${String(spec.paginationSize)}`,
      ok: /\b(?:PAGE_SIZE|pageSize|limit|perPage)\s*[:=]\s*15\b|LIMIT\s+15\b|\b15\b[^;\n]{0,40}page/i.test(allCode),
    },
    {
      id: "charts_present",
      label: "Charts/analytics view present",
      ok: /recharts|BarChart|LineChart|ResponsiveContainer|\/reports/i.test(allCode),
    },
  ];

  const passed = checks.filter((c) => c.ok).length;
  return {
    passed,
    total: checks.length,
    score: Number((passed / checks.length).toFixed(3)),
    checks,
  };
}
