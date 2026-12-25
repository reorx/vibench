import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useProjects } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { FolderPicker } from '@/features/folder-picker/FolderPicker.tsx';
import { useFolderPlaces } from '@/features/folder-picker/use-folders.ts';
import { dayLabel } from '@/lib/format.ts';
import { folderFailure, lastName, NOT_GIT_WARNING } from '@/lib/folder-picker.ts';
import { shortPath } from '@/lib/project-management.ts';
import { guideProject, PROJECT_KEPT } from '@/lib/setup-guide.ts';
import { Ic } from '../coordinator/parts.tsx';
import { Btn, Group, LinkButton, Note, StepPage, useDeviceWords, useGuide, useOffline } from './parts.tsx';
import { useKept } from './use-kept.ts';

/** How many of the folders used lately are offered at once. */
const OFFERED = 3;

/** 第 5 步: one question, which folder. Its name comes from the folder and the device is this one. */
export function ProjectStep() {
  const { guide, go } = useGuide();
  const device = useDeviceWords();
  const offline = useOffline();
  const deviceId = guide.device?.id;
  const [kept, keep] = useKept(PROJECT_KEPT, '');
  const projects = useProjects();
  const added = guideProject(projects.data, deviceId, kept);
  const [choosing, setChoosing] = useState(false);
  const places = useFolderPlaces(deviceId ?? null, !offline && !projects.isPending && !added);
  const recent = places.data?.recent.slice(0, OFFERED) ?? [];
  const take = (id: string) => {
    keep(id);
    setChoosing(false);
    sync.refreshSetupGuide();
  };
  const add = useMutation({
    mutationFn: (path: string) => sync.deck.addProject({ path, deviceId: deviceId! }),
    retry: false,
    onSuccess: ({ id }) => take(id),
  });
  const now = new Date();
  // What was used lately is still being asked for: the button would move down under the pointer.
  const ready = !projects.isPending && (offline || !places.isPending);
  return (
    <StepPage
      title="选一个你熟悉的 Project"
      lede="Project 就是这台 Mac 上的一个文件夹，代码仓库或文档文件夹都行。下一步 Coordinator 会去读它，选一个你熟悉的，它说得对不对你一眼就能看出来。"
      offline={offline}
      foot={{
        why: added ? '' : '添加一个 Project 才能继续。',
        acts: (
          <Btn kind={added ? 'go' : ''} disabled={!added} onClick={() => go('first_run')}>
            继续
          </Btn>
        ),
      }}
    >
      {added ? (
        <Group name="已添加">
          <div className="sg-row">
            <span className="mark on">
              <Ic name="check" />
            </span>
            <div className="name">
              {added.name} {added.currentBranch && <small>{added.currentBranch}</small>}
            </div>
            <div className="act">
              <LinkButton disabled={offline} onClick={() => setChoosing(true)}>
                换一个
              </LinkButton>
            </div>
            <p className="wide break-words">
              {device} · {shortPath(added.path)}
            </p>
            {!added.git && <p className="wide sg-after">{NOT_GIT_WARNING}</p>}
          </div>
        </Group>
      ) : (
        ready && (
          <>
            {recent.length > 0 && (
              <Group name="你最近用过的文件夹" about="来自 Claude Code 和 Codex">
                {recent.map(({ path, at, deleted }) => (
                  <div key={path} className="sg-row sg-recent">
                    <span className="mark">
                      <Ic name="folder" />
                    </span>
                    <div className="name">
                      {lastName(path)} {at && <small>{dayLabel(new Date(at), now)}</small>}
                    </div>
                    <div className="act">
                      <Btn
                        aria-label={`${deleted ? '加回来' : '添加'} ${lastName(path)}`}
                        disabled={offline || add.isPending}
                        onClick={() => add.mutate(path)}
                      >
                        {add.isPending && add.variables === path ? '正在添加…' : deleted ? '加回来' : '添加'}
                      </Btn>
                    </div>
                    <p className="wide break-words">{shortPath(path)}</p>
                  </div>
                ))}
              </Group>
            )}
            {add.error && (
              <Note icon="alert" red>
                {folderFailure(add.error, device, { retry: '点「添加」' })}
              </Note>
            )}
            <div className="sg-choose">
              <Btn kind="go" disabled={offline || !deviceId} onClick={() => setChoosing(true)}>
                {recent.length > 0 ? '选别的文件夹…' : '选文件夹…'}
              </Btn>
            </div>
          </>
        )
      )}
      {choosing && deviceId && (
        <FolderPicker
          purpose={{ kind: 'add' }}
          deviceId={deviceId}
          silentDevice
          onClose={() => setChoosing(false)}
          onDone={take}
        />
      )}
    </StepPage>
  );
}
