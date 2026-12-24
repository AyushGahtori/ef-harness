# EF Harness website — plan

- **Status:** Working plan. Part A (look, feel, and UI) written 2026-12-09, then revised the same day with the UI-craft pass (A18–A23: motion catalogue, component inventory, UX details, what we won't do, sharing, reference library). Part B (content) is the 2026-12-07 plan, kept as it was written.
- **How to read this file:** Part B says *what* is on the site and *where*. Part A says *how it looks, moves, and feels* on every page. Where Part A changes a decision in Part B, it says so in **A0.3 Amendments**. Nothing in Part B was edited.
- **References used for Part A:** Alibaba Cloud Model Studio (hero stage, carousel, "Models. Inference" mosaic, copy pill, sign-off screen), the *Groovy* streetstyle poster (halftone cut-out, pink display type on electric blue), the *Détournement* poster carousel (peeking neighbour cards, halftone hand, brush arrows, the chip-sentence prompt), and a Tetravex board (edge-matching tiles).

---

# Part A — Look, feel, and UI

## A0. The idea in one line

**Clear Sky, with stickers.** The site is a white-and-baby-blue sky that starts hazy and clears as you scroll, the way a vague idea clears into a checked build. A few hand-made, poster-like moments (halftone cut-outs, a hand-drawn arrow, a loud footer) are stuck onto the calm UI like stickers on a clean laptop lid.

### A0.1 Three rules every page obeys

1. **The calm carries the page and the stickers carry the personality.** About 90% of any screen is white, baby blue, and ink. The playful poster language is used only for small, deliberate moments.
2. **Colour means something.** Blue is the system working. **Yellow always means "your move"**: the download button on the site, a decision waiting in the app. Green means it was checked. Coral means it is held or stopped. Pink belongs to the footer poster only. A visitor learns the app's language from the site.
3. **Lots of motion, all of it flat, and every piece has a job.** Each screen gets one signature animation (A18) that teaches something, plus small, quick micro-interactions everywhere. Nothing is 3D, and nothing moves just to decorate (A21).
4. **One yellow button in view at a time.** It is the 10% in 60/30/10 (A2.2). It moves from the hero, to the nav, to the final call to action as you scroll.

### A0.2 What we take from each reference

| Reference | What we take | What we leave |
|---|---|---|
| Alibaba hero stage | A wide rounded stage (radius ~36px) inset from the viewport edges, filled with a soft blue bloom. White circular chevrons outside the content and dots under it. Headline and support line centred above it | The prompt box inside the stage, the dark slide variants |
| Alibaba copy pill ("Please read: … ⧉") | A white pill with mono text and a copy icon. **This is our terminal install line** in the hero | The text itself |
| Alibaba "Models. Inference" | **Two-tone headlines** (first clause in ink, second in grey). The mixed mosaic of white and dark cards. The grow-and-tuck hover. Round white logo chips | Their four model categories |
| Alibaba sign-off screen | A quiet centred statement, a big product name bottom-left, small round social icons | The prompt bar |
| Alibaba nav | The black pill button top-right (their "Log In"). **Ours is "Download"** | — |
| *Groovy* poster | Halftone cut-out objects with a thick white sticker outline. Electric/ultramarine blue as a poster field. Hot-pink chunky display type. Creased paper | The beanie mascot itself, the cracked texture everywhere |
| *Détournement* carousel | **Neighbour cards peeking at the sides**, dimmed and smaller. The halftone hand. Hand-drawn brush arrows pointing at the one important thing. A sun-yellow blob as the focal colour | Full brush lettering for headlines |
| *Détournement* prompt ("Create [a poster ▾] in [@detournement ▾] with [add your details]") | **The chip sentence**: a sentence the visitor completes with inline chips. Not a prompt, just a friendly form | Free-text input |
| Tetravex board | **Edge-matching tiles** as the picture of planning (tasks fit only where their edges, the contracts, match), and a square split into four triangles as a possible logo mark | The numbers, the green felt |

### A0.3 Amendments to Part B

| Part B says | Part A changes it to | Why |
|---|---|---|
| §6.1 "Motion on the site is the four films and the hover cards. The rest stays still." | Two more pieces of motion are allowed: the **sky** shifts per section and the **thread line** draws as you scroll. Both are tied to the scroll position, both are switched off under reduced motion, and neither moves on its own | "Flowey" needs continuity between sections. Both moves carry meaning: the sky clears and the line runs from idea to landing |
| §2 Screen 1: the window and two downloads only | A one-line headline and a support line sit **above** the stage, as in Alibaba. Neighbour films **peek** at the stage edges, as in Détournement | The page needs one sentence before the film. Peeking cards show there is more without needing dots alone |
| §2 Screen 1: Download for Windows and Install in the terminal as buttons | Windows is the primary pill button (yellow, per the A9.2 row below). The terminal line is the **Alibaba copy pill** beside it | One click copies the command, and the two actions read as different kinds of thing |
| §2 Screen 2, open choice 1 | Resolved: **four expand-and-stack cards** (Decide, Plan, Build, Check). Each card carries two of the eight capabilities | Keeps all eight sentences and uses the hover pattern |
| §2 Films are "edited films" (video) | **Proposed:** scripted HTML scenes, with video as the fallback. Still open, see A16 | UI changes would make videos go stale. Scripted scenes stay sharp, stay editable, and can be re-laid out for mobile |
| Not in Part B | Added: one **example project** used everywhere, a **promise strip**, a **chip sentence** on Screens 3 and 4, **OS detection**, a **404**, `/docs/llms.txt` | Explained where each appears below |
| A6.1 (first pass) "no pinned sections" | **One** sticky scrollytelling section is allowed: the exploded window (A10, "Inside the window"). It uses CSS `position: sticky` inside a 160vh section. The wheel is never captured, and the section can be scrolled past at normal speed | The exploded view is the clearest way to show what is inside the app without a 3D model |
| A9.2 (first pass) primary button is the ink pill | The primary button is **sun yellow with ink text**. The ink pill becomes the strong secondary | 60/30/10: the one action per screen gets the accent. Yellow on blue is complementary, so it is the strongest pop available without adding a fourth hue |
| Part B §2: two downloads on Screen 1 and again on Screen 3 | Each section also ends with a small contextual next step, and the page ends with a **final call to action block**, the biggest button on the site | Long pages convert when the next step is never more than a screen away |

---

## A1. Theme: Clear Sky

The whole home page is **one continuous sky**. Sections have no background of their own. A single fixed background layer behind the page changes its "weather" as you scroll, so there are no seams between sections.

| Section | Sky state | Picture |
|---|---|---|
| Screen 1, hero | **Morning haze** | A dense, soft blue bloom behind the window with aqua at the edges, fading to white. A faint white fog over the corners |
| Screen 2, what it is | **Haze lifting** | Mist at the top, mostly white below |
| Screen 3, get started | **Clear morning** | White, with one crisp baby-blue band behind the install panel |
| Screen 4, your model | **Open sky** | A wide, light baby-blue wash |
| Screen 5, your tools | **High clouds** | White with two or three thin wisps |
| Promise strip | **Bright** | Plain white, the cleanest moment on the page |
| Screen 6, architecture | **Clear sky** | A stage with the same shape as the hero's, now filled with a crisp baby-to-sky gradient. No fog, sharp edges |
| Footer | **Poster** | An ultramarine field, the only loud block on the page |

The hero stage and the architecture stage have the **same shape and different weather**. The page opens on a hazy idea and closes on a clear system. These two shapes bookend the story.

---

## A2. Colour

### A2.1 Tokens

Tokens are written in **OKLCH**, with hex beside them for tools that need it. OKLCH keeps lightness perceptually even, so a hover step of "+4% L" looks the same on every colour. Every grey carries the sky hue (about 250°) at low chroma: the "tinted greys" rule, so the neutrals feel cool on purpose rather than dead.

```css
:root {
  /* ── 60% · NEUTRAL: ground and ink. Every grey is tinted toward the sky hue (~250°) ── */
  --paper:       oklch(100% 0 0);             /* #FFFFFF */
  --cloud:       oklch(98.1% 0.005 248);      /* #F6F9FC  page ground */
  --line:        oklch(93.4% 0.013 252);      /* #E3EAF2  hairlines, card borders */
  --ink:         oklch(19.3% 0.035 263);      /* #0C1424  headlines; navy-black, never #000 */
  --ink-2:       oklch(39.5% 0.031 258);      /* #3C4757  body text (9.4:1 on paper) */
  --ink-3:       oklch(50.7% 0.029 258);      /* #5B6676  secondary text; passes AA on paper, cloud, mist AND baby */

  /* ── 30% · SECONDARY: the sky. Stages, bands, card tints, the thread ── */
  --mist:        oklch(96.5% 0.018 245);      /* #EAF5FF */
  --baby:        oklch(91.3% 0.045 246);      /* #CBE6FF  baby blue */
  --powder:      oklch(84.4% 0.083 246);      /* #9FD2FF */
  --sky:         oklch(74.0% 0.144 245);      /* #4FB3FF  sky blue: fills, glows, the thread */
  --sky-deep:    oklch(63.7% 0.166 249);      /* #1F8FEA  focus ring, active dot (3.4:1, non-text only) */
  --azure-text:  oklch(53.1% 0.163 254);      /* #0F6BC7  link text on paper/mist only (5.3 / 4.8:1) */
  --aqua:        oklch(86.5% 0.101 218);      /* #7FE3FF  gradient edges only */
  --lilac:       oklch(80.0% 0.105 286);      /* #B7B4FF  glow ring tint only */
  --ultramarine: oklch(52.5% 0.264 267);      /* #2B4BFF  Build card + footer poster; white text 5.9:1 */
  --deep:        oklch(24.7% 0.098 268);      /* #0E1A4F  deepest gradient stop */

  /* ── 10% · ACCENT: "your move". One per screen, never more than 3 elements ── */
  --sun:         oklch(88.3% 0.165 92);       /* #FFD43B  primary CTA, question-card bar, "Recommended" */
  --sun-edge:    oklch(80.4% 0.164 89);       /* #E9B800  pressed state, inner edge */
  --sun-tint:    oklch(96.5% 0.059 96);       /* #FFF4C7  "Waits on you" callout ground */

  /* ── STATUS: only inside depictions of the product (films, cards, graph) and docs callouts ── */
  --mint:        oklch(76.6% 0.154 163);      /* #2ED197  checked (fill only) */
  --mint-text:   oklch(51.3% 0.110 162);      /* #0B7A53  checked text (5.35:1) */
  --coral:       oklch(70.9% 0.184 29);       /* #FF6B5A  held / failed / stop (fill only) */
  --coral-text:  oklch(55.5% 0.184 29);       /* #C8372A  (5.2:1) */

  /* ── POSTER ZONE: footer and 404 only ── */
  --bubblegum:       oklch(75.3% 0.187 346);  /* #FF77C8  stickers, creases, small marks */
  --bubblegum-light: oklch(83.2% 0.120 343);  /* #FFA8DC  the wordmark on ultramarine (3.35:1, large text) */
}
```

Contrast checked 2026-12-09. Two first-pass values failed and were fixed: `--ink-3` was #6B7685 (4.17:1 on mist), and `--mint-text` was #0E8A5F (4.36:1). Pink wordmark on ultramarine was 2.46:1, so the wordmark now uses `--bubblegum-light`.

### A2.2 Proportion: 60 / 30 / 10

| Share | Role | Our colours | Rule |
|---|---|---|---|
| **60%** | Neutral, for the background and text | Paper, cloud, tinted greys, ink | The ground of every screen |
| **30%** | Secondary, for cards, stages, bands, the sidebar | The sky family, from mist to sky, plus ultramarine on the one poster card | Carries the "baby blue, sky blue" feeling |
| **10%** | Accent, for **the one action** | Sun yellow | On **3 elements per screen at most**. If it's on more, nothing stands out |

- **The colour pairing is the "cold and quiet, plus one warm spark" recipe.** Cloud and navy alone feel cold. One small warm colour makes it a sunrise. Our spark is yellow, because yellow already means "your move" in the app.
- **Status colours** (mint and coral) are not part of the 60/30/10. They only appear inside pictures of the product (films, cards, graph) and in docs callouts, always small.
- **Pink** lives only in the poster zone (footer, 404). The footer has its own 60/30/10: ultramarine 60, white 30, pink 10.
- **The blur test:** before any screen is accepted, blur a screenshot by 24px. You should see three calm zones (white, blue, one yellow spot), not confetti. This is in the QA list (A20).
- **The greyscale test:** the yellow button and the baby-blue sky have nearly the same lightness (1.1:1), so the pop is hue alone. The button must still read in greyscale, which is why it carries ink text (12.9:1), a warm shadow, and an inner edge (A9.2).

### A2.3 Meaning map (the same in the site, the films, and the docs)

| Colour | Means | Where you see it |
|---|---|---|
| Sky | The system is working | The thread line, worker dots, active carousel dot, links on hover |
| Sun | **Your move**: waiting on you | The one primary button in view, question cards, "needed before building", the Decide card, docs "Waits on you" callouts |
| Mint | Checked | The Check card, passed journeys, "Fixed" in the changelog |
| Coral | Held or stopped | "Change your mind" and "Stop" in the graph, a failed check, docs "Careful" callouts |
| Bubblegum | Nothing. It is just play | The poster zone only: footer wordmark (`--bubblegum-light`), footer stickers, the 404 |
| Ultramarine | A poster moment | The Build card, the footer |

### A2.4 Contrast rules

- Body text is `--ink-2` on white, mist or baby. Secondary text is `--ink-3`, never lighter.
- `--sky`, `--sun`, `--mint`, and `--coral` are **fills only**. On white, text uses the `-text` variants.
- On `--sun`, text is always `--ink`.
- On `--ultramarine`, text is white, or `--bubblegum-light` at display sizes only (≥32px).
- **Links on a baby-blue band** use `--ink` with an underline, not azure (azure on baby is only 4.1:1).
- `--sky-deep` (3.4:1) is for non-text marks only: focus rings, active dots, icons ≥24px.

### A2.5 Gradient recipes

```css
/* Morning haze (hero stage) */
background:
  radial-gradient(55% 60% at 50% 62%, rgba(79,179,255,.85) 0%, rgba(79,179,255,0) 70%),
  radial-gradient(35% 45% at 12% 78%, rgba(127,227,255,.75) 0%, rgba(127,227,255,0) 70%),
  radial-gradient(30% 40% at 90% 35%, rgba(159,210,255,.8) 0%, rgba(159,210,255,0) 70%),
  radial-gradient(40% 30% at 30% 10%, rgba(255,255,255,.9) 0%, rgba(255,255,255,0) 70%), /* fog */
  var(--cloud);

/* Clear sky (architecture stage): same shape, crisp, no fog */
background: linear-gradient(180deg, var(--mist) 0%, var(--baby) 45%, var(--powder) 80%, var(--sky) 100%);

/* Glow ring (window card, focused chip sentence), after Alibaba's prompt box */
box-shadow:
  0 0 0 1px rgba(255,255,255,.9),
  0 0 0 6px rgba(203,230,255,.55),
  0 30px 80px -20px rgba(31,143,234,.35);
/* plus a 1px conic border: from 200deg, --baby, --lilac, --aqua, --baby */
```

Gradients use **blue-tinted shadows**, never grey-black. A grey shadow on a blue sky looks like dirt.

---

## A3. Typography

### A3.1 Families (all free, self-hosted, variable)

| Role | Family | Why |
|---|---|---|
| Display, for headlines | **Bricolage Grotesque** (variable: weight, width, optical size) | It has quirky ink traps at large sizes, which gives the poster personality, and stays calm at small sizes. One family covers the Alibaba-clean hero and the Groovy-loud footer (weight 800, width 75) |
| Text and UI | **Geist** | Neutral, very legible, feels like a dev tool. Alternative: Inter |
| Code and commands | **Geist Mono** | Pairs with Geist. Used for every command, version, checksum, and path |
| Hand notes | **Caveat** (weight 600) | Only for the hand-drawn annotations next to brush arrows. At most one per screen |

Optional: **Bagel Fat One** for the footer wordmark and the 404 only, if we want the full *Groovy* bubble look (see A16). Never more than four families on a page.

### A3.2 Scale (fluid)

| Token | Size | Line height | Tracking | Used for |
|---|---|---|---|---|
| `display-xl` | `clamp(3rem, 5.6vw + .5rem, 6.25rem)` | 0.95 | -0.035em | Hero headline |
| `display-l` | `clamp(2.5rem, 4.2vw, 4.25rem)` | 1.0 | -0.03em | Section headlines (two-tone) |
| `display-m` | `clamp(1.75rem, 2.4vw, 2.5rem)` | 1.1 | -0.02em | Grown card titles, docs page titles |
| `title` | 1.375rem | 1.25 | -0.01em | Card titles, step titles |
| `body-l` | 1.1875rem (19px) | 1.55 | 0 | Hero support line, section leads, chip sentences |
| `body` | 1.0625rem (17px) | 1.6 | 0 | Everything else |
| `small` | 0.875rem | 1.45 | 0 | Captions, card meta |
| `label` | 0.8125rem, weight 500 | 1.3 | +0.01em | Chips, tags, buttons. **No all-caps eyebrows** |
| `mono` | 0.9375rem | 1.5 | 0 | Commands, versions |

### A3.3 Rules

- **Two-tone headlines** are the house pattern, from Alibaba's "Models. *Inference*". The first clause is `--ink`, the second is `--ink-3`. Examples: "Bring your own model. *Plan, key, or this computer.*" and "One chat. *A build that waits for your yes.*"
- Headlines use weight 600 and optical size at max. Body uses weight 400. Medium (500) is only for labels and buttons.
- Measure: 62–70ch for body, 68ch in docs.
- Numbers in UI (version, cost, time) use Geist Mono and tabular figures.
- No italic display type. No underlined headlines. Links in body are `--azure-text` with a 1px underline offset 3px.
- Font loading: subset to Latin and Latin-Extended, `font-display: swap`, and preload only Bricolage (display) and Geist 400. Total font weight budget is **≤ 140 KB**.
- **No layout jump when fonts swap:** set `size-adjust`, `ascent-override`, and `descent-override` on the fallback `@font-face`, so the system font takes the same space as Bricolage and Geist.
- **Widows and ragged lines:** headlines use `text-wrap: balance`. Body and captions use `text-wrap: pretty`, so no paragraph ends on one lonely word.
- **Tracking follows size:** display sizes are tight (−0.02 to −0.035em). Body is 0. Small labels are slightly open (+0.01em). Large text set loose and small text set tight is what makes type look cheap.
- **Leading follows size:** tight for display (0.95–1.1), generous for body (1.6), and 1.7 for docs reading.
- **x-height match:** Geist and Bricolage have similar x-heights, so a headline next to body text doesn't look like two different sizes of font. Check this if either font is swapped.
- **Tabular figures** (`font-variant-numeric: tabular-nums`) on every number that changes or lines up: counters, versions, prices, checksums, the progress timer. Otherwise digits shift sideways as they tick.

---

## A4. Shape, depth, texture

| Token | Value | Used for |
|---|---|---|
| `radius-s` | 8px | Inner chips, code tags |
| `radius-m` | 14px | Code blocks, inputs, small cards |
| `radius-l` | 20px | Cards, question cards |
| `radius-xl` | 28px | The window card |
| `radius-stage` | 36px | The hero and architecture stages |
| `radius-pill` | 999px | Buttons, chips, copy pill, nav |
| `shadow-1` | `0 1px 2px rgba(12,20,36,.04), 0 2px 8px rgba(12,20,36,.04)` | Resting cards, logo chips |
| `shadow-2` | `0 10px 30px -8px rgba(31,143,234,.18)` | Hovered cards, popovers |
| `shadow-float` | `0 30px 80px -20px rgba(31,143,234,.35)` | The window card, grown card |
| `glass` | `rgba(255,255,255,.65)` + `backdrop-filter: blur(18px) saturate(1.4)` + 1px `rgba(255,255,255,.7)` border | Nav on scroll, graph side note, search modal |

### A4.1 Squircle corners

A standard `border-radius` welds a straight edge to a circle, so the curvature jumps from zero to full in a single pixel. That tiny kink is why rounded buttons can look cheap. Apple-style corners (squircles) start bending earlier and ramp up smoothly. In CSS this is now one line:

```css
.card, .window, .stage, .chip, .question-card {
  border-radius: var(--r);
}
@supports (corner-shape: squircle) {
  .card, .window, .stage, .chip, .question-card {
    corner-shape: squircle;
    border-radius: calc(var(--r) * 1.6); /* a squircle reads tighter at the same value; tune by eye */
  }
}
```

- Squircles go on **cards, the window, stages, chips, question cards, code blocks, and logo-chip halos**.
- **Full pills stay round** (buttons, copy pill, nav). A pill has no straight-to-curve kink to hide.
- Browsers without `corner-shape` get normal rounded corners. Nothing breaks.

### A4.2 Nested corners: subtract the padding

Using the same radius on a shape and the shape inside it makes the gap swell at the corners. The inner radius must be **outer radius − padding**, so both curves share a centre and the gap stays even.

| Outer | Padding | Inner |
|---|---|---|
| Window 28 | 6 (frame) | Film area **22** |
| Card 24 | 16 | Inner panel or code block **8** |
| Question card 20 | 12 | Option chip **8** |
| Copy pill 999 | 4 | Copy button 999 (pills nest as pills) |

Rule in code: `--r-inner: max(calc(var(--r-outer) - var(--pad)), 4px);`

The rule applies to **tight nesting**, where the padding is smaller than the outer radius. A shape floating with lots of space around it, such as the window inside the stage, keeps its own radius.

**Textures, used sparingly:**

- **Halftone.** Ink dots on white, or white dots on ultramarine. Used for illustration objects only (the hand, a cursor, a plug, a padlock). **Never on product UI.** The UI must look real and clean. Make it at build time as an SVG pattern mask or a pre-rendered WebP.
- **Sticker.** A 4px white outline, `drop-shadow(0 6px 14px rgba(12,20,36,.18))`, and a rest rotation between −3° and +3°. Applies to halftone objects and to UI pop-ups inside the films.
- **Paper grain.** SVG noise at 4% opacity, only on poster cards (Build) and the footer. Creases, from *Groovy*, appear on the footer only.

---

## A5. The motif kit

Five recurring pieces. A visitor should start recognising them by the second scroll.

1. **The halftone hand.** It points at the canvas box in Film 2, at the selected node in the architecture graph, and at the chosen option on the Decide card. It is the picture of "point at a box and talk about that box".
2. **Brush arrows with a Caveat note.** A hand-drawn ink or sun-coloured arrow plus a 3–6 word note pointing at the single most important thing on a screen. Examples: "this one waits for you", "the worker can't touch this". At most one per screen.
3. **Tiles.** Square tiles split into four triangles, in the Tetravex style. On the Plan card, task tiles slide in and lock only where their edges (contracts) match. In the Check card, matched edges glow mint.
4. **The logo mark (proposed).** One tile with four triangles: Decide in sun, Plan in baby blue, Build in ultramarine, Check in mint. It reads as "four parts that fit". It works at 16px as a favicon. **Open**, see A16.
5. **Stamps.** Small flat ring marks (a 1px sky circle with a thin ink check), a modern nod to the wax seal in the *Détournement* carousel. Never glossy or 3D. Each one is a promise the product keeps (A9.12).

---

## A6. Motion and flow

### A6.1 Principles

- **Things settle, they don't bounce.** The UI eases out. The one exception is stickers, which *slap* on: scale 1.06→1 with a 2° rotate correction over 280ms.
- **Native scroll, always.** No scroll-jacking and no smooth-scroll library. The one sticky section ("Inside the window") uses CSS `position: sticky`, so the wheel and the scrollbar behave normally.
- **Ease-out for anything entering or leaving the screen.** It starts fast and lands soft, so it feels snappy. Ease-in-out is only for things that move *within* the screen (carousel slides, a card growing). Linear is only for progress (the film pill, dash flow).
- **Don't animate twice.** If a panel slides in, its contents arrive with it and don't stagger in on top. The mobile menu sheet slides, and its links don't. A grown card's contents fade in, and they don't also slide.
- **Hover is small.** Hover scale is at most **1.02** (2%) over 160–200ms. 5% over 300ms feels clumsy. Most hovers use no scale at all: a 1–2px lift, a shadow, or a colour step.
- **Origin-aware.** Popovers, tooltips, and menus scale from the element that opened them (`transform-origin` set to the trigger side), never from their own centre.
- **Interruptible.** Hover and press effects use CSS *transitions*, not keyframes, so moving the mouse away halfway reverses smoothly from where it is. The carousel accepts a new arrow press mid-slide and retargets.
- **Staggered, but short.** Lists reveal 40–60ms apart, and the whole stagger finishes within 400ms no matter how many items there are.
- **Shared elements.** When something on one page becomes something on the next, it morphs with a View Transition instead of cutting (A18, #21).
- **Scroll-driven, not time-driven.** The sky and the thread are CSS scroll-driven animations (`animation-timeline: view()` / `scroll()`). They move only when the visitor moves.
- **Reveal once.** Content rises 16px and fades in, staggered by 60ms, the first time it enters the viewport. It never re-animates on scroll-up.

### A6.2 Tokens

| Token | Value |
|---|---|
| `ease-out` | `cubic-bezier(.22, 1, .36, 1)` |
| `ease-in-out` | `cubic-bezier(.65, 0, .35, 1)` |
| `ease-sticker` | `linear(0, .6 30%, 1.04 60%, .99 80%, 1)` (a small overshoot) |
| `dur-micro` | 160ms: hovers, presses, copy confirmation |
| `dur-ui` | 280ms: chips, popovers, nav |
| `dur-card` | 520ms: grow-and-tuck, carousel slide |
| `dur-sky` | Tied to scroll, spread across the section's enter range |
| `hover-scale` | 1.02 maximum. The default is no scale |
| `press-scale` | 0.98 at `dur-micro` |
| `stagger` | 50ms per item, with a 400ms cap on the whole group |

### A6.3 The four flow devices

1. **The continuous sky (A1).** A fixed background layer whose gradient stops are custom properties animated by each section's view timeline. Sections dissolve into each other.
2. **The thread.** A 2px `--sky` line that starts under the hero download buttons and runs down the left third of the page. It curves into each section and passes behind the cards. It is drawn by scroll (`stroke-dashoffset`) and **ends as the first edge of the architecture graph**. It is "the line from idea to landing", drawn literally. Desktop only. On mobile it becomes the thin progress line in the nav.
3. **Cross-page View Transitions.** Nav, sky layer, and footer persist between Home, Download, Docs, and Changelog. A docs page slides its content in by 24px, and the rest of the frame stays still.
4. **Grow-and-tuck.** The Screen 2 cards animate `grid-template-columns` and `grid-template-rows` (both animatable now) over `dur-card`, so there is no layout-thrash JavaScript.

### A6.4 What never moves

Body text, headlines after their first reveal, logos, the footer, the docs sidebar, and anything in docs content except the copy-button tick.

### A6.5 Reduced motion

With `prefers-reduced-motion: reduce`, the sky switches state per section with no transition, the thread is drawn in full, films show their final frame plus a numbered list of their beats, cards expand instantly, and stickers appear without the slap.

---

## A7. Layout

- **Grid:** 12 columns, 24px gutters (32px at ≥1280). Content max is 1200px. The stage can span up to 1440px, inset 24px from the viewport edges like Alibaba's.
- **Vertical rhythm:** sections are separated by `clamp(96px, 12vh, 160px)`. Inside a section, spacing is 8 / 16 / 24 / 40 / 64.
- **Breakpoints:** 480 · 768 · 1024 · 1280 · 1600.
- **Alignment:** the hero and architecture blocks are **centred**. Screens 2–5 are **left-aligned**, like Alibaba's "Models. Inference" block, so the page alternates between centred moments and reading moments.

---

## A8. Pages at a glance

| Page | Sky | Character |
|---|---|---|
| Home | Full weather cycle (A1) | The story |
| Download | Clear morning header band, then white | A tidy, trustworthy spec sheet |
| Docs | A thin mist band at the top of each page, white below | Quiet, readable, fast |
| Changelog | Mist band, white | A timeline drawn with the thread |
| About and Licence | White | Plain reading |
| Privacy | White with one diagram | What crosses the line |
| 404 | A small hazy cloud | The one joke |

---

## A9. Components

### A9.1 Top nav

- A floating pill bar, 64px tall, 16px from the top, full content width.
- **Left:** logo mark plus the "EF Harness" wordmark in Bricolage 600.
- **Centre:** Download · Docs · Changelog, in Geist 500 15px. The current page gets a 4px sky dot under its label.
- **Right:** a "Download" pill, with a Windows glyph shown on Windows only. This is Alibaba's black "Log In" pill.
- **The yellow baton:** while the hero's yellow button is on screen, the nav pill is **ink**. When the hero button scrolls out (watched by an `IntersectionObserver`), the nav pill turns **sun yellow** with a 280ms colour cross-fade. When the final call to action block scrolls in, the nav pill goes back to ink. Exactly one yellow button is in view at any moment.
- **States:** transparent over the hero. After 80px of scroll it becomes glass with a `--line` hairline. It hides on scroll down past 400px and returns on any scroll up (`dur-ui`).
- **Mobile:** logo plus Download pill plus a menu button. The menu opens a full-height glass sheet.

### A9.2 Buttons

| Kind | Look | Hover/press |
|---|---|---|
| **Primary (the yellow one)** | `--sun` fill, `--ink` Geist 600 16px, 52px tall (**60px** in the hero and the final call to action), 26px horizontal padding, pill, leading icon. Inner edge `inset 0 0 0 1px oklch(19% .035 263 / .10)`. Warm shadow `0 10px 24px -10px oklch(80% .16 89 / .55)` | Hover: lifts 1px, the warm shadow grows, and the label **rolls** (A18 #6). Press: fill steps to `--sun-edge`, scales to 0.98. Only one is in view at a time |
| Strong secondary | `--ink` fill, white text, same sizes | Lifts 1px and gains a sky glow shadow |
| Secondary | White fill, 1px `--line`, ink text | Border turns `--powder` and the background turns `--mist` |
| Text link | `--azure-text` with an arrow → | The arrow nudges 3px right |
| Round arrow | 48px white circle, `shadow-1`, ink chevron (Alibaba carousel) | `shadow-2` |

Focus on every interactive element is a 2px `--sky-deep` ring at a 3px offset. It is never removed.

**Every button has eight states, all designed:** rest, hover, focus-visible, pressed, disabled (40% opacity, no shadow, `cursor: not-allowed`), loading (label stays and a small spinner replaces the icon, so the width never changes), success (the icon morphs to a check), and error (a coral icon plus a reason under the button, never just a red border).

### A9.3 Copy pill

- A white pill, 1px `--line`, 44px tall. Mono text with the command, ellipsised in the middle on narrow screens. A copy icon on the right.
- **Click:** the icon morphs to a check (`dur-micro`), the label becomes "Copied — paste into PowerShell" for 2.4s, and an `aria-live="polite"` announcement is made.
- Used for the hero terminal line, the Download page, checksums, and every docs command.

### A9.4 Window card (the hero film frame)

- About 16:10, width `min(72vw, 1040px)`, height 50–60% of the viewport. `radius-xl`, with the glow ring from A2.5.
- **Title bar (36px):** a small tile mark, then the film title in Geist 500 13px, for example "1 · The choice you didn't say". On the right are **Windows-style** minimise, maximise, and close glyphs in `--ink-3`. This is a Windows app, so no traffic lights.
- **Body:** the scripted film scene (A12).
- **Caption bar:** a glass strip, 40px, along the bottom inside the frame. It holds the film's one sentence, so the story reads with the sound off.

### A9.5 Film carousel (the stage)

- **Stage:** `radius-stage`, Morning-haze gradient, inset 24px, height about 62vh.
- **Peeking neighbours (Détournement):** the previous and next films sit at the stage edges at 78% scale, 45% opacity, and 2px blur, cropped by the stage. Clicking one brings it to the centre (`dur-card`, `ease-out`).
- **Arrows:** round arrow buttons, vertically centred, 32px inside the stage edges.
- **Dots → progress pill:** four dots under the window. The active dot stretches into a 28px pill that fills with sky as the film plays, so it also works as the scrubber. Hovering a dot shows a small tooltip with the film title.
- **Controls:** ← and → when the stage has focus, swipe on touch, click the window to pause or play. No auto-advance (Part B §7 #3). Film 1 plays once, muted, on load.

### A9.6 Expand-and-stack cards (Screen 2)

- **At rest:** a 2×2 mosaic. Each card has one colour treatment (A10, Screen 2).
- **On hover, focus, or tap:** the chosen card takes about 62% of the width and the full height. The other three stack in a column on the remaining side, each showing only its title and first line, still clickable. This is a direct lift of Alibaba's grow-and-tuck.
- **Keyboard:** Tab moves between cards and focus expands the card. **Touch:** tap to expand. **≤768px:** an accordion with one card open at a time.

### A9.7 Chip sentence (from Détournement)

- A sentence in `body-l` with inline chips: white pill, 1px `--line`, chevron, `label` text. An unfilled chip has a dashed border.
- When the sentence is focused, it gets the glow ring.
- A chip opens a small popover list on desktop and the native select on mobile.
- The panel below the sentence updates live (`dur-ui` cross-fade). No network, no free text.
- **Where:** Screen 3 ("I'm on [Windows ▾] and I want [the desktop app ▾].") and Screen 4 ("I already pay for [ChatGPT Plus ▾].").

### A9.8 Logo chip

A 56px white circle with `shadow-1` and a 28px logo, as on Alibaba. On hover it shows a tooltip with the connection type ("Sign in with ChatGPT · uses your plan"). Show only logos that have a real connection path and a docs page.

### A9.9 Question card (product UI, reused on the site)

A white card, `radius-l`, with a 4px `--sun` bar on the left. A question in `title` size, 2–4 option chips, and one chip marked "Recommended" with a `--sun-tint` fill. A small readiness line at the bottom ("2 decisions left before building"). It appears in Film 1, on the Decide card, and on the 404.

### A9.10 Graph node and edge (Screen 6)

- **Node:** a compact **capsule**, 48px tall: white, 1px `--line` border, `shadow-1`, an 18px line icon (1.5px stroke) and a 15px medium label. No big square tiles: those read as a 2016 flowchart. **Selected:** an ink-filled capsule with white text and a soft baby-blue halo. A small (≈64px) halftone hand points at it.
- **Edge:** a thin 1.5px **solid** `--powder` line with no dashes and no arrowheads. While working, one small glowing sky dot travels along it every 1.8s. Edge labels ("depends on", "owns", "verifies") are 11px text in tiny white capsule tags sitting on the line.
- **Detail:** the selected node's note is a **popover anchored to the node** (with a caret), not a panel at the far side of the stage.
- **States:** working (sky), held (coral at 60%, dashes stop), stopped (all edges freeze, nodes desaturate by 30%).

### A9.11 Callouts (docs)

| Callout | Bar and tint | Use |
|---|---|---|
| Note | `--baby` / `--mist` | Background facts |
| Waits on you | `--sun` / `--sun-tint` | A decision the app will stop for |
| Checked | `--mint` / mint at 10% | What the check guarantees |
| Careful | `--coral` / coral at 8% | Something irreversible or costly |

### A9.12 Promise strip

One quiet horizontal strip with four items, separated by 1px `--line` vertical dividers (as in Alibaba's "Usage & Billing · API Keys · Token Plan" strip). 2×2 on mobile. Each item has a **flat mark**: a 28px circle with a 1px sky ring and a thin ink check. No gloss, bevel or wax texture, because a glossy 3D seal looks like 2016. Then one 15px sentence and "How we know →", linking to the doc that proves it:

- Nothing is sent until you press Send.
- It never switches to a paid key without asking.
- The worker can't edit the expected result.
- Your folder is never where the workers write.

### A9.13 Code block

`--cloud` fill, `radius-m`, Geist Mono, and a top-right label of the shell ("PowerShell", "ef") with a copy button. Line numbers only when there are more than 6 lines. Syntax colours come from the palette: strings `--mint-text`, keywords `--azure-text`, comments `--ink-3`.

### A9.14 Footer (the poster)

- An `--ultramarine` field with paper grain and two faint creases.
- A huge **"EF Harness"** wordmark in `--bubblegum-light`, Bricolage 800 at width 75 (or Bagel Fat One), cropped by the bottom edge. This is the *Groovy* poster as a sign-off.
- **Reveal footer:** the footer is fixed underneath the page, and the main content (with its last section's bottom corners rounded) scrolls up off it like a sheet of paper lifted from a poster (A18 #19).
- Above it, in white: Download · Docs · Changelog · Privacy · Licence, and "EF Harness, based on OpenCode (MIT)". The GitHub icon appears only once the repo is public.
- This is the only loud block on the whole site. Its colour does not appear anywhere else except the Build card.

---

## A10. Home, screen by screen

**The example project.** Every film, card, and graph on the home page uses the same small project: **"Corner Bakery orders"**. Two counter orders for the same table become one printed kitchen ticket. One story, told from every angle. The name is open (A16).

**The page is long on purpose, and the next step is never more than a screen away.** Each section ends with **one contextual next step**, a text link with an arrow, never a second yellow button:

| After | Next step |
|---|---|
| Inside the window | "See it on your own project → Download" |
| Screen 2 | "Try the bakery example, it ships with the app →" |
| Screen 3 | "Read the first-launch guide →" |
| Screen 4 | "Connect ChatGPT in two minutes →" (changes with the chip sentence) |
| Screen 5 | "Browse MCP, plugins, and skills docs →" |
| Screen 6 | The final call to action block |

**The signature animation for each screen** (details in A18):

| Screen | Its one big move |
|---|---|
| 1 Hero | The film carousel, plus a magnetic yellow button |
| Inside the window | The exploded window |
| 2 What it is | The before/after divider, the scroll-lit statement, and grow-and-tuck |
| 3 Get started | The ASCII redraw when you switch to the terminal |
| 4 Your model | The magnifying logo dock and the plan-share slider |
| 5 Your tools | None, on purpose. The calm before the finale |
| Promises | Stamps that flip |
| 6 Architecture | The curved sky wipe, the live graph, stacking cards |
| Final call to action and footer | Split-flap version number, then the footer reveal |

### Screen 1 — Hero (Morning haze)

```
 ┌───────────────────────────── nav pill ───────────────────────────────┐
                Describe it once. Watch it get built.           ← display-xl, centred
          A desktop app that builds the project you described.  ← body-l, ink-3
 ╭───────────────────────── hazy stage ────────────────────────────────╮
 │ ░prev░   (‹)  ┌──────── window card ────────┐  (›)   ░next░       │
 │ ░film░        │  1 · The choice you didn't say │       ░film░       │
 │               │      [ scripted scene ]        │                    │
 │               │  caption: one sentence         │                    │
 │               └────────────────────────────────┘                    │
 │                        ● ━━━ ● ●  (progress pill)                   │
 ╰─────────────────────────────────────────────────────────────────────╯
        [ ⊞ Download for Windows ]   [ irm <install-url> | iex  ⧉ ]
           ↑ sun yellow, 60px, magnetic     ↑ copy pill
        v0.1.0 · Windows 10/11 x64 · Release notes →        ← small, ink-3
        Open source (MIT) · Built on OpenCode · Runs on your machine   ← the facts line
        │ (the thread starts here)
```

- `<install-url>` and `v0.1.0` are placeholders until a release exists.
- **The facts line** replaces social proof: three facts, not testimonials (Part B forbids "trusted by"). When real reviews or stars exist, this line is where they go.

- The headline is **open** (A16). It must name the job, fit on one line at 1280px, and avoid hype.
- The small line under the buttons is the only version info on Screen 1. Detail lives on Screen 3.
- **OS detection:** on macOS, Linux, or a phone, the primary button still says "Download for Windows", and the small line becomes "You're on macOS. Windows is the only build today; the docs work everywhere." Honest, with no "coming soon" button.
- **Mobile:** the headline wraps to 2–3 lines. The stage becomes a full-bleed card at 4:5. The scene uses its mobile composition (A12.3). Neighbours, arrows, and the thread are hidden; swipe and the progress pill remain. The buttons stack, and the copy pill shows a short form ("Copy install command").

### Inside the window — the exploded view (Morning haze → Haze lifting)

The one sticky scrollytelling section. It bridges "watch the film" and "here is what it is".

- **Structure:** a 160vh section with a sticky 100vh stage. Scroll progress from 0 to 1 is read with `animation-timeline: view()`.
- **0 → 0.35:** a still of the app window (the same frame as the hero) **comes apart** into its five flat layers. The chat, a question card, the canvas, the board, and the check panel slide out to a fanned stack, offset in 2D like cards spread on a table, each tilted 0–2°. There is no perspective and no 3D.
- **0.35 → 0.7:** each layer gets a label on a thin leader line, drawn on (stroke-dashoffset), with one sentence: "Chat: nothing sends until Send", "Question cards: the decisions that change the build", "Canvas: point at a box", "Board: every worker, live", "Check: written before the code".
- **0.7 → 1:** the layers **slide back together** into the whole window, and the next-step link appears.
- **Reduced motion:** the fanned stack with its labels, static.
- **Mobile:** no sticky section. The five layers are a vertical list of small cards, each revealed on scroll.

### Screen 2 — What EF Harness is (Haze lifting)

- **Headline (two-tone, left):** "One chat. *A build that waits for your yes.*"
- **Before and after.** A full-width card (16:9, `radius 24` squircle) with a **draggable divider** (A18 #4):
  - **Left, "Just a prompt":** an agent chat that started coding at once. The code has `// TODO: refund rule?`, a button wired to nothing, and a hardcoded price. Ink-3, slightly desaturated.
  - **Right, "EF Harness":** the same request, with three decisions settled on question cards, a plan, and a mint "journey passed".
  - The divider has a round 44px handle with ‹ › arrows. It starts at 50% and nudges 8px left and right once when it enters view, to show it can be dragged. It responds to keyboard arrows (5% steps), drag, and click-to-jump.
- **Three short columns, numbered 01 02 03 in mono:** What we build · What you get · Why it matters (Part B §2 Screen 2, points 1–3). Each is 2–3 sentences.
- **The "Why it matters" paragraph is scroll-lit** (A18 #5). Its words start at 25% ink and light up to full ink one by one as it moves through the middle of the viewport, so the reader's eye is paced through the most important argument on the page.
- **The mosaic: four expand-and-stack cards.**

| Card | At rest | Grown | Capabilities it carries |
|---|---|---|---|
| **Decide** | A `--sun` field with a halftone hand holding a question-card sticker | A live question card. The visitor can tap an option and the readiness counter **split-flaps** from 2 to 1 ("1 decision left before building"). A brush arrow and the note "this one waits for you" | One conversation · Decisions with evidence |
| **Plan** | A white card with loose task tiles | The tiles slide and lock where their edges match into Phase 0 plus two waves. A "Start build" pill and an example estimate chip, labelled *example* | An architecture you can click · A plan before code |
| **Build** | An `--ultramarine` poster card with three lanes of white worker dots | Dots move along the lanes and a diff lands (`+12 −3`). A small "Pause this feature" toggle: one lane turns coral and holds while the others keep moving | Workers that cannot see the whole plan · Steer without stopping the rest |
| **Check** | A white card with a mint tint and a padlock sticker | The journey "two orders → one printed ticket" runs step by step to green. The expected-result panel shows a padlock and "the worker can't edit this" | A separate check · Your editor stays yours |

### Screen 3 — Get started (Clear morning)

- **Headline:** "Install it. *Four steps to your first question.*"
- **Chip sentence:** "I'm on [Windows ▾] and I want [the desktop app ▾]." The second chip switches between "the desktop app" and "the terminal".
- **The panel under it** (on the baby-blue band, glass card):
  - **Desktop:** the version, date, and "what changed →". The installer size, then the checksum in a copy pill. What's inside (window, background daemon, bundled worker engine, Git bundled). "Closing the window does not stop a build." System requirements in one line.
  - **Terminal:** the install line in a code block, then what `ef` opens.
  - **The ASCII redraw (A18 #8):** the panel shows a small picture of the app. When the chip switches from "the desktop app" to "the terminal", that picture is **redrawn in text characters**, row by row, top to bottom, over 450ms. It becomes the `ef` terminal UI in Geist Mono: same projects, same question card, drawn in box characters. Switching back redraws the window. This shows "same app, in your terminal" with no words needed.
- **The panel is a segmented control on narrow screens:** `Desktop | Terminal`, with a sliding thumb (the shared pill moves rather than jumping).
- **First launch:** four stops on the thread: **Install → Connect a model → Pick a folder → Answer the opening questions**. Each stop is a numbered node with a one-line description and a docs link. The thread line connects them.
- **Mobile:** the panel stacks, and the four stops run vertically.

### Screen 4 — Bring your own model (Open sky)

- **Headline:** "Bring your own model. *Plan, key, or this computer.*"
- **Chip sentence:** "I already pay for [ChatGPT Plus ▾]." The options are: ChatGPT Plus or Pro · GitHub Copilot · Cursor · an API key · nothing, I'll run it locally.
- **Three columns:** **A plan** · **An API key** · **This computer**. Each column is a white card with its logo chips, "what you already have", "what the app spends", and "how you connect". The column matching the chip sentence stays at full strength and the other two dim to 55%.
- **"How the connection actually works":** under the columns, a horizontal strip of 3–4 sticker steps for the selected path. For ChatGPT: *Your browser opens OpenAI → You approve your plan → The app checks the permission → Calls go as you*. It ends with a sun-tinted note: "When the plan runs out, work pauses. It never switches to a paid key on its own."
- **"What we don't offer":** a dashed-border note card in `--ink-3`, listing the three refusals from Part B. It is calm, not red, because a refusal is a fact, not an error.
- **Logo dock:** the logo chips in each column sit in a row that **magnifies under the cursor**, like a dock (A18 #12). The chip under the cursor scales to 1.3, its neighbours to 1.12, and the rest stay at 1. On touch, tapping a chip shows its tooltip instead.
- **Pacing note:** one paragraph with a **real range slider**: "Let builds use [——●———] 40% of my weekly ChatGPT plan." Dragging it updates a small bar chart of the week (Mon–Sun, tabular numbers): builds stop at the line, and "the rest stays yours". Pure client-side illustration, labelled *example*.
- **Progressive disclosure:** only the selected path's "how it works" strip is open. The others are one line each, with "Show how →".

### Screen 5 — Bring your own tools (High clouds)

- **Headline:** "Bring your own tools. *Built on OpenCode, so they already work.*"
- **Three white cards:** MCP servers · Plugins · Skills. Each has a small halftone sticker (a plug, a puzzle piece, a folded `SKILL.md` page) and the sentence from Part B.
- **Logo row:** documented integrations only, as logo chips.
- This is the quietest section on the page. It has no motion except the reveal.

### Promise strip (Bright)

The four stamps from A9.12, centred, on plain white, between Screen 5 and Screen 6. This is the turn from "what you get" to "how it works".

- **Flip (A18 #15):** on hover, focus, or tap, a stamp **flips flat**. It squeezes to 0 width with `scaleX` and opens on its back face, which holds "How we know: …" plus the docs link. 2D only, 320ms total.
- The stamps "press" onto the page when they enter view, with the sticker slap from A6.1, 80ms apart.

### Screen 6 — The architecture (Clear sky)

```
 ╭──────────────────────────── clear stage ───────────────────────────╮
 │   How it works. One chat in front, one writer behind.              │
 │                                                                     │
 │  (You) ──▶ (Decisions) ──▶ (Plan) ──▶ (Workers) ──▶ (Check)  ┌─────┐│
 │    ↑ the thread arrives here                  ✋ halftone hand │side ││
 │                                                               │note ││
 │      [ Change your mind ]   [ Stop ]                          └─────┘│
 │                                       Read the architecture →        │
 ╰─────────────────────────────────────────────────────────────────────╯
```

- The thread line from the hero **enters the stage and becomes the first edge** of the graph.
- **Stage look:** a straight top edge with 36px squircle corners. A very soft gradient from white to mist to baby blue at the bottom, plus one diffuse sky glow behind the graph and a faint dot grid (1px dots every 24px at 8%), like a canvas. It should **not** be a saturated blue field.
- **Five nodes:** You · Decisions · Plan · Workers · Check, as capsules on one horizontal line (A9.10). Selecting one (by hover, focus, or tap) opens a popover anchored under it: what it is, one sentence, and which docs chapter explains it.
- **Controls:** "Change your mind" and "Stop" sit together in **one segmented control** (a white capsule with two segments, 40px tall), centred under the graph. They are not two heavy outlined buttons.
- **Change your mind:** the Plan→Workers branch for one feature turns coral and holds, while the other worker dots keep flowing. The side note reads "Affected tasks hold. The others finish their step. Undo is a new change."
- **Stop:** every edge freezes in the same frame and the nodes desaturate. The side note reads "Stop goes straight through. No model in the way." The button becomes "Resume".
- **Curved wipe in (A18 #17):** the clear stage enters with its top edge **curved like a horizon** (`clip-path: ellipse(…)`). The curve flattens to a straight rounded edge as the stage reaches the top third of the viewport. The weather visibly changes from hazy to clear.
- Below the graph, the five teaching points from Part B §2 Screen 6 as **stacking cards** (A18 #16). Each card is `position: sticky` at a top offset 16px lower than the last, so they pile up like a deck as you scroll. Then "Read the architecture →", which shows a small **preview of the docs page** on hover (A18 #18).
- **Mobile:** the nodes stack vertically, the side note opens as a bottom sheet, and the two buttons stay. The stacking cards become a plain list.

### Final call to action (Bright, then into the poster)

- Centred on white: "Your next project, *decided before it's built.*" (two-tone, `display-l`).
- **The biggest button on the site:** sun yellow, 64px tall, "⊞ Download for Windows". Under it, the copy pill with the terminal line.
- The version number is a **split-flap display** (A18 #14). The digits flap into place once when the block enters view, for example "v0.1.0 · 2026-12-20".
- The nav pill goes back to ink here (the yellow baton, A9.1).

### Footer (Poster)

As in A9.14, revealed from underneath.

---

## A11. Other pages

### Download

- **Header:** a Clear-morning band. "Download EF Harness. *Windows, or your terminal.*"
- **Installer card (glass, large):** version, date, size, and checksum (copy pill). The big yellow "Download for Windows" button (the only yellow on the page), with the version as a split-flap. What's inside, and requirements.
- **Terminal card:** the copy command and the version it installs.
- **Previous versions:** a hairline table (version, date, one line) with the last 5 versions and a link to the Changelog.
- **First launch:** the same four stops as Home Screen 3.
- **Uninstall note:** a Note callout. "Uninstalling keeps your repositories."
- The OS-detection line appears here too.

### Docs

- **Engine:** Astro Starlight, restyled with these tokens (A14).
- **Shell:** the shared nav. Left sidebar 264px with the groups from Part B §4.4. Content up to 720px. A right on-page TOC 220px with a scroll-spy sky dot. A thin mist band behind the page title.
- **Page anatomy:**
  1. The title (`display-m`) is the task ("Connect ChatGPT").
  2. One lede sentence.
  3. An optional **"In the app"** frame: the same window chrome at small size, holding a real screenshot.
  4. Steps as a numbered list, with a thin thread line linking the step numbers.
  5. Edge cases as callouts.
  6. Previous/next cards.
- **Every page:** a "Copy page as Markdown" button, an edit-history date, and "Based on OpenCode" in the footer of the docs column.
- **Search:** Ctrl K opens a glass modal with results grouped by section and keyboard navigation.
- **`/docs/llms.txt`** and per-page `.md` endpoints, so visitors can paste our docs into their own agents.
- **Dark mode:** not in v1. A "Night sky" docs theme is **open** (A16).

### Changelog

A vertical timeline drawn with the thread. Each release is a card with a version chip (mono), the date, and grouped lines: **Added** (sky dot), **Changed** (baby dot), **Fixed** (mint dot), **Removed** (coral dot). The newest release is expanded and older ones are collapsed.

### About and Licence

A plain reading page. A "Built on OpenCode" credit block with the MIT notice in a code-style box, a short "What we added" list (planning, question cards, architecture, budget, sandbox, verifier), and a link to OpenCode.

### Privacy

- One diagram: **Your machine** (a big soft cloud) on the left, **Your model provider** on the right, and a dashed line between them.
- A list of data items, each tagged **stays here** or **goes to your provider**: chat text sent to the model, project files a task needs, secrets (*never*: OS vault), and telemetry (whatever is true at release).
- Hovering an item highlights where it lives in the diagram.

### 404

A small hazy cloud and a question card: "**This page was never decided.** Where did you mean to go?" The chips are Home · Docs · Download, and Home is marked "Recommended". Bubblegum is allowed here.

---

## A12. The films, as scripted scenes

### A12.1 Why scripted

The app's UI will change. Scripted HTML scenes are made of real DOM elements and play on a small timeline:

- They stay sharp at any size and weigh kilobytes, not megabytes.
- Their text is real text, so it can be read, translated, and found by search.
- A label change is a text edit, not a re-render.
- They can be **re-laid out for mobile** instead of cropped.

A recorded video can still be made from the same scene for social posts.

### A12.2 Scene rules

- Each film is 20–35 seconds, with 4–6 beats. It plays once and holds on its last frame. A replay icon appears in the caption bar.
- UI inside the scene uses the app's real look: the white, clean product UI. **Pop-ups are stickers:** they slap on with `ease-sticker`, carry a white outline, and sit at a slight angle.
- At most one brush arrow and one Caveat note per film, on the beat that matters.
- A cursor is the halftone hand on "point" beats and a normal pointer everywhere else.

### A12.3 Storyboards (example project: Corner Bakery orders)

**Film 1 — The choice you didn't say**

| t | Beat |
|---|---|
| 0s | The chat. A long dictated message streams in about orders, tables, and the kitchen printer |
| 6s | Dictation pauses. A sticker appears: "paused · not sent". The cursor hovers over nothing |
| 10s | The user presses **Send** |
| 13s | A question card slides up: "Can a customer change an order after it's printed?" with three options, one marked Recommended. A brush arrow and the note "this one waits for you" |
| 20s | The user picks an option. The readiness line updates: "2 left before building" |
| — | Caption: *You can talk for an hour and still leave a choice unsaid. EF Harness asks the one that changes the build.* |

**Film 2 — Point at it**

| t | Beat |
|---|---|
| 0s | The canvas beside the chat, with the bakery architecture as boxes |
| 4s | The halftone hand selects **Print queue** and the box gets the glow ring |
| 8s | The user types "merge orders from the same table" |
| 13s | A change-summary sticker appears: "Moves: 2 tasks · Keeps running: 5 · New rule: 1" |
| 19s | Apply. Two boxes reflow, and the rest stays put |
| — | Caption: *The architecture is something you can point at, and change without starting over.* |

**Film 3 — Start build is a decision**

| t | Beat |
|---|---|
| 0s | The plan preview: Phase 0, two waves, the crew, and an estimate chip |
| 6s | The cursor reaches **Start build** and presses it. The button settles to "Building" |
| 9s | The board appears with lanes and sky worker dots moving |
| 16s | A diff sticker lands: `print_queue.ts +12 −3` |
| 22s | One lane shows "waiting on you" in sun. The others keep moving |
| — | Caption: *Nothing is built until you say so. Then you can watch every piece.* |

**Film 4 — A green task is not a finished feature**

| t | Beat |
|---|---|
| 0s | Four task chips, all mint: "passing" |
| 4s | A separate check starts the journey: two orders, table 4 |
| 9s | The result is two printed tickets. It turns coral and is attributed to "Print queue · merge rule" |
| 15s | A fix lands. The check re-runs and gives **one ticket** in mint |
| 21s | The expected-result panel shows a padlock sticker. A brush arrow and the note "the worker can't touch this" |
| — | Caption: *Four passing tasks aren't a working feature. A separate check runs the real journey.* |

### A12.4 Fallbacks

- If JavaScript is off, or the scene fails, the window shows the film's **final frame as a still image** plus the caption. The layout never collapses.
- With reduced motion, the window shows the final frame plus a numbered list of the beats.

---

## A13. Accessibility

- Contrast follows A2.4. Every text pairing is AA at minimum, and body text aims for AAA.
- Everything that works on hover also works on focus and on tap. Nothing is hover-only.
- The carousel is a labelled region with "Film 2 of 4" announced. Arrows have labels, and each film has a text alternative (its caption plus its beats).
- Chip sentences are real `<select>`-backed controls with a visible label for screen readers ("Your platform").
- The graph buttons announce state changes ("Paused: Print queue. Other work continues.").
- Colour is never the only signal. Held has a pause icon, checked has a check icon, waiting has a dot plus text.
- Focus order follows reading order. A skip link goes to the main content.

---

## A14. Performance and stack

- **Stack:** Astro (static output) for the marketing pages plus **Starlight** for the docs, sharing one token file. Interactive pieces (stage, cards, chip sentences, graph) are small islands in vanilla TypeScript or Solid.
- **Budgets for the home page:**
  - LCP ≤ 1.8s on mid-range mobile over 4G. The LCP element is the headline, not the film.
  - CLS = 0.
  - JS ≤ 90 KB gzipped in total.
  - Fonts ≤ 140 KB.
  - Each film scene ≤ 25 KB plus its sticker images.
- **Loading:** only the active film's scene loads first. Neighbours load on idle or when an arrow is hovered or focused. Stickers are WebP or AVIF with alpha, or SVG.
- **The sky** is CSS only: gradients plus scroll-driven animation. Browsers without `animation-timeline` get the static per-section gradients, which is still correct.
- **Analytics,** if any, are privacy-respecting and cookieless, which keeps us consistent with the Privacy page.

---

## A15. Voice

- Short, concrete, second person. "You describe it. It asks what's missing."
- Concrete nouns over adjectives: "two orders become one printed ticket", not "seamless order handling".
- Never use: revolutionary, seamless, supercharge, 10×, magic, unleash.
- Headlines are two-tone where possible. Buttons are verbs ("Download for Windows", "Copy", "Read the architecture").
- A refusal is stated calmly as a fact ("We don't take a Claude Pro login into the app."), never as an apology.

---

## A16. New open choices

| # | Choice | Default if nobody picks |
|---|---|---|
| A1 | Hero headline | "Describe it once. Watch it get built." Alternatives: "Say what you want. Settle what matters. Ship it." / "A build that asks before it guesses." |
| A2 | Logo mark | The four-triangle tile (A5.4) plus the wordmark |
| A3 | Footer wordmark font | Bricolage 800 at width 75. Bagel Fat One if we want full *Groovy* |
| A4 | Films: scripted scenes or video | Scripted scenes, with video exported from them |
| A5 | Example project name | "Corner Bakery orders" |
| A6 | Bubblegum pink | Keep it, limited to the footer, stickers, and the 404 |
| A7 | Slow ambient fog drift in the hero (60s loop) | Off. The sky moves only with scroll |
| A8 | Docs "Night sky" dark theme | After v1 |
| A9 | Thread line on desktop | On |
| A10 | The single accent: sun yellow or sunrise pink | **Sun yellow**, because it already means "your move" in the app. Pink stays in the poster zone |
| A11 | Magnetic hero button | On, at 6px maximum, desktop only |
| A12 | "Inside the window" exploded section | In. If it feels like one effect too many after the films, it becomes a static labelled stack |
| A13 | The left side of before/after ("Just a prompt") | A generic, unnamed agent chat. We never name or mock a real product |
| A14 | Squircle radius multiplier | ×1.6, tuned by eye on the real components |

---

## A17. Build order

1. Tokens file (OKLCH colour, type, radius with squircles, shadow, motion) and metric-matched fonts. Set up the `design-refs/` folder.
2. Primitives with all states: buttons (all eight states, text roll), copy pill, chips and combobox, toast, tooltip, popover, segmented control, toggle, slider.
3. Nav (glass, hide/show, yellow baton), the reveal footer poster, and the sky layer with per-section states.
4. Home layout with every section, static, using film **stills**, section-end next steps, and the final call to action. This is shippable as a first version. Run the blur and greyscale tests here.
5. Screen 2: the before/after divider, scroll-lit text, and the grow-and-tuck mosaic (with the split-flap counter).
6. Screens 3 and 4: chip sentences, the ASCII redraw, logo dock, and plan-share slider. Promise stamps with the flat flip.
7. Screen 6: curved wipe, the graph with Change your mind and Stop, stacking cards, and the hover preview.
8. The thread line, then "Inside the window" (the exploded view).
9. Film scenes 1–4, one at a time, each replacing its still. Then the magnetic button.
10. The docs shell on Starlight with restyled components, search (modal, skeleton, empty and error states), and shared-element transitions. Then the Download, Changelog, About, Privacy, and 404 pages. OG images and icons.
11. The full A20 checklist at 1440, 768, and 375px, the reduced-motion pass, and the performance budget check.

---

## A18. Motion catalogue

Every animation on the site, in one place. Everything is **flat (2D)**. "CSS" means no JavaScript is needed. Every row has a reduced-motion fallback.

| # | Effect | Where | Trigger | Spec | Reduced motion |
|---|---|---|---|---|---|
| 1 | **Sky weather** | Whole home page | Scroll | Gradient stops on the fixed sky layer, interpolated per section through `view()` timelines. CSS | A hard switch per section |
| 2 | **Thread draw** | Hero → Screen 6, desktop | Scroll | A 2px sky SVG path with `stroke-dashoffset` tied to `scroll()`. It becomes the first graph edge. CSS | Drawn in full |
| 3 | **Flat cover flow** | Hero stage | Arrows, swipe, dots, clicking a neighbour | Centre at 1.0, neighbours at 0.78 scale, 45% opacity, 2px blur. No perspective. 520ms `ease-in-out`. Interruptible | Cross-fade |
| 4 | **Before/after divider** | Screen 2 | Drag, arrow keys, click | `clip-path: inset(0 calc(100% - var(--x)) 0 0)` on the right layer. The handle follows the pointer exactly, with no easing while dragging and 200ms `ease-out` on keyboard jumps. One 8px hint nudge on first view | Static 50% split, still draggable |
| 5 | **Scroll-lit text** | Screen 2 "Why it matters" | Scroll | Each word is a `<span>` whose opacity goes from 0.25 to 1 across the view timeline, offset per word. CSS | Full ink |
| 6 | **Text roll** | Primary buttons, nav links | Hover | The label is duplicated in the same box. On hover, both slide up by 100% (the first leaves, the copy arrives). 240ms `ease-out`. `aria-hidden` on the copy. CSS | Colour change only |
| 7 | **Magnetic button** | Hero yellow button only | Pointer within 80px, desktop, `(pointer: fine)` | The button translates toward the pointer by at most 6px, and the label by at most 3px (parallax inside the button). It springs back in 300ms on leave | Off |
| 8 | **ASCII redraw** | Screen 3 panel | Chip switches desktop ↔ terminal | A pre-made character grid (about 60×18) reveals row by row, with a 25ms delay per row. Characters scramble through `░▒▓` once before settling. Geist Mono, `--ink-2` on `--cloud` | Instant swap |
| 9 | **Exploded window** | "Inside the window" | Scroll (sticky) | Five layers translate in Y and X to a fanned stack (0–2° rotate), labels draw on, then the layers reassemble. `view()` timeline. CSS | The static fanned stack |
| 10 | **Grow-and-tuck** | Screen 2 mosaic | Hover, focus, tap | `grid-template-columns` and `grid-template-rows` transition, 520ms `ease-in-out`. The grown card's contents fade in at 120ms delay and don't slide. CSS | Instant |
| 11 | **Sticker slap** | Film pop-ups, stamps, Screen 4 steps | Enters view or beat | Scale 1.06→1, rotate +2°→rest, `ease-sticker`, 280ms, with a tiny shadow tighten. CSS | Appears |
| 12 | **Dock magnification** | Logo chip rows (Screens 4, 5) | Pointer move, desktop | Scale from distance to the pointer: 1.3 at the chip, 1.12 at neighbours, 1 elsewhere. The row grows its gap so chips never overlap. `requestAnimationFrame`, transform only | Off. Tooltips remain |
| 13 | **Brush draw-on** | Every brush arrow and underline | Enters view | An SVG brush path with stroke-dashoffset over 600ms `ease-out`. The Caveat note fades in after 200ms. CSS | Drawn |
| 14 | **Split-flap** | Decide card counter, final call-to-action version, Download page version | Enters view, value change | Each digit is a top and bottom half. The top half folds down with `scaleY` (flat, no perspective), 90ms per flap, about 4 flaps per digit, tabular figures | Final value |
| 15 | **Flat flip** | Promise stamps | Hover, focus, tap | `scaleX` 1→0 (140ms `ease-in`), swap face, 0→1 (180ms `ease-out`) | Back face shown under the front, no flip |
| 16 | **Stacking cards** | Screen 6 teaching points | Scroll | `position: sticky; top: calc(96px + var(--i) * 16px)`. Each card underneath dims to 92% and scales to 0.98 as the next covers it (`view()` timeline). CSS | A plain list |
| 17 | **Curved wipe** | Screen 6 stage entry | Scroll | `clip-path: ellipse(…)` with the top edge curved down **4vh at most**, flattening to straight by the time the stage is 15% into view. At rest it is always straight. A visible wave divider is a 2016 tell (A21). CSS | Straight edge |
| 18 | **Hover preview** | "Read the architecture →", docs links on the home page | Hover or focus, desktop | A 280×175 screenshot card of the target page grows from the link (origin-aware) at 160ms, follows the pointer horizontally within ±40px, and closes on leave | Off |
| 19 | **Reveal footer** | Every page | Scroll to end | The footer is `position: sticky; bottom: 0; z-index: -1`. The main content has a bottom margin the height of the footer, plus 36px rounded bottom corners. CSS | The same (it's scroll, not animation) |
| 20 | **Progress pill** | Carousel dots | Film plays | Pill width 8→28px (`dur-ui`), then the fill runs linearly with the film's time | Pill shows, no fill |
| 21 | **Shared-element morph** | Mosaic card → its docs chapter; hero installer → Download page installer card; changelog card → release page | Navigation | Cross-document View Transitions with matching `view-transition-name`. 400ms `ease-in-out`. The rest of the page cross-fades | Cross-fade |
| 22 | **Copy morph** | Every copy pill and copy button | Click | Optimistic: the icon morphs to a check at once (160ms). The label becomes "Copied". A toast for longer messages. Rolls back with an inline fallback if the clipboard write fails | Icon swap |
| 23 | **Graph flow / hold / stop** | Screen 6 | Running, buttons | One glowing dot travels each solid line every 1.8s. Hold: that branch's dot slows to a stop over 400ms and the branch turns coral. Stop: all edges freeze within one frame, and nodes desaturate over 200ms | Static states with icons |
| 24 | **Skeleton shimmer** | Docs search results, hover preview | Loading | A flat `--mist`→`--paper` sweep at 1.4s linear, shown only after 150ms so fast loads never flash it | Static skeleton |
| 25 | **Toast** | Copy (long), errors | Event | Slides up 12px and fades in (`ease-out` 200ms), out 160ms. **The timer pauses while hovered or focused** | Fade |
| 26 | **Nav glass and hide** | Every page | Scroll | Glass after 80px. Hides on scroll down past 400px and shows on scroll up (280ms) | Always shown |
| 27 | **Reveal on enter** | Section content | First entry into view | 16px rise and fade in, 50ms stagger, 400ms cap, once | Shown |

**Budget:** at most **one** "big" effect (#3, 4, 8, 9, 10, 16, 17, 23) in view at a time, which the per-screen table in A10 guarantees. Effects 1, 2, 19, and 27 are ambient. The rest are micro-interactions.

**Tooling:** CSS first (scroll-driven animations, transitions, View Transitions, `@starting-style` for elements entering the DOM). Small vanilla TypeScript for #3, 4, 7, 8, 12, 14, 18, 23. No animation library is required. If springs feel stiff, add Motion (motion.dev, about 4 KB for `animate`) and nothing heavier.

---

## A19. Component inventory

The common UI patterns, checked one by one: which we use, where, and how.

| Pattern | Used? | Where | Notes |
|---|---|---|---|
| **Bottom sheet / drawer** | Yes | Mobile: graph side note, chip selects, nav menu | Drag handle, snaps at 50% and 90%, `env(safe-area-inset-bottom)` padding, swipe down to close, focus trapped |
| **Modal dialog** | Yes | Docs search (Ctrl K) | `<dialog>`, glass, scale 0.98→1 from centre, Esc closes, focus returns to the trigger |
| **Toast** | Yes | Copy confirmations, clipboard failure | Bottom-centre, auto-dismiss after 4s (plus 1s per 10 words), pauses on hover/focus, `aria-live="polite"` |
| **Mega menu** | **No** | — | Three nav links don't need one. The docs sidebar does that job |
| **Popover** | Yes | Chip sentence options, hover previews | Origin-aware, anchored with CSS anchor positioning, flips at viewport edges |
| **Tooltip** | Yes | Logo chips, carousel dots, graph edges | 400ms delay in, 0 out. Shown on focus too. Never the only place a fact lives |
| **Hamburger** | Yes, mobile only | Nav | It's a labelled "Menu" button, not just three lines |
| **Accordion** | Yes | Mobile mosaic, changelog history, docs edge cases | One open at a time on the home page, several allowed in docs. A chevron rotates 180° |
| **Stepper** | Yes | First launch (Screen 3, Download), docs how-tos | The four stops on the thread. The current step is in sky and done steps have a check |
| **Segmented control** | Yes | Desktop/Terminal (mobile Screen 3, Download), docs code tabs (PowerShell / `ef`) | A sliding thumb that moves between options. Remembers the choice across docs pages |
| **Toggle switch** | Yes | Build card "Pause this feature" | A coral thumb when on, and a label that changes ("Paused") so colour isn't the only signal |
| **Carousel** | Yes | Hero films | A11y: region role, "Film n of 4", no auto-advance |
| **Range slider** | Yes | Screen 4 plan share | Large 28px thumb, tabular-number value bubble, arrow keys move 5% |
| **Chips** | Yes | Chip sentences, question-card options, version/OS badges | Selected: ink fill. Recommended: `--sun-tint` |
| **Combobox** | Yes | Chip-sentence chips | ARIA combobox + listbox, type-ahead, Enter selects |
| **Breadcrumbs** | Yes | Docs pages | "Docs / The build / Read a plan preview". The last crumb isn't a link |
| **Skeleton screen** | Yes | Search results, hover previews | Same shapes as the real content, so nothing jumps when it arrives |
| **Pagination** | Yes, as prev/next | Docs, changelog | Cards with the destination title, not "Page 2" |
| **Badges** | Yes | "Recommended", "example", "Windows only", "new" in the changelog | Small (`label`), pill, never more than one per card |
| **Empty state** | Yes | Search with no results, changelog filter | A small question card: "Nothing matched. *Did you mean…*" plus chips. It never shows a blank panel |
| **Error state** | Yes | Search failure, scene failure, clipboard failure | A reason in plain words, plus **Retry**. Never an endless spinner |

---

## A20. UX details and QA checklist

Small details that separate a polished site from a template. Every item is a release check.

**Touch and pointer**

- [ ] Every target is at least **44×44px**, even when it looks smaller. Carousel dots, copy icons, close buttons, and chip chevrons grow their hit area with an invisible `::after` (`inset: -12px`).
- [ ] Hover styles are wrapped in `@media (hover: hover) and (pointer: fine)`, so a tap on a phone doesn't leave a stuck hover.
- [ ] Nothing is hover-only. Everything is also reachable by focus and tap.
- [ ] Things that act look like they act. Chips have chevrons, the divider has a handle, cards have an arrow, draggable things show `cursor: grab`.

**Paint and layout**

- [ ] **No theme flash:** `<meta name="color-scheme" content="light">` now. When docs get a dark theme, an inline `<head>` script sets the theme before first paint.
- [ ] **No layout shift:** every image, sticker, screenshot, logo, and film still has `width` and `height` or `aspect-ratio`. The film stage reserves its height. Font fallbacks are metric-matched (A3.3). Target CLS = 0.
- [ ] **Anchor links don't hide under the nav:** `html { scroll-padding-top: calc(var(--nav-h) + 24px) }`, and `scroll-margin-top` on docs headings.
- [ ] **Safe areas:** bottom sheets, toasts, and anything near screen edges respect `env(safe-area-inset-*)` on phones with notches.

**Forms and input**

- [ ] Every input lives in a real `<form>`, so **Enter submits** (docs search, and any future signup).
- [ ] **Validate on blur, not while typing.** Show an error only after the person leaves the field, then re-check live once they're fixing it.
- [ ] An error message sits under its field, linked with `aria-describedby`, and keeps the typed value.

**Waiting and failing**

- [ ] **No spinner spins forever.** Every request has a timeout (8s) and then an error state with a **Retry** button.
- [ ] Prefer nothing to wait for. Version, date, size, and checksum are baked in at build time. The search index is local (Pagefind, which Starlight uses).
- [ ] Skeletons appear only after 150ms, so fast loads never flash.
- [ ] **Toasts pause while hovered or focused**, and can be dismissed.
- [ ] Copy is optimistic: it shows success at once and falls back to "Press Ctrl+C" with the text selected if the clipboard is blocked.

**Type and colour**

- [ ] Headlines are balanced and body text is "pretty" (no widows).
- [ ] Line length is 62–70ch.
- [ ] Tabular figures on all changing or aligned numbers.
- [ ] **Accent count:** yellow on 3 elements per screen at most, and one yellow button in view.
- [ ] **Blur test:** a 24px-blurred screenshot shows three calm zones.
- [ ] **Greyscale test:** the primary button still reads.
- [ ] All text pairs meet AA (A2.4). `prefers-contrast: more` darkens `--line` and `--ink-3`.

**Motion**

- [ ] Enter and exit use ease-out. No double animation. Hover scale ≤ 1.02.
- [ ] Every effect in A18 has its reduced-motion fallback, checked with the OS setting on.
- [ ] Only one big effect is in view at a time.
- [ ] Animations use `transform` and `opacity` only (plus `clip-path` where listed). Nothing animates `width`, `top`, or `box-shadow` per frame, except the deliberate grid transition.

**Keyboard and screen readers**

- [ ] Tab moves through the whole page in reading order, with a visible focus ring everywhere.
- [ ] There's a skip link. Esc closes every overlay, and focus returns to what opened it.
- [ ] State changes are announced (graph, copy, carousel).

---

## A21. What we won't do

These effects were considered and left out. Most are 3D, which we don't want. The rest are decoration that teaches nothing, or that costs too much speed or accessibility.

| Effect | Why not |
|---|---|
| Particle portrait, 3D depth-map parallax, spiral/orbit gallery | 3D. Heavy WebGL for something that says nothing about the product |
| Holographic card, liquid metal, gradient prism with a 3D bend | 3D sheen. Fights the calm sky |
| Liquid distortion between sections | WebGL, and it turns a clean UI blurry exactly where people read |
| "Venom" tendril button, cursor trail | Gimmicks that pull attention off the one action |
| CRT effect | Dark, retro, and against the light-sky theme. The ASCII redraw gives the terminal its character instead |
| Image sequence on scroll | Hundreds of frames, which breaks the speed budget. Scripted scenes do this job |
| Zoom-through (each image opens inside the last) | Disorienting, and close to scroll-jacking |
| Horizontal scroll sections | They capture the wheel, so the page stops behaving like a page |
| Auto-playing everything | One film plays once. Everything else waits for the visitor |
| **"2016 tells"**: glossy or bevelled icons and seals, wave or swoosh section dividers, saturated full-bleed blue gradients, big square icon tiles in a flowchart row, dashed lines with arrowheads, 2px outlined buttons, sparkle stars | They date the page instantly. Our equivalents are flat ring marks, straight squircle edges, a soft white-to-mist sky, capsule nodes, thin solid lines with a travelling dot, segmented controls, and no decoration |

---

## A22. Sharing and metadata

- **Open Graph image (1200×630):** the Morning-haze sky, the window card showing Film 1's final frame (the question card), and the headline in Bricolage on the left. The tile mark sits bottom-right. No small text, since it must read as a 300px thumbnail.
- **Per docs page:** an OG image generated at build time. The page title in `display-m` on a mist band, the section name in `--ink-3`, the tile mark.
- `og:title`, `og:description`, `twitter:card = summary_large_image`, canonical URLs, sitemap, and `robots.txt`.
- **Icons:** the tile mark as an SVG favicon (with a light/dark variant), a 32px PNG, a 180px Apple touch icon, and a 512px maskable icon.
- `<meta name="theme-color" content="#F6F9FC">`, so the mobile browser bar matches the cloud.
- **Titles:** "EF Harness — a desktop app that builds the project you described" for Home, and "Connect ChatGPT · EF Harness Docs" for docs pages.
- `/docs/llms.txt` plus a `.md` version of every docs page (A11).
- **Privacy:** no third-party trackers. If we have analytics, they are cookieless, which means no cookie banner and keeps the Privacy page honest.

---

## A23. Where the UI lessons landed

Lessons collected from short-form UI videos (2026-12-09 pass), mapped to where each one is now in this plan.

| Lesson | Where it lives |
|---|---|
| A landing page should be long, with a big CTA, repeated after every section | A10 section-end next steps, the final CTA block, the yellow baton (A9.1) |
| Show stories and benefits, not a bare feature list | Films (A12), before/after (A10 Screen 2), the mosaic carries features *inside* stories |
| Proof sells, and pages with reviews convert far better | The facts line now, and a reserved slot for real reviews and stars later. We do not fake any (Part B §0) |
| Squircle corners, `corner-shape: squircle` | A4.1 |
| Nested radius = outer − padding | A4.2 |
| 60/30/10, accent on ≤3 elements, tinted greys, the blur test | A2.2, A2.1, A20 |
| "Cold and quiet, plus one warm spark = sunrise" | Sun yellow as the single accent (A2.2) |
| Ease-out for enter/exit, don't double-animate, hover 2% | A6.1 |
| Exploded component on scroll | "Inside the window" (A10), A18 #9 |
| Before/after drag divider | Screen 2, A18 #4 |
| Image accordion (one opens, the rest compress) | The grow-and-tuck mosaic, A18 #10 |
| ASCII animation | The terminal redraw, A18 #8 |
| Text roll, magnetic button, stacking cards, scroll text reveal, split-flap, cover flow, dock magnification, flip, hover preview, reveal footer, curved wipe, brush stroke | A18 #6, 7, 16, 5, 14, 3, 12, 15, 18, 19, 17, 13 |
| 3D parallax, particles, holographic, liquid, venom, CRT, spiral gallery | Rejected, A21 |
| Hit areas, theme before paint, aspect ratios, form + Enter, scroll-margin, validate on blur, error + retry, pause toasts on hover, OG image | A20, A22 |
| Tabular numbers, layout shift, tracking, optimistic update, x-height, touch targets, leading, origin-aware, OKLCH, widows, safe area, stagger, line length, affordance, combobox, interruptible, progressive disclosure, shared-element transition | A3.3, A6.1, A2.1, A19, A20, A18 #21 |
| Give designers and agents real references instead of letting them guess | A24 |

---

## A24. Reference library

- Keep a `design-refs/` folder beside the site's source, with one screenshot per pattern we copy (the Alibaba stage, the mosaic, the copy pill, the *Groovy* poster, the *Détournement* carousel and chip sentence) and a two-line note on **what to take and what to leave**, the same as A0.2.
- When an agent builds a component, its brief links the reference image **and** the matching section of this plan, so it builds from what good looks like instead of guessing.
- Useful browsing sources for new references: Godly, Land-book, Mobbin, Refero, Awwwards. Save the screenshot into `design-refs/`. Don't hotlink.
- After each build step, the agent screenshots its own page at 1440, 768, and 375px widths and checks it against A20 before handing it over.

---
---

# Part B — Content plan (2026-12-07, unchanged)

# EF Harness website — what to include, and where

- **Status:** Working content plan. Started 2026-12-07 from Ayush's pass over opencode.ai and Alibaba Cloud Model Studio.
- **This file is the list of what the site and the docs must contain, and which screen each piece lives on.** Visual production (the four films, final type, motion) comes later. Decisions already made are written as decisions. Open choices are marked **open**.
- **Sources looked at:** opencode.ai home (recorded 2026-12-06 23:59), opencode.ai docs index (`/docs/llms.txt`, V2), Alibaba Cloud Model Studio (`modelstudio.console.alibabacloud.com`, captured 2026-12-07 00:55). Product truth stays in `ef-harness/architecture.md`, `provider-connections.md`, and `unified-ef-opencode-fusion-plan.md`.

---

## 0. What the site is allowed to claim

EF Harness is a desktop app for one developer. They describe a project in one chat. The app asks the decisions that change the build, turns the answers into an architecture and a task plan, then builds with workers in isolated worktrees. A separate check accepts the work. The developer can watch, stop, and steer while unrelated work keeps going.

The app is a thin fork of OpenCode Desktop, with our backend (harnessd) started beside it. OpenCode's chat bar, connect screens, plugins, MCP, and skills stay. The planning, the question cards, the architecture, the budget, the sandbox, and the verifier are ours.

Words the first site should use:

| Use this | For |
|---|---|
| **EF Harness** | The product name, always |
| **A desktop app that builds the project you described** | The one-sentence job |
| **Built on OpenCode** | Credit, About, licence, and the tools section. OpenCode stays MIT-attributed. We do not use their logo as our mark |
| **Plan, subscription, or API key** | How a model is paid for. These three are different, and the page says which is which |

Words to hold back until a build exists: "trusted by", customer logos, mobile app, enterprise SSO, a hosted team console, macOS and Linux downloads.

There is no social-proof strip on v1.

---

## 1. Site map

The marketing site and the docs are one site, two kinds of page.

| Area | Job | In the top nav on day one |
|---|---|---|
| Home | The story, the download, what we deliver, how models and tools connect, the architecture in brief | Logo → Home |
| Download | The Windows build, the terminal install, versions, checksums | Yes |
| Docs | The manual. Long, searchable, finished | Yes |
| Product | Optional later. Until it exists, Home carries the product story | No |
| Changelog | One page of releases, linked from Download and the footer | Footer |
| Licence and About | MIT credit to OpenCode, what we added | Footer |
| Privacy | What stays on the machine, what a model provider receives | Footer |

OpenCode's own nav also has Data, Console, Models, Subscriptions, and Enterprise. Those are their hosted business (OpenCode Go, team console, SSO). We do not copy those pages. Model connection is a section of Home plus a docs chapter, not a separate "Subscriptions" product.

---

## 2. Home, from top to bottom

The page is a light cloud: white ground, soft blue air. Section 6 describes that look. The order below is the page order.

### Screen 1 — Window and the two downloads

This is the first viewport.

- A single **window card**, slightly landscape, covering about **50–70% of the screen height**. It sits in the cloud, with room around it. It is one window, not a row of product cards.
- Inside the window, **four edited films**. Each film is a short story of one problem the app solves, with interface pop-ups cut into the picture. The viewer moves between the four (arrows and dots, same control idea as the Alibaba stage). Scrolling the page does not skip the films; the films have their own control.
- Beside or under the window, two actions only: **Download for Windows** and **Install in the terminal**. These are the simple buttons. Version numbers, checksums, and the other install lines live on screen 3 and on the Download page.
- No "trusted by" row. No Desktop / Terminal / Mobile / SDK card row on this screen. OpenCode puts that row in the hero. We keep the two download actions here and move the explanation of each surface down.

**The four films (working storyboard — open until the cuts exist):**

| # | Story | What the picture has to show |
|---|---|---|
| 1 | You can talk for an hour and still leave a choice unsaid | Chat, then a question card that asks one concrete gap. A pause in dictation does not send |
| 2 | The architecture is something you can point at | The canvas beside the chat. A box is selected. The change summary lists what moves and what keeps running |
| 3 | Start build is a decision, then the work is visible | Plan preview, the Start build action, then the board or the office with workers moving while a diff lands |
| 4 | A green task is not a finished feature | A separate check running the journey (two orders become one printed row). The worker does not edit the expected result |

Each film needs a title in the window chrome and one sentence under the window, so the story is readable with the sound off.

### Screen 2 — What EF Harness is

OpenCode's "What is OpenCode?" block is the right kind of section: a plain definition, then a grid of capabilities. Ours has to answer three things the OpenCode block does not answer, because OpenCode is the agent and we are the harness around it.

1. **What we are building.** One desktop app. One chat. Behind it, a build that only starts when the decisions for this scope are settled and the developer presses Start build.
2. **What we deliver.** A project that was specified, planned, built in isolated tasks, and accepted by a check written before the code. The developer's own folder is never the place workers write.
3. **Why that matters.** A coding agent will start writing while a money decision, a privacy decision, or a workflow is still vague. The harness keeps those decisions visible, asks the ones that change the build, and will not call four passing tasks a shipped feature.

Then a capability grid. These are the items, in this order:

| Item | Sentence |
|---|---|
| One conversation | Type or dictate. Nothing is sent until Send. Questions arrive as cards in the same window |
| Decisions with evidence | A recommendation can be accepted. A must-ask decision (purpose, money, personal data, identity, anything irreversible) stops and waits |
| An architecture you can click | Requirements, features, rules, and tasks are one graph. Point at a box and talk about that box |
| A plan before code | Phase 0, the task graph, the crew, and a cost and time estimate. The first build waits for Start build |
| Workers that cannot see the whole plan | Each worker gets the rules and contracts for its task, in its own worktree, with no direct internet |
| A separate check | Expected results are written first. The implementer cannot change them to pass |
| Steer without stopping the rest | Pause one feature. Unrelated tasks keep running. Stop goes straight through, with no model in the way |
| Your editor stays yours | Work in VS Code is not overwritten. "I fixed it myself" runs the same check |

The four-card hover from Alibaba (section 6) fits this grid if we ever collapse the eight items into four groups. Until that edit, the grid can be the quieter two-column list OpenCode uses. **Open:** eight quiet cells, or four hover cards. Default for the first design pass: four hover cards, grouped as **Decide**, **Plan**, **Build**, **Check**.

### Screen 3 — Get started

The same two downloads, now with the detail.

- Current version, release date, and what changed (one link to the changelog).
- **Windows desktop:** x64 installer. What is inside the install: the EF Harness window, the background daemon, the bundled worker engine. Closing the window does not stop a build.
- **Terminal:** the install line, then what `ef` opens (the same app's terminal UI, same projects, same sign-in).
- System requirements in one line (Windows version, RAM, a Git folder). Git is bundled; say that.
- First launch in four steps: install, connect a model, pick a folder, answer the opening questions. Link each step to the docs.
- Other platforms are listed only when a file exists. Empty "coming soon" buttons stay off the page.

### Screen 4 — Bring your own model

Heading sense: **bring your own model**. Three ways, one explanation.

| Way | What the person already has | What the app spends | How they connect |
|---|---|---|---|
| A plan | ChatGPT Plus or Pro, GitHub Copilot, Cursor | That product's allowance, not an API bill | Sign in with ChatGPT in the browser. Copilot device code, or an existing Copilot login. Cursor in the browser |
| An API key | OpenAI, Anthropic, Google AI Studio, OpenRouter, others | Per token | Paste the key. It is stored in the OS vault. Workers never see it |
| This computer | Ollama or LM Studio | Electricity and time | Detected if it is already running |

Logos sit with the row they belong to. The ChatGPT, Copilot, and API-key marks are the ones we can explain honestly on day one. A logo with no connection path does not go on this grid.

Under the grid, a short "how the connection actually works" for each shape. This is the part OpenCode's logo wall does not teach:

- **Sign in with ChatGPT.** The system browser opens OpenAI. The person approves use of their plan. The app checks that the plan-usage permission was granted. Calls go to OpenAI as that person. A weekly share can be set so the build does not take the whole Plus window. When the plan is exhausted, work pauses. It does not silently switch to a paid key.
- **Copilot.** A device code at GitHub, or the Copilot CLI login already on the machine. The app checks that the account has Copilot, then uses that seat.
- **Cursor.** Browser sign-in mints a key that expires (about 90 days). A reminder before it expires.
- **API keys.** Prefix tells us the provider. A model-list call checks the key without generating. Spend is dollars, with a project cap.
- **Local.** No account.

Say plainly what we do not offer, in the same section, so the logo wall cannot be misread:

- Claude is an API key, or the person's own Claude Code. We do not take a Claude Pro or Max login into the app.
- Gemini is an API key, or the person's own Gemini CLI, off unless they turn it on. We do not sign the app into a Gemini plan.
- OpenCode Go is OpenCode's subscription, billed by them. It is not required, and it is not "your ChatGPT plan".

A second note, one paragraph: several projects can share one plan, so the app paces itself. A 429 from a provider is a slow-down. A used-up plan parks the tasks on that connection and leaves the others running.

### Screen 5 — Bring your own tools

We ship OpenCode's tool surface, so this section stays. Three columns, same jobs as OpenCode's "Bring your own tools":

| Column | What to say |
|---|---|
| MCP servers | Connect a local or remote MCP server. The worker uses it inside the task's permissions |
| Plugins | Hook the app. Our own behaviour (the question cards, the office, the board, the canvas) is one plugin |
| Skills | A `SKILL.md` the planner can attach to a task. The skill is a method. The task file still holds the product rule |

Logos under this block, as on OpenCode: GitHub, Linear, Figma, Sentry, and the others only where we actually document the connection. A logo without a docs page waits.

### Screen 6 — The architecture, on the same cloud

Last major block on the home page. Same white and cloud blue. This is the place graphs are allowed to be the content, not a decoration under a dark card.

What this block has to teach, in order, without becoming the architecture document:

1. **One chat in front, one writer behind.** The window is the conversation. A single backend is the only thing allowed to change the project record.
2. **Two graphs.** One holds requirements, features, rules, tasks, and tests. One holds who is working, leases, and results. A line between them is typed: depends on, owns, verifies.
3. **The line from idea to landing.** Describe → ask the missing decisions → expand the spec → plan → the developer starts the build → workers → a separate check → the feature is wired and the journey is run.
4. **What keeps going when you change your mind.** The affected tasks hold. The others finish their step. Undo is a new change, not a silent rollback.
5. **A door into the docs.** "Read the architecture" goes to the docs chapter, not to the raw design file in the repo.

The graph on this screen is interactive in the cheap sense: hover or select a node, and a side note says what it is and which doc explains it. Pan and zoom can wait. Four or five nodes are enough for the home page (You, Decisions, Plan, Workers, Check). The full diagram stays in the docs.

---

## 3. Download page

Home screen 1 and screen 3 both link here. This page is the detailed one.

- Latest Windows installer, with version, date, size, and checksum.
- Terminal install, with the copied command and the version it installs.
- A small table of previous versions: version, date, one line of what changed. No more than the last few.
- What the first launch will ask (model, folder). Link to those docs.
- Uninstall note: uninstalling the app keeps the person's repositories.

---

## 4. Docs — what OpenCode has, and what we publish

OpenCode V2 docs, as listed at `https://opencode.ai/docs/llms.txt`. Our manual is a finished docs site (its own nav, search, next/previous, copy-able commands). It is not a single README.

### 4.1 Pages we rewrite because the shell is ours

The behaviour is largely OpenCode's. The names, paths, and defaults become EF Harness (`ef`, `%LOCALAPPDATA%\EFHarness`, the EF Company agent). Each page should still be accurate against the fork we ship.

| Their page | Our chapter | What we add or change |
|---|---|---|
| Intro | Install and first launch | Windows installer and terminal. First launch ends in "connect a model, pick a folder" |
| Config | Config | Our directories. Say that a personal OpenCode install is left alone |
| Models | Models | How a model is assigned to a role (discovery, planner, worker), not only picked in the chat |
| Providers | Providers | Our three-way split: plan, API key, local. The refusals for Claude plan tokens and Gemini plan login |
| Agents | Agents | **EF Company** is the default (the full pipeline). **Quick Solo** is the stock build agent for a short edit. Say what each is allowed to touch |
| Skills | Skills | A skill is reusable method. The task still carries the product rule |
| Commands | Commands | Their commands, plus ours: accept, autopilot, defer, plan, build, pause, stop, status |
| Plugins | Plugins | How a plugin is loaded. Point to the fact that EF Harness itself is the bundled plugin |
| MCP servers | MCP servers | Keep their guide. Say the worker's MCP is leased per attempt |
| Permissions | Permissions | Their permission model for Quick Solo. Our write scopes and sandbox for EF Company tasks |
| Tools | Tools | Keep |
| Instructions | Instructions | Keep, and say project instructions do not override a must-ask decision |
| Attachments | Attachments | Keep |
| Themes | Themes | Light cloud is the website. The app theme is a separate choice. Document both only when the app theme exists |
| CLI, TUI, keybinds | Terminal | The `ef` command |
| Troubleshooting | Troubleshooting | Their cases, plus "the daemon is still running after I closed the window", "plan limit reached", "reconnect ChatGPT" |
| Network | Network | Workers have no direct internet. Docs and package installs go through the allowlist. Say that in human words |
| Snapshots, compaction | Sessions | Their behaviour for Quick Solo. For EF Company, the project record is ours; the chat transcript is a view |
| Formatters, references, web search, policies, warming | Same titles, only if that feature is on in the build we ship | If it is off, the page does not exist yet |

### 4.2 Pages we do not publish in v1

| Their area | Why it waits |
|---|---|
| Console, Go, workspaces, members, SSO, SCIM, budgets, billing, console API | That is OpenCode's hosted product, not ours |
| Enterprise | We have no enterprise offer |
| Migrate from OpenCode V1 | We are not asking OpenCode users to migrate |
| Plugin Effect API, server API, SDK, Cloudflare | A "build on EF Harness" section later, after the app is the thing people install. One docs page can say the app is MIT and based on OpenCode, with a link to their build docs |
| Mobile, pair web, Docker | Not in the first EF Harness release |
| ACP as a user-facing chapter | Internal worker engine. Mention only inside "how a task runs" |

### 4.3 Chapters that are only ours

These are the docs OpenCode does not have. They are the reason this manual exists.

**Start a project**

- The five opening questions: what you are building, who needs it and why, one successful use, what the first demo must prove, what is fixed and what we may choose.
- Talk it through, or one question at a time.
- Dictation: local text, a pause never sends, Send is the only commit.
- Existing repo versus empty folder. What the repo does today is stored apart from what you want next.

**Questions and readiness**

- How the next question is chosen (the one that settles the most remaining decisions).
- Accept all recommended, and Autopilot. What Autopilot will not decide.
- The readiness line in words ("needed before building", "everything we know", "can wait until their task"). No percentage by itself.
- What "explicit", "inferred", and "chosen for you" mean on a decision.

**The canvas**

- What each box is (actor, feature, rule, screen, task, assumption, deferred item).
- Ask, correct a mishearing, change your mind, add, remove. Impact before apply.

**The plan and the build**

- What the plan preview contains. Start build.
- Phase 0, then waves.
- What a worker is given, and what it is not given (the rest of the plan).
- Stop, pause, resume. Closing the window.
- Coming back days later: a summary, and nothing runs until Resume.

**Checks**

- Expectations written before the code, including one held-back case on rule-bearing work.
- The static check (no stubs, no swallowed errors, no dead buttons, no hardcoded data).
- The journey that has to pass before a feature is done.
- What happens when a check fails (the failure is attributed, then someone specific fixes it).

**Money and limits**

- Dollars for API keys, allowance for plans, slots for local models.
- The project cap. Alerts at 50, 80, and 95 percent.
- Paid fallback is off until the person turns it on and sets a cap.
- What each provider actually reports (some plans do not tell us the remaining allowance).

**While you work beside it**

- Your editor. "I fixed it myself" still goes through the check.
- Secrets: OS vault, never the worktree, never the prompt, never Git.

**Watching**

- The board: working, waiting on you, held, verifying, done.
- The office view: the same facts, drawn as a room. Optional.
- The inbox: questions go to the owner first. Only critical ones interrupt.

**Ship**

- Push, pull request, CI repair, deploy. Only when that release includes it. Until then this chapter is absent.

**Existing and half-built repos**

- A chapter when that pipeline is the one the app runs. Until then, one honest paragraph: opening a folder with code in it is supported only for the scan we actually run.

### 4.4 Docs shape

- Left nav grouped as **Install**, **Models and tools**, **A project**, **The build**, **Limits**, **Reference**.
- Each page starts with the task ("Connect ChatGPT", "Read a plan preview"), then the steps, then the edge case.
- Commands are copy-able. Screenshots come from the real app, after the app looks like the films.
- Search across docs.
- A "Based on OpenCode" line in the docs footer, with their docs linked for anything we deliberately did not rewrite.

---

## 5. Footer, on every page

- Download, Docs, Changelog.
- Licence: EF Harness, based on OpenCode (MIT).
- Privacy.
- GitHub of our repo, once it is the public one.
- No status page, no Discord, no enterprise sales line, until those exist.

---

## 6. Look — decisions, and the Alibaba UI to copy

### 6.1 Decisions

- The site is **white with cloudy blue**. It is not a dark developer theme. OpenCode's site is dark; we are not matching that.
- The first screen is the window card and the two download buttons. The card row OpenCode uses at the top (Desktop, Terminal, Mobile, SDK) is not our first screen.
- The cloud background continues through the architecture block, so the graph sits on light blue and white.
- Motion on the site is the four films and the hover cards. The rest of the page stays still.

### 6.2 Alibaba Model Studio — what the screens actually are

Captured from `modelstudio.console.alibabacloud.com`. Names below are the usual names for these patterns, so a later design pass can talk about them.

**1. Cloud field (the theme to copy).**

The page ground is white. Colour arrives as a soft blue gradient, brighter in the middle of the hero and fading to white. Headlines are near-black, large, and centered. Body text is grey. Corners on panels are very round. Shadows are faint. Nothing is a black card on a black page.

**2. Hero stage with a carousel (their first screen).**

One viewport. A short headline ("Explore models. Start building."), a line of support text, sometimes a small pill link ("Please read: …"). The centre is a large rounded rectangle. Left and right chevrons sit outside it. Dots sit under it. Each dot is another slide of the same stage: a flagship model (Qwen4-Max, Wan3.0) with its own headline, still inside that one rectangle. The stage never becomes a row of equal cards.

Their rectangle contains a prompt field ("Ask anything…", a plus, a send button). **We do not put a prompt in ours.** The product is installed, not chatted-with on the website. Our rectangle is the window, and the slides are the four films. The chevrons and the dots are the part to keep.

Under their stage, three equal text actions with a small icon: Usage & Billing, API Keys, Token Plan. **Open** whether we use that strip. If we do, the three actions are Download, Docs, and Models — the same destinations as the nav, not a second product.

**3. Expand-and-stack cards (the interaction to copy).**

On their Models page, "Models. Inference" is a mosaic of four cards: Text, Vision and video, Speech, Embedding. At rest they share the width.

When one card is hovered:

- That card grows and takes most of the row.
- The other three shrink and stack on the remaining side, still readable, still clickable.
- The grown card reveals its contents: round logo chips of the models in that family, and a picture or a small diagram (their embedding card draws text flowing to a vector).

The motion is a zoom of the chosen card and a tuck of the other three, not a new page. We use this for the four groups on screen 2 (Decide, Plan, Build, Check), and we can use it again inside docs only if a chapter truly has four sibling topics. Logo chips inside a grown card are for screen 4 (the providers), where each chip is a real connection.

**4. What we are not copying from those screens.**

- Their prompt bar in the footer ("Write a product launch post for me"). That is a demo of a hosted model.
- Their billing, API key, and token-plan product. We are not a model host.
- The dark OpenCode hero, the globe illustration, and the four equal product cards as the first thing on the page.

### 6.3 The window card, specified enough to film

- Aspect: landscape, about 16:10, width well under the viewport so the cloud shows on both sides. Height target 50–70% of the first screen, including the two buttons.
- Chrome: a thin window frame so it reads as the app, not as a poster. The film plays inside the frame. Pop-ups in the edit are inside the frame too.
- Four films. Dots show which one is playing. Arrows go to the previous and the next. A film can play once and hold on its last frame. Auto-advancing to the next film is **open**; default is no auto-advance, because the story should be watchable.
- The two buttons (Windows, terminal) sit in the cloud under the window, not inside the film.
- If the video file is missing, the frame shows a still from that story and the sentence. The layout does not collapse.

---

## 7. Open choices

| # | Choice | Default if nobody picks |
|---|---|---|
| 1 | Screen 2 as eight quiet cells, or four expand-and-stack cards | Four cards: Decide, Plan, Build, Check |
| 2 | The three-action strip under the window | Off. The two download buttons are enough on screen 1 |
| 3 | Films auto-advance | Off |
| 4 | Domain and whether docs live at `/docs` on the same host | Same host, `/docs` |
| 5 | Public GitHub link in the footer | Only after the repo that visitors should see is the public one |

---

## 8. Notes from the 2026-12-07 pass

Kept here so a later edit does not "clean up" the original reaction.

- OpenCode's opening screen: the card idea is fine, and it should not be the top of our page.
- Their theme belongs to them. We take the cloudy blue and white from Alibaba Model Studio instead.
- Download for Windows and the terminal install need to be on the first screen, and again, with versions, in Get started (about the third scroll).
- No "trusted by".
- We need their "What is OpenCode?" job: say what we are building, what we deliver, and why it matters.
- Bring your own model has to cover subscription, API key, and local, with logos and a real explanation of the connection. Bring your own tools stays, because the app is built on OpenCode.
- The bottom of the page is the architecture, clean and interactive, on the light cloud, with a real docs section elsewhere on the site.
- The first screen's card is a window at about half to 70% of the screen. Inside it, four edited story films the person can move through. Pop-ups inside the film. A storyline of the problem, not a tour of menus.
- The Alibaba hover is in: one card grows, the other three tuck into a stack.
