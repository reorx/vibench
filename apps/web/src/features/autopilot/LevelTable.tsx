import { LEVELS, REACH, WAITS } from '@/lib/autopilot.ts';

/** 每一档替你做到哪. */
export function LevelTable() {
  return (
    <section aria-label="每一档替你做到哪">
      <div className="stg-title">
        <h2>每一档替你做到哪</h2>
        <span>在每个 Coordinator 的输入框下面选</span>
      </div>
      <div className="au-table">
        <table>
          <thead>
            <tr>
              <td />
              {LEVELS.slice(1).map(({ key, name }) => (
                <th key={key} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {REACH.map(([what, ...cells]) => (
              <tr key={what}>
                <th scope="row">{what}</th>
                {cells.map((cell, index) => (
                  <td key={index} data-mine={cell === WAITS || undefined}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
