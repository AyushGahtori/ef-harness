// EF Harness's logo, Inko. The drawings are in @opencode/brand, so every screen shows the same character.
import { artRects, type Face, faceArt, lettersPath, markPath } from "@opencode/brand/inko"
import { brand } from "@opencode/brand"
import { createMemo, For, type ComponentProps } from "solid-js"

const MARK = markPath()
const NAME = lettersPath(brand.name)
/** The mark's side and the gap before the letters, in the wordmark's units. */
const MARK_SIDE = 42
const GAP = 10
const LETTER_SCALE = 5

/** Inko in one colour, for use inside the app on light and dark. */
export const Mark = (props: { class?: string }) => (
  <svg
    data-component="logo-mark"
    classList={{ [props.class ?? ""]: !!props.class }}
    viewBox="0 0 32 32"
    shape-rendering="crispEdges"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d={MARK} fill="var(--icon-strong-base)" />
  </svg>
)

/** Inko in full colour. `face` follows what is happening: worried is only for real errors, sleeping only for paused. */
export const Splash = (props: Pick<ComponentProps<"svg">, "ref" | "class"> & { face?: Face }) => {
  const art = createMemo(() => faceArt(props.face))
  return (
    <svg
      ref={props.ref}
      data-component="logo-splash"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox={`0 0 ${art().width} ${art().height}`}
      shape-rendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
    >
      <For each={artRects(art())}>
        {(rect) => <rect x={rect.x} y={rect.y} width={rect.width} height="1" fill={rect.color} />}
      </For>
    </svg>
  )
}

/** The wordmark: the mark and the name in pixel letters. */
export const Logo = (props: { class?: string }) => (
  <svg
    data-component="logo"
    role="img"
    aria-label={brand.name}
    classList={{ [props.class ?? ""]: !!props.class }}
    viewBox={`0 0 ${MARK_SIDE + GAP + NAME.width * LETTER_SCALE} ${MARK_SIDE}`}
    shape-rendering="crispEdges"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d={MARK} transform={`scale(${MARK_SIDE / 32})`} fill="var(--icon-strong-base)" />
    <path
      d={NAME.d}
      transform={`translate(${MARK_SIDE + GAP} ${(MARK_SIDE - 5 * LETTER_SCALE) / 2}) scale(${LETTER_SCALE})`}
      fill="var(--icon-strong-base)"
    />
  </svg>
)
