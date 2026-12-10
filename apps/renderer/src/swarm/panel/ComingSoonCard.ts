import { createElement as h } from "react";

/** The placeholder card for tabs Wave 4 builds. It says what is coming and does not fake the data. */
export function ComingSoonCard(props: { readonly title: string; readonly body: string }) {
  return h(
    "section",
    { className: "swarm-card", "aria-labelledby": `swarm-soon-${props.title.toLowerCase()}`, "data-coming-soon": props.title.toLowerCase() },
    h("p", { className: "swarm-overline" }, "Coming soon"),
    h("h3", { className: "swarm-card-title", id: `swarm-soon-${props.title.toLowerCase()}` }, props.title),
    h("p", { className: "swarm-muted" }, props.body),
  );
}
