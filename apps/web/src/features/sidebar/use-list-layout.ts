import { useDeckLayout, useSaveDeckLayout } from '@/app/queries.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { placeBeside } from '@/lib/sidebar-list.ts';

const NONE: { pinned: string[]; projects: string[] } = { pinned: [], projects: [] };
export type Beside = { id: string; after: boolean } | null;

/** What is pinned and the projects' order: changed on the page at once, and put back with a word when that is not saved. */
export function useListLayout() {
  const query = useDeckLayout();
  const { mutate, error, variables } = useSaveDeckLayout();
  const layout = query.data ?? NONE;
  return {
    query,
    layout,
    failure:
      error && `${variables?.projects ? '项目的先后' : '固定的改动'}没有保存，已经恢复成原来的样子：${errorWords(error)}`,
    pin: (id: string, beside: Beside = null) => {
      const pinned = beside
        ? placeBeside(layout.pinned, id, beside)
        : [...layout.pinned.filter((each) => each !== id), id];
      if (pinned !== layout.pinned) mutate({ pinned: [...pinned] });
    },
    unpin: (id: string) => {
      if (layout.pinned.includes(id)) mutate({ pinned: layout.pinned.filter((each) => each !== id) });
    },
    /** `shown`: the projects as they stand on the page, for one the layout does not have yet. */
    placeProject: (id: string, beside: NonNullable<Beside>, shown: readonly string[]) => {
      const all = [...layout.projects, ...shown.filter((each) => !layout.projects.includes(each))];
      const projects = placeBeside(all, id, beside);
      if (projects !== all) mutate({ projects: [...projects] });
    },
  };
}
export type ListLayout = ReturnType<typeof useListLayout>;
