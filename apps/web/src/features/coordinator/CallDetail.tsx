import { useState } from 'react';
import { commandText, STEP_CLEARED } from '@/lib/worker-steps.ts';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/app/runtime.ts';
import type { ToolCallItem } from '@/lib/api/types.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { COPY_FAILED, copyText } from '@/lib/copy-text.ts';
import { queryKeys } from '@/lib/query-keys.ts';

/** A step's input and result, read once it is opened; a call that finishes since is read again. */
export function CallDetail({ call }: { call: ToolCallItem }) {
  const item = useQuery({
    queryKey: queryKeys.item(call.sessionId, call.id, call.updatedAt),
    queryFn: () => api.getItem(call.sessionId, call.id),
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (item.error)
    return (
      <p className="call-detail" role="alert">
        读不到这一步：{errorWords(item.error)}
      </p>
    );
  if (!item.data) return <p className="call-detail">正在读这一步</p>;
  if (item.data.detail?.cleared) return <p className="call-detail">{STEP_CLEARED}</p>;
  const { input, result } = item.data.detail ?? {};
  const command =
    typeof input?.command === 'string' && ['Bash', 'bash', 'commandExecution'].includes(call.name)
      ? call.name === 'commandExecution'
        ? commandText(input.command)
        : input.command
      : null;
  const changes =
    call.name === 'fileChange' && Array.isArray(input?.changes)
      ? input.changes.filter(
          (change): change is { path: string; diff: string } =>
            typeof change?.path === 'string' && typeof change.diff === 'string',
        )
      : [];
  const args =
    call.name === 'mcpToolCall' && input?.arguments && typeof input.arguments === 'object' ? input.arguments : input;
  return (
    <>
      {command !== null ? (
        <Command text={command} />
      ) : changes.length ? (
        changes.map(({ path, diff }, i) => (
          <div key={i}>
            <div className="step-path">{path}</div>
            <Lines text={diff} diff />
          </div>
        ))
      ) : args && Object.keys(args).length ? (
        <dl>
          {Object.entries(args).map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>没有记下输入</p>
      )}
      {result && (!changes.length || call.state === 'error') && (
        <Lines text={result.text} failed={call.state === 'error'} truncated={result.truncated} />
      )}
    </>
  );
}

function Lines({
  text,
  failed,
  truncated,
  diff,
}: {
  text: string;
  failed?: boolean;
  truncated?: boolean;
  diff?: boolean;
}) {
  const [all, setAll] = useState(false);
  const limit = diff ? 16 : 10;
  const lines = text.replace(/\n$/, '').split('\n');
  const folded = !all && lines.length > limit;
  const visible = !folded ? lines : failed ? lines.slice(-limit) : lines.slice(0, limit);
  return (
    <>
      {(!diff || lines.length > limit) && (
        <div className="step-caption">
          <span>
            {diff ? '改动' : '输出'}
            {folded && (failed ? '的最后 10 行' : `的前 ${limit} 行`)}
            {truncated && '（只保留了开头）'}
          </span>
          {lines.length > limit && (
            <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? '收起' : `显示全部 ${lines.length} 行`}
            </button>
          )}
        </div>
      )}
      {diff ? (
        <pre className="step-diff">
          {visible.map((line, index) => (
            <span key={index} data-sign={line[0]}>
              {line || ' '}
            </span>
          ))}
        </pre>
      ) : (
        <pre className="step-output" data-failed={failed}>
          {visible.join('\n') || '没有输出'}
        </pre>
      )}
    </>
  );
}

function Command({ text }: { text: string }) {
  const [label, setLabel] = useState('复制命令');
  async function copy() {
    try {
      await copyText(text);
      setLabel('已复制');
    } catch {
      setLabel(COPY_FAILED);
    }
  }
  return (
    <>
      <div className="step-caption">
        命令
        <button type="button" onClick={copy}>
          {label}
        </button>
      </div>
      <pre>{text}</pre>
    </>
  );
}
