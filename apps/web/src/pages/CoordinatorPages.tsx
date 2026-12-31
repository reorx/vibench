import { type ContextType, lazy, type ReactNode, Suspense, useContext, useLayoutEffect, useState } from 'react';
import { UNSAFE_LocationContext as Address, useMatch, useRouteLoaderData } from 'react-router';
import { WarmPages } from '@/app/content-shown.ts';
import { type Arrival, useGoingTo } from '@/app/coordinator-switch.ts';
import { coordinatorCode } from '@/app/first-reads.ts';
import { paths } from '@/app/paths.ts';
import { PageShellContext } from '@/features/cmd-bar/page-shell.ts';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { CoordinatorLoading } from '@/features/coordinator/CoordinatorLoading.tsx';
import { useStable } from '@/features/coordinator/stable.ts';
import { showPage } from '@/lib/kept-pages.ts';
import { keptSearch, OTHERS } from '@/lib/recent-coordinators.ts';

interface Page {
  id: string;
  gen: number;
  at: ContextType<typeof Address>;
  arrival: Arrival;
}

const Deferred = lazy(() => coordinatorCode().then(({ PageData }) => ({ default: PageData })));

function Slot({
  page,
  shown,
  going,
  drop,
}: {
  page: Page;
  shown: boolean;
  going?: string;
  drop: (id: string) => void;
}) {
  // Avoid suspending even for a frame when the loader already has the code.
  const [Data] = useState(() => coordinatorCode.here?.PageData ?? Deferred);
  return (
    <Address value={page.at}>
      <Suspense fallback={shown ? <CoordinatorLoading /> : null}>
        <Data id={page.id} gen={page.gen} arrival={page.arrival} shown={shown} going={going} drop={drop} />
      </Suspense>
    </Address>
  );
}

/** Lives beside the outlet, across visits to the lists and projects. Only the current page follows the router. */
export function KeptCoordinators({ children }: { children: ReactNode }) {
  const phone = usePhone();
  const at = useContext(Address);
  const id = useMatch('/coordinators/:id')?.params.id;
  const arrival = useRouteLoaderData<Arrival>('coordinator');
  const going = useGoingTo(id, !!id && !phone);
  const kept = useContext(PageShellContext)?.kept;
  const [state, setState] = useState<{ pages: Page[]; current?: string; phone: boolean }>({ pages: [], phone });
  const { pages, current } = state;
  if (
    id &&
    arrival &&
    (current !== id || pages[0]?.at !== at || pages[0]?.arrival !== arrival || phone !== state.phone)
  ) {
    setState({
      pages: showPage(pages, { id, at, gen: 0, arrival }, phone ? 1 : OTHERS + 1, current),
      current: id,
      phone,
    });
  } else if (!id && (current || state.phone !== phone)) {
    setState({ pages: phone ? [] : pages, phone });
  }
  const drop = useStable((remove: string) =>
    setState((prev) => ({ ...prev, pages: prev.pages.filter((p) => p.id !== remove) })),
  );
  const draw = useStable((id: string, search: string) => {
    if (phone) return;
    const location = {
      pathname: paths.coordinator(id),
      search: search && '?' + search,
      hash: '',
      state: null,
      key: 'warm-' + id,
    };
    const page = {
      id,
      at: { ...at, location },
      gen: 0,
      arrival: { waited: false, read: false, since: performance.now() },
    };
    setState((prev) =>
      prev.pages.length >= OTHERS + 1 || prev.pages.some((p) => p.id === id)
        ? prev
        : { ...prev, pages: [...prev.pages, page] },
    );
  });
  useLayoutEffect(() => {
    if (!kept) return;
    for (const page of pages) kept.set(page.id, keptSearch(page.at.location.search));
    return () => kept.clear();
  }, [kept, pages]);
  return (
    <WarmPages value={draw}>
      {children}
      {pages.map((page) => (
        <Slot key={page.id} page={page} shown={id === page.id} going={id === page.id ? going : undefined} drop={drop} />
      ))}
    </WarmPages>
  );
}
