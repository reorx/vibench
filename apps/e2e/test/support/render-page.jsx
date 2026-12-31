// Also count inside the components: unlike a profiler this sees exactly which functions ran.
import React, { createContext, memo, useContext, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

const Value = createContext(0);
const runs = {};
function count(name) {
  runs[name] = (runs[name] ?? 0) + 1;
}
const Stable = memo(function Stable() {
  count('Stable');
  return null;
});
const Reader = memo(function Reader() {
  count('Reader');
  return useContext(Value);
});
const Changing = memo(function Changing({ title }) {
  count('Changing');
  return title;
});
function Plain() {
  count('Plain');
  return null;
}
function List() {
  count('List');
  const [n, next] = useState(0);
  window.advance = () => flushSync(() => next((current) => current + 1));
  return (
    <Value.Provider value={n % 3}>
      <Reader />
      <Plain />
      <Changing title={useMemo(() => 'private-' + n, [n])} />
      {Array.from({ length: 900 }, (_, i) => <Stable key={i} />)}
    </Value.Provider>
  );
}

window.actual = runs;
const root = createRoot(document.body);
flushSync(() => root.render(<List />));
