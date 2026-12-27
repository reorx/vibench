import { useState } from 'react';
import type { CatalogView } from '@/lib/agent-models.ts';

/**
 * The models of one catalog, `added` marked. The API's is one line at first while it is the subscription's; each of
 * several providers of Pi is open and can be folded.
 */
export function Catalog({ view, added }: { view: CatalogView; added: readonly string[] }) {
  const [turned, setTurned] = useState(false);
  const open = view.same ? turned : !turned;
  const folds = view.same || view.foldable;
  const shut = folds && !open;
  return (
    <section className="mdl-catalog" aria-label={view.title}>
      <div className="mdl-catalog-head">
        <h3>{view.title}</h3>
        <span>{view.about}</span>
        {folds && (
          <button type="button" aria-expanded={open} onClick={() => setTurned(!turned)}>
            {open ? '收起' : '展开'}
          </button>
        )}
      </div>
      {view.fault && <p className="mdl-empty">{view.fault}</p>}
      {!shut && view.rows.length > 0 && (
        <div role="table" aria-label={view.title}>
          <div role="row" className="mdl-row mdl-names">
            <span role="columnheader">模型</span>
            <span role="columnheader">ID</span>
            <span role="columnheader">Effort</span>
            <span role="columnheader">默认 Effort</span>
          </div>
          {view.rows.map((row) => (
            <div key={row.key} role="row" className="mdl-row">
              <span role="cell" className="mdl-name">
                <b>{row.name}</b>
                {row.isDefault && <small>默认模型</small>}
                {added.includes(row.key) && <small data-new="">这次新增</small>}
              </span>
              <span role="cell" className="mdl-id">
                {row.id}
              </span>
              <span role="cell" className="mdl-effort" data-none={row.efforts === null || undefined}>
                {row.efforts ?? '没有 effort 档位'}
              </span>
              <span role="cell" className="mdl-default" data-none={row.defaultEffort === '—' || undefined}>
                {row.defaultEffort}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
