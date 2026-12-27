import { createContext, type ReactNode, useContext, useState } from 'react';
import type { SetupGuide, SetupStepId } from '@vibench/http';
import { COPY_FAILED, copyText } from '@/lib/copy-text.ts';
import { Ic } from '../coordinator/parts.tsx';

// Small pieces of 设置向导 (setup-guide.css). What a step says is decided in lib/setup-guide.ts.

export interface GuideContext {
  guide: SetupGuide;
  go: (step: SetupStepId) => void;
}

/** What every step reads: the guide as the Server says it now, and going to another step. */
export const Guide = createContext<GuideContext | null>(null);

export function useGuide(): GuideContext {
  const held = useContext(Guide);
  if (!held) throw new Error('a step of the setup guide outside of it');
  return held;
}

/** The guide's device as sentences name it. */
export const useDeviceWords = () => useGuide().guide.device?.name ?? '这台 Mac';

export function Btn({
  kind = '',
  children,
  ...rest
}: { kind?: '' | 'go' | 'quiet'; children: ReactNode } & Omit<React.ComponentProps<'button'>, 'className'>) {
  return (
    <button type="button" className={`sg-btn ${kind}`} {...rest}>
      {children}
    </button>
  );
}

export function LinkButton({ children, ...rest }: Omit<React.ComponentProps<'button'>, 'className'>) {
  return (
    <button type="button" className="sg-link" {...rest}>
      {children}
    </button>
  );
}

/** 复制, and how that went. */
export function CopyBtn({ text }: { text: string }) {
  const [state, setState] = useState('复制');
  return (
    <Btn
      aria-label={`复制 ${text}`}
      onClick={() =>
        void copyText(text).then(
          () => setState('已复制'),
          () => setState(COPY_FAILED),
        )
      }
    >
      {state}
    </Btn>
  );
}

/** A command to run in a terminal or an address to open elsewhere, with 复制. */
export function Cmd({ text }: { text: string }) {
  return (
    <div className="sg-cmd wide">
      <code className="select-all">{text}</code>
      <CopyBtn text={text} />
    </div>
  );
}

export function Group({
  name,
  about,
  aside,
  children,
}: {
  name: string;
  about?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sg-group" aria-label={name}>
      <header>
        <h2>{name}</h2>
        {about && <span>{about}</span>}
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Note({ icon = 'info', red, children }: { icon?: string; red?: boolean; children: ReactNode }) {
  return (
    <div className={`sg-note wide${red ? ' red' : ''}`} role={red ? 'alert' : undefined}>
      <Ic name={icon} />
      <span>{children}</span>
    </div>
  );
}

/** The bottom of a step: what follows or why not on the left, its one button on the right. */
export interface Foot {
  why?: ReactNode;
  red?: boolean;
  acts?: ReactNode;
}

/** One step's middle column under the head: its title, what it is for, its rows, and the fixed bottom. */
export function StepPage({
  title,
  lede,
  foot,
  offline = false,
  children,
}: {
  title: string;
  lede: ReactNode;
  foot: Foot;
  /** The step needs the device, and its Dispatcher is not there: said on top. Its buttons are the step's to stop. */
  offline?: boolean;
  children?: ReactNode;
}) {
  const device = useGuide().guide.device;
  return (
    <>
      <div className="scroll">
        <div className="sg-body">
          <h1>{title}</h1>
          <p className="sg-lede">{lede}</p>
          {offline && (
            <div style={{ marginTop: 24 }}>
              <Note icon="alert" red>
                {device
                  ? `「${device.name}」上的 Vibench 后台没在运行，现在查不了也改不了。在终端里运行下面这条，这一页会自己恢复。`
                  : '这台 Mac 还没有设置完，Vibench 的后台还不能运行。在这台 Mac 的终端里运行下面这条，按提示做完，这一页会自己恢复。做过的步骤会自动跳过。'}
              </Note>
              <Cmd text={device ? '~/.vibench/bin/vibench service start dispatcher' : '~/.vibench/bin/vibench setup'} />
              {device && (
                <p>
                  没有恢复的话，运行 <code>~/.vibench/bin/vibench status</code> 看原因。
                </p>
              )}
            </div>
          )}
          {children}
        </div>
      </div>
      <div className="sg-foot">
        <div>
          <span className={`why${foot.red ? ' red' : ''}`}>
            {offline ? (device ? '等 Vibench 的后台重新运行，才能继续。' : '等这台 Mac 设置完，才能继续。') : foot.why}
          </span>
          {offline ? <Btn disabled>继续</Btn> : foot.acts}
        </div>
      </div>
    </>
  );
}

/** Whether the guide's device cannot be asked anything now. */
export const useOffline = () => useGuide().guide.device?.online !== true;
