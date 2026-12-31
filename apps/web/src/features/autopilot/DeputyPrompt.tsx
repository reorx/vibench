import { DEPUTY_MEASURED } from '@vibench/prompts';
import { Pencil } from 'lucide-react';
import { useId, useState } from 'react';
import { useDeputyPrompt, useSaveDeputyPrompt } from '@/app/queries.ts';
import { COMMUNITY_URL } from '@/components/community.tsx';
import type { DeputyPrompt as Prompt } from '@/lib/api/types.ts';
import { promptChangedWords } from '@/lib/autopilot.ts';
import { Beginning } from './Beginning.tsx';
import { TextWindow } from './TextWindow.tsx';

/**
 * deputy 的系统提示词 (kb/plans/2026-12-31-autopilot-launch/index.md): what the deputy goes by, in the open. The page
 * shows how it begins, whose it is and how Vibench's own did; all of it is read and changed in a window.
 */
export function DeputyPrompt({ now }: { now: Date }) {
  const { data: prompt, error, isFetching, refetch } = useDeputyPrompt();
  /** Open on the user's own text, or on Vibench's own beside it. */
  const [open, setOpen] = useState<'own' | 'builtin' | null>(null);
  return (
    <section aria-label="deputy 的系统提示词">
      <div className="stg-title">
        <h2>deputy 的系统提示词</h2>
        <button type="button" className="nt-b au-write" disabled={!prompt} onClick={() => setOpen('own')}>
          <Pencil size={13} aria-hidden />
          查看和修改
        </button>
      </div>
      <p className="au-lead">它照这份英文说明给每道题归类，再估你会不会选建议的那项。全文公开，可以照你的想法改。</p>
      {error ? (
        <p className="dt-fault" role="alert">
          没读到系统提示词。
          <button type="button" disabled={isFetching} onClick={() => void refetch()}>
            重试
          </button>
        </p>
      ) : null}
      {prompt ? (
        <>
          <Beginning className="au-prompt" of={prompt.text}>
            {prompt.text}
          </Beginning>
          <p className="fine">
            {prompt.changedAt === null ? '正在用内置的，没有改过' : promptChangedWords(prompt.changedAt, now)}
            {prompt.outdated ? (
              <>
                {' · '}
                <button type="button" className="au-link" onClick={() => setOpen('builtin')}>
                  内置的后来更新过
                </button>
              </>
            ) : null}
          </p>
          <p className="fine">
            {prompt.changedAt === null ? '' : '你改过以后没有这样试过。'}
            {DEPUTY_MEASURED}
          </p>
          <p className="fine">
            改得更准了？
            <a className="au-link" href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer">
              到 Discord 社区说说
            </a>
          </p>
          {open ? <PromptWindow prompt={prompt} comparing={open === 'builtin'} onClose={() => setOpen(null)} /> : null}
        </>
      ) : null}
    </section>
  );
}

function PromptWindow({ prompt, comparing, onClose }: { prompt: Prompt; comparing: boolean; onClose: () => void }) {
  const [builtin, setBuiltin] = useState(comparing);
  const changed = prompt.changedAt !== null;
  return (
    <TextWindow
      title="deputy 的系统提示词"
      label="系统提示词"
      held={prompt.text}
      save={useSaveDeputyPrompt()}
      conflict="deputy_prompt_changed"
      by="你在别处"
      resave={prompt.outdated}
      note={promptNote}
      actions={(text, write) =>
        changed && text !== prompt.builtin ? (
          <button type="button" className="nt-b quiet" onClick={() => write(prompt.builtin)}>
            恢复内置的
          </button>
        ) : null
      }
      aside={
        changed && !builtin ? (
          <button type="button" className="nt-b quiet" onClick={() => setBuiltin(true)}>
            看内置的
          </button>
        ) : null
      }
      below={<Fixed parts={prompt.fixed} />}
      instead={
        changed && builtin
          ? {
              label: '内置的系统提示词',
              text: prompt.builtin,
              note: '这是内置的那份，只能看',
              back: (
                <button type="button" className="nt-b go" onClick={() => setBuiltin(false)}>
                  回到我的
                </button>
              ),
            }
          : null
      }
      onClose={onClose}
    />
  );
}

const promptNote = (text: string): string =>
  `{{rate}} 是你照建议选的比例，${
    text.includes('{{preferences}}')
      ? '{{preferences}} 是你的判断偏好。'
      : '没写 {{preferences}}，你的判断偏好会接在最后。'
  }保存后，所有 Coordinator 下一道题起照新的判断`;

/** What cannot be changed: one line of it, all of it when asked. */
function Fixed({ parts }: { parts: string[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="au-fixed">
      <div>
        <span>固定的两段，只能看：偏好怎么用，判断怎么交回来</span>
        <button
          type="button"
          className="au-link"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? '收起' : '展开'}
        </button>
      </div>
      <p id={id} data-open={open || undefined} tabIndex={open ? 0 : undefined}>
        {open ? parts.join('\n\n') : parts.at(-1)}
      </p>
    </div>
  );
}
