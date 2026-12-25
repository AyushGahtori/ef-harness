# EF Harness: the plan for the next two days (26 and 27 December 2026)

Two helpers did the research. One looked at similar products, user complaints and what makes a good plan. The other used
EF like a first user, in a real browser and in the code. I checked their most important claims in the files myself. Where I
could not, it says so.

## 1. The short version

- **EF can build apps. Its plans look better than they are.** Our best bakery plan follows every answer of the owner, but it
  contradicts itself in many places, and EF's own plan check noticed none of them. Most of these faults come from EF's code,
  so a better AI model would not remove them.
- **A first user would struggle.** The first screen offers a dozen ways to connect an AI and recommends none. The plan
  screen speaks to programmers. The result page of a finished app looks like a failure.
- **Nothing in this plan needs a Windows PC in your hands.** GitHub's Windows machine does that part.
- **Day 1 is the plan** (architecture, product plan, tasks). **Day 2 is the person who uses EF, and showing it to others.**
- **The biggest open proof is a real paid AI.** This cloud session has a DeepSeek account connected, so it can be done
  without your PC. It costs a few dollars and needs your yes (section 8).

## 2. What I have to correct from my last report

| I said | It is really |
|---|---|
| The new bakery plan has no contradictions | True for the owner's answers. The plan contradicts itself in many places (section 4) |
| Nothing blocks the build of that plan | EF's checks found nothing blocking. Those checks were too weak to say so |
| 485 old lint findings, nearly all unused names | A new count by a helper gives 513: 308 unused names, 144 places where one layer uses another it should not, and 35 loose types |

## 3. How EF compares with similar products

The helper could read only the summaries of web searches, because this session may not open those websites. Treat this
table as a good hint, not as proof.

| Product | What it does well | What EF can learn |
|---|---|---|
| GitHub Spec Kit | Steps from spec to plan to tasks, and an "analyze" step that looks for contradictions between the files | EF needs exactly this check |
| Kiro (AWS) | Looks for contradictions and gaps in the wishes before the design | Do it early, and show the result |
| BMAD | Product brief, architecture, stories, then a "ready to build?" check | Review with a second AI model |
| Lovable | Asks questions, has a plan that can be edited, keeps old plans | Show what changed between two plans |
| Replit Agent | Plan cards with goal and "out of scope", tests in a browser with a video of it | Show the user the test of their app |

**What EF has that the helper did not see in the others:** every point of the plan points back to the owner's own words,
"later" and "will not do" come with reasons, there is a table of who may do what, and tasks say exactly which files and
which parts of other tasks they touch. That is what is worth showing.

**What users of such tools complain about most, and where EF stands:**

| Complaint | EF today |
|---|---|
| Money burned in repair loops | EF has a spending limit. But the bakery project cost $88 by EF's estimate, with many repeated calls |
| Things changed that nobody asked for | EF limits the files of each task. Not proven for a change of the plan |
| Apps that leak data | EF gives the owner's pages a password. Fake orders and unprotected traffic on the Wi-Fi are not even named as risks |
| Plans nobody can read | A real danger: the bakery plan has 30 task files plus about 70 KB of main documents |
| Lost data | EF does not tell the owner where the data file is or how to keep a copy, except in one technical line |

## 4. The faults in our best plan

All from the new bakery plan. I looked up every one of them in the files myself.

| # | Fault | Why it matters | Cause |
|---|---|---|---|
| 1 | The main steps "mark ready" and "picked up" are proven in 0 of 3 cases. The last check only asks if the page has a main area | The app could be "completed" with a dead button | EF's code |
| 2 | The table of all server addresses says "not recorded" for sign-in in every row | Security looks forgotten. The text is fixed in EF's code | EF's code |
| 3 | The same table names the wrong users of an address | Wrong map of the app | EF's code |
| 4 | After sign-in one file expects "Signed in", another the heading "Orders" | Both cannot be true, so a check fails | EF's code |
| 5 | One function has two different forms in two files | Workers build pieces that do not fit | Text for the AI, and a check |
| 6 | The architecture gives server functions one form, all 8 that I looked at in the tasks use another | The last task has to glue everything | Text for the AI, and a check |
| 7 | A check sends a new product without a field the server demands, and expects success | A correct app would fail | EF's code |
| 8 | "No cut" in one file, "at most 200 rows" in another | Two truths | A check |
| 9 | Tapping twice: one file says two orders, the design says one | Two truths. The design is right | EF's code |
| 10 | The customer can pay a new price that they never saw | A real shop problem | Text for the AI |
| 11 | After a lost answer and a changed basket, the new items can vanish | Rare, but an order is wrong | Text for the AI |
| 12 | The decision list says "no personal data", but names and phone numbers are stored | Untrue, about people's data | EF's code |
| 13 | Code words such as `last_save_wins` and `sample_plus_add` | The owner cannot read them | EF's code |
| 14 | "Comes later" says that other devices cannot reach the app. They can | Untrue, and cut off in the middle of a word | EF's code |
| 15 | The 7 setup tasks contain nonsense, for example "answer 404" for a task about colours | A quarter of the task list looks silly | EF's code |
| 16 | Two different test tools in one plan | Workers guess | EF's code |
| 17 | "Restore is tested once before launch", but no task does it | An empty promise | A check |
| 18 | The currency was an open question, but EF never asked | The shop shows prices without a sign | Text for the AI |
| 19 | No decision says what else was possible and what gets worse | This is what makes an architecture convincing | Text for the AI, and a check |

