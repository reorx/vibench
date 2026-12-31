// The page of deputy-eval. One address per thing shown, after the #.
import { createRoot } from 'react-dom/client';
import { href, useRoute, type Route } from './app.ts';
import { BankPage, BatchPage } from './pages/bank.tsx';
import { ComparePage } from './pages/compare.tsx';
import { Home } from './pages/home.tsx';
import { NewRunPage } from './pages/new.tsx';
import { OtherItemPage, OtherPage } from './pages/other.tsx';
import { QuestionPage } from './pages/question.tsx';
import { RunPage } from './pages/run.tsx';

function View({ route }: { route: Route }) {
  const [first, ...rest] = route.path;
  // A key for each thing shown, so that nothing typed on one is carried to the next.
  if (first === 'run' && rest.length) return <RunPage key={rest[0]} route={route} />;
  if (first === 'q' && rest.length) return <QuestionPage key={rest[0]} route={route} />;
  if (first === 'bank' && rest.length) return <BatchPage key={rest[0]} route={route} />;
  if (first === 'bank') return <BankPage route={route} />;
  if (first === 'compare') return <ComparePage route={route} />;
  if (first === 'new') return <NewRunPage route={route} />;
  if (first === 'other' && rest.length >= 3) return <OtherItemPage route={route} />;
  if (first === 'other' && rest.length) return <OtherPage key={rest[0]} route={route} />;
  return <Home route={route} />;
}

const NAV = [
  ['', '历次结果'],
  ['compare', '比两次'],
  ['bank', '题库'],
  ['new', '跑一次'],
] as const;

function App() {
  const route = useRoute();
  const first = route.path[0] ?? '';
  const section = first === 'compare' || first === 'new' ? first : first === 'bank' || first === 'other' ? 'bank' : '';
  return (
    <div className="scroll">
      <main>
        <header>
          <h1>deputy 评测</h1>
          <nav>
            {NAV.map(([path, name]) => (
              <a key={path} href={href(path ? [path] : [])} aria-current={section === path ? 'page' : undefined}>
                {name}
              </a>
            ))}
          </nav>
        </header>
        <View route={route} />
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
