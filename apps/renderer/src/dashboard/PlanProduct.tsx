// What the first version does, what comes later and why, what EF assumed without being told, and what is weaker.
import type { DaemonView } from "../shell/types.js";

export function PlanProduct({ view }: { readonly view: DaemonView }) {
  const preview = view.planPreview?.available ? view.planPreview : undefined;
  return preview ? (
    <>
      {preview.product ? <Product product={preview.product} /> : null}
      <ReviewNotes notes={preview.reviewNotes ?? []} />
    </>
  ) : null;
}

const SHOWN_NOTES = 5;

export function ReviewNotes({ notes }: { readonly notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <section className="ef-card ef-notes" aria-label="Weaker parts of this plan" data-review-notes="true">
      <h3 className="ef-section-title">Weaker parts of this plan</h3>
      <ul>
        {notes.slice(0, SHOWN_NOTES).map((note, index) => (
          <li key={`${String(index)}-${note}`}>{note}</li>
        ))}
      </ul>
      {notes.length > SHOWN_NOTES ? (
        <details>
          <summary>Show {notes.length - SHOWN_NOTES} more</summary>
          <ul>
            {notes.slice(SHOWN_NOTES).map((note, index) => (
              <li key={`${String(index)}-${note}`}>{note}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

export function Product({ product }: { readonly product: NonNullable<NonNullable<DaemonView["planPreview"]>["product"]> }) {
  return (
    <section className="ef-card ef-notes" aria-label="What version 1 does" data-plan-product="true">
      {product.changes?.length ? (
        <div data-plan-changes="true">
          <h3 className="ef-section-title">What your change does</h3>
          <ul>
            {product.changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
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