## 5. What a first user meets

| Step | What happens today | How bad |
|---|---|---|
| Connect an AI | Six tools "Not Installed", words like "Probes" and "8 roles". The simple API key is behind a second tab | High |
| A wrong key, no money left, or too many requests | The chat always says "The provider did not answer." | High |
| Read the plan | "WI-PROJECT", "Compiled work units", three different amounts of money. Version 1 and the assumptions are not first | High |
| A part of the plan failed quietly | EF only writes it into a list of events, not on the plan screen | High |
| While building | Lines such as "gate0 pass" and "batch-resolve@1" | Medium |
| The app is finished | The chat has a card that puts the app into the folder. The EF page shows Git commands, "Installed: NO" and "Did not pass checks" | High |
| Open the app later without EF | The person must type two commands in a terminal | High |
| A task failed | "Try again" asks for a stronger AI, even if you have only one | Medium |

The helper did not see the chat window or the desktop app, only the EF page. The desktop walk is job B5.

## 6. Where time and money go

| Bakery plan, 80 AI calls | Calls | Share of the cost |
|---|---|---|
| Writing the task texts | 42 for 23 texts | 62% |
| Architecture and its repairs | 10 | 16% |
| Feature plans | 8 | 13% |
| Interview, hidden checks, rest | 20 | 9% |

**19 of the 42 task calls were repeats.** Ten came from refusals. Nine of those ten carry one and the same complaint, and
it is a false alarm for at least seven: EF mistakes the answer of a server function for its question. So EF refused correct
work, up to five times for one task, and the user pays for it. This is a small fix with a large effect.

Planning alone cost $10.12 by EF's estimate, more than the standard limit of $10. The reason is the high price EF assumes
for a model it does not know.

## 7. The two days

Three Sonnet helpers at medium effort do the jobs. I write the orders, solve the hard parts and check every result. The
test AI is only Haiku, low or medium. Each fix gets a test that fails without it.

The usage limit stopped us four times in the last day, for one to three hours each. So I count on about 12 working hours a
day, plan 9 to 10 of them, and keep the rest for surprises. All times are estimates.

### Day 1, 26 December: the plan must be right

| Job | What I do | It is done when | Hours |
|---|---|---|---|
| **A1. Stop the false alarms** | EF reads the answer of a function as an answer. "Try again" works with the same AI. Collect the rules that EF demands but never tells the AI | The saved bakery answers give no false complaint | 1 |
| **A2. A plan check that finds contradictions** | About 13 new checks over all files: one address has one form, one limit and one sign-in rule; one function has one form; examples fit their address; each promise has a task; each must-have has a check that really proves it; no code words for the owner | It finds at least 14 of the 19 faults above in the old plan | 3 |
| **A3. Measure the check itself** | Break good plans on purpose, as we did with apps, and count what is found | A number we can publish. Goal: 9 of 10 | 1.5 |
| **A4. Fix the causes in EF's code** | Real sign-in rules and users in the address table, true decision list, one honest page about the ready-made start instead of 7 nonsense tasks, no cut sentences | The new check finds none of them in a new plan | 3 |
| **A5. A stronger architecture** | Each decision says what else was possible, why not, what gets worse and when to think again. Risks look at every open address and all personal data. Backup and restore become a real task or an honest "you do this" | Checked by code, then read by me | 2 |
| **A6. The product plan drives everything** | When the design settles a case, the product plan says the same. What the customer sees is what they pay. EF asks questions like the currency when an answer shows on the screen | Faults 9, 10, 11 and 18 are gone | 1.5 |
| **A7. A plan a person can read** | One page first: what you get, what comes later, what EF assumed, what it costs. A list "weaker parts of this plan" on the screen | Pictures, and a check for code words | 1.5 |
| **A8. Plan six different apps** | To-do list, bakery, hair salon bookings, club with two kinds of members, stock list for a small shop, and one app described in German | A table of scores, old against new | 2, partly in parallel |

### Day 2, 27 December: a person can use it, and others can see it

