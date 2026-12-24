// What the first version does, what comes later and why, and what EF assumed without being told.
import type { DaemonView } from "../shell/types.js";

export function PlanProduct({ view }: { readonly view: DaemonView }) {
  const product = view.planPreview?.available ? view.planPreview.product : undefined;
  if (!product) return null;
  return (
    <section className="ef-card ef-notes" aria-label="What version 1 does" data-plan-product="true">
      <h3 className="ef-section-title">What version 1 does</h3>
      <ul>
        {product.version1.map((title) => (
          <li key={title}>{title}</li>
        ))}
      </ul>
      {product.later.length > 0 ? (
        <>
          <h3 className="ef-section-title">Comes later</h3>
          <ul>
            {product.later.map((item) => (
              <li key={item.title}>
                <strong>{item.title}.</strong> {item.reason}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {product.assumptions.length > 0 ? (
        <>
          <h3 className="ef-section-title">What EF assumed</h3>
          <ul>
            {product.assumptions.map((item) => (
              <li key={item.text}>
                {item.text}
                {item.ifWrong === "" ? null : <span className="ef-note-if"> If not: {item.ifWrong}</span>}
              </li>
            ))}
          </ul>
          <p>Tell me if one of these is wrong.</p>
        </>
      ) : null}
      {product.openPoints.length > 0 ? (
        <details>
          <summary>Still open in this plan ({product.openPoints.length})</summary>
          <ul>
            {product.openPoints.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
