<!--
  Built-in skill. Name and description are registered in code at
  packages/core/src/plugin/skill.ts. The body below becomes the skill's
  content.
-->

# Report an EF Harness issue

Use this skill when the user wants to report a problem or bug in EF Harness.

## Workflow

1. Check that it is a bug. If EF Harness works as intended, explain instead of
   filing an issue.
2. Search for an existing issue with
   `gh issue list --repo ayushgahtori/ef-harness --state all --search "<keywords>"`.
   If one matches, give the user its address and offer to add their details there.
3. Use the runtime diagnostics below. Ask only for what is still needed to
   reproduce the problem.
4. Draft a title and a body: what happened, what was expected, the steps, and the
   diagnostics.
5. Show the user the exact title and body. Publish with
   `gh issue create --repo ayushgahtori/ef-harness` only after they confirm.

The report is public. Leave out keys, tokens, e-mail addresses, file paths that
contain names, and the user's project text.

If GitHub CLI is missing or not signed in, give the user the title and body, and
the address <https://github.com/ayushgahtori/ef-harness/issues/new>.
