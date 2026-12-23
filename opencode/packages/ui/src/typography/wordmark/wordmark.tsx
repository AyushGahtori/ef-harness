import { brand } from "@opencode/brand"
import { lettersPath, markPath } from "@opencode/brand/inko"
import type { ComponentProps } from "solid-js"

const MARK = markPath()
const NAME = lettersPath(brand.name)

/** Inko above the name, centred in the box the layouts reserve for the wordmark. */
export function Wordmark(props: Pick<ComponentProps<"svg">, "class"> & { muted?: boolean }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={brand.name}
      viewBox="0 0 720 129"
      shape-rendering="crispEdges"
      fill="currentColor"
      classList={{ [props.class ?? ""]: !!props.class }}
      opacity={props.muted === false ? 1 : 0.8}
    >
      <path d={MARK} transform="translate(312 0) scale(3)" />
      <path d={NAME.d} transform={`translate(${360 - (NAME.width * 6) / 2} 99) scale(6)`} />
    </svg>
  )
}