| Job | What I do | It is done when | Hours |
|---|---|---|---|
| **B1. The first five minutes** | One recommended way to connect an AI, the rest under "Other ways". A wrong key, no money and too many requests each get their own sentence with what to do | A test for each case, and pictures | 2 |
| **B2. The plan and result screens** | Version 1 and one cost line first, details folded away. The result page says "Your app is ready" with "Open my app" and "Put it in my folder" | Pictures before and after | 2 |
| **B3. The finished app belongs to the user** | A start file to double-click in each app, a page that says where the data is and how to copy it | Started on GitHub's Windows machine | 1.5 |
| **B4. Build the bakery on the new code** | From the new plan to "completed", then every feature in a browser, with the price case and the double tap | EF says "completed" and all checks pass | 3, mostly waiting |
| **B5. The desktop app on Windows, step by step** | A script uses the real desktop app on GitHub's machine: start, connect a test AI, interview, plan, build, open the app. With pictures and, if it works there, a video | The pictures exist and I looked at each one | 2 |
| **B6. Changing the plan is safe** | Five changes on a finished plan: add, remove, rename, turn a decision around, move to later | Everything not concerned stays the same, letter by letter | 1.5 |
| **B7. Safety** | Installing packages no longer sees EF's private settings. Test two projects at once, and starting without internet | A planted secret does not show up | 1 |
| **B8. Show it** | README with a real plan and a real app on the first screen, example plans to browse, a short case study for your CV, and the usual files for security, contributing and changes | A stranger understands EF from the first screen | 2 |
| **B9. Freeze** | A fresh helper reviews everything without changing it. Then all tests once on Linux and Windows, a new installer, the report | Every red test is explained | 2.5 |

Several jobs run side by side, so the hours do not simply add up.

### If time runs short

I cut from the end of this list upwards: B6, the video in B5, the German app in A8, B8 except the README. I never cut A1,
A2, A4, B1, B4 and B9.

## 8. The real AI test, which needs your yes

Haiku has played the AI in every test so far, through a test connection. No real AI service has run EF from start to end.
This session is connected to a DeepSeek account that answers, and EF already lists its models.

| | DeepSeek Flash | DeepSeek V4 Pro |
|---|---|---|
| To-do app, plan and build | about $0.35 | about $1.40 |
| Bakery, plan only | about $0.30 | about $1.10 |
| Bakery, plan and build | about $1.25 | about $5.10 |

I calculated this from our measured tokens and EF's price list. A real model may think longer and cost two or three times as
much. I would set a limit of **$5** for everything and stop there.

It would prove that a real key, real answers, real waiting times and a real bill work. It would also show how good the plans
are with a stronger AI than Haiku. It would not prove Windows.

You said "only Haiku for testing", so I do not touch DeepSeek without your yes.

## 9. How you can tell on 27 December that it worked

| | Today | Goal |
|---|---|---|
| Faults of section 4 that EF finds by itself | 0 of 19 | at least 14 of 19 |
| The same faults in a new bakery plan | 19 | at most 3, all named in the plan |
| Faults planted on purpose that are found | not measured | 9 of 10 |
| AI calls per task text | 1.8 | 1.3 or less |
| Must-have steps with a check that really proves them | some at 0 of 3 | all |
| Kinds of apps planned | 2 | 6 |
| Bakery built on the newest code | no | yes |
| Code words on the first plan page | many | 0 |
| A real AI service used from start to end | no | yes, if you agree |

These are goals, not promises. If one is missed, the report says so.

## 10. What I will not do now, and why

- **More AI workers at once, or longer documents.** Contradictions and too much text are the problem already.
- **A real sandbox for AI-written code.** It needs weeks and a Windows PC. The plain warning stays.
- **Splitting EF's biggest files.** High risk, and no user sees it.
- **Making EF start faster than 0.8 seconds.** It takes about 1 second. Nobody will mind.
- **Apps on the internet, a Mac version, a shop for add-ons.** Later.
- **Saying "the best" in public.** We have no fair comparison with another tool. It would need their accounts.

## 11. What only you can do (no PC needed)

1. **DeepSeek test:** yes or no, with a limit of $5.
2. **GitHub Copilot sign-in:** hide it or keep it. My advice: hide it, because EF presents itself as VS Code there.
3. **Name and contact for the privacy note.** They will be public.
4. **A small public website with example plans** (GitHub Pages): yes or no. Without a yes the examples stay in the repository,
   which is public anyway.

After the two days, on Windows: install EF, build one small app, and tell me where you got stuck.

## 12. Main sources of the web research

Read as search summaries only, not as full pages.

- Spec Kit: https://github.github.com/spec-kit/reference/agentic-sdd.html
- Kiro, looking for contradictions in requirements: https://kiro.dev/docs/specs/analyze-requirements/
- Lovable plan mode: https://docs.lovable.dev/features/plan-mode
- Replit app testing: https://docs.replit.com/core-concepts/agent/app-testing
- Why teams of AI agents fail: https://arxiv.org/abs/2503.13657
- Critique of tools that plan with documents: https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
- Decision records: https://www.martinfowler.com/bliki/ArchitectureDecisionRecord.html
- Finding threats: https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html
- Quality goals that can be measured: https://quality.arc42.org/articles/specify-quality-requirements
- Data leaks in AI-built apps: https://nvd.nist.gov/vuln/detail/CVE-2025-48757
- What Hacker News expects of a project that is shown: https://news.ycombinator.com/showhn.html
