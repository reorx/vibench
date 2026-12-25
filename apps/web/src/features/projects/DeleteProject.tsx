import { useMutation } from '@tanstack/react-query';
import { Folder, History, TriangleAlert } from 'lucide-react';
import { AlertDialog } from 'radix-ui';
import { useState } from 'react';
import { useProjectDetails } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { DeleteProjectResponse, ProjectUse } from '@/lib/api/types.ts';
import { deleteQuestion, projectFailure } from '@/lib/project-management.ts';

const ICONS = { stops: TriangleAlert, folder: Folder, records: History };

/**
 * Asks once, with what is running: that stops with it. What the user was asked about stays as it was when the
 * question was read; when something else runs by the time of the answer, nothing is deleted and it is asked anew.
 */
export function DeleteProject({
  id,
  name,
  onClose,
  onDeleted,
}: {
  id: string;
  name: string;
  onClose: () => void;
  onDeleted: (answer: DeleteProjectResponse) => void;
}) {
  const query = useProjectDetails(id);
  const [use, setUse] = useState<ProjectUse>();
  if (!use && query.data && query.isFetchedAfterMount) setUse(query.data.use);
  const remove = useMutation({
    mutationFn: (seen: ProjectUse) =>
      sync.deck.deleteProject(id, {
        coordinatorIds: seen.coordinators.map((each) => each.id),
        issueIds: seen.issues.map((each) => each.id),
      }),
    onSuccess: onDeleted,
    onError: (error) => {
      if (error instanceof ApiError && error.use) setUse(error.use);
    },
    networkMode: 'always',
    retry: false,
  });
  const changed = remove.error instanceof ApiError && remove.error.use !== undefined;
  const question = use && query.data && deleteQuestion(query.data, use);
  return (
    <AlertDialog.Root open onOpenChange={(open) => !open && !remove.isPending && onClose()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="pm-shade" />
        <AlertDialog.Content className="crd dk pm-ask" aria-describedby={undefined}>
          <AlertDialog.Title>删除「{name}」？</AlertDialog.Title>
          {question ? (
            <ul>
              {question.lines.map(({ kind, words, small }) => {
                const Icon = ICONS[kind];
                return (
                  <li key={words} data-kind={kind}>
                    <Icon aria-hidden size={16} />
                    <span>
                      {words}
                      {small && <small>{small}</small>}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <ReadNotice query={{ ...query, data: undefined }} name="它现在有什么在进行" />
          )}
          {remove.error && (
            <p role="alert" className="pm-hint red">
              {changed
                ? '没有删除：进行中的内容刚刚变了，上面是现在的。确定要删，再点一次。'
                : projectFailure('删除', remove.error)}
            </p>
          )}
          <div className="pm-acts">
            <AlertDialog.Cancel className="pm-button" disabled={remove.isPending}>
              取消
            </AlertDialog.Cancel>
            <button
              type="button"
              className="pm-button danger"
              disabled={!use || remove.isPending}
              onClick={() => use && remove.mutate(use)}
            >
              {remove.isPending ? '正在删除' : (question?.yes ?? '删除')}
            </button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
