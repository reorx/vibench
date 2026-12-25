import { type ComponentType, type ReactNode, useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import type { SetupGuide, SetupStepId } from '@vibench/http';
import { paths } from '@/app/paths.ts';
import { useSetupDecision, useSetupGuide } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { firstStep, neighbour, STATUS_WORDS, STEP_IDS, stepIcon, stepIn, stepName, stepStatus } from '@/lib/setup-guide.ts';
import { CoordinatorFrame, usePhone } from '../coordinator/CoordinatorFrame.tsx';
import { Ic } from '../coordinator/parts.tsx';
import { AgentsStep } from './AgentsStep.tsx';
import { AppStep } from './AppStep.tsx';
import { DefaultsStep } from './DefaultsStep.tsx';
import { FirstRunStep } from './FirstRunStep.tsx';
import { Btn, Guide, LinkButton } from './parts.tsx';
import { PermissionsStep } from './PermissionsStep.tsx';
import { PhoneStep } from './PhoneStep.tsx';
import { ProjectStep } from './ProjectStep.tsx';
import { useTellInstalled } from './use-app-install.ts';
import '../coordinator/coordinator.css';
import '../coordinator/mobile.css';
import '../deck/deck.css';
import './setup-guide.css';

// 设置向导 (kb/plans/2026-12-17-onboarding/setup-guide.md): one step a page, in the home page's own frame. Which
// step is open is in the address, so the browser's back goes one step back.

const STEPS: Record<SetupStepId, ComponentType> = {
  permissions: PermissionsStep,
  agents: AgentsStep,
  defaults: DefaultsStep,
  phone: PhoneStep,
  project: ProjectStep,
  first_run: FirstRunStep,
  app: AppStep,
};

export function SetupGuidePage() {
  const guide = useSetupGuide();
  return (
    <CoordinatorFrame>
      {guide.data ? (
        <Walk guide={guide.data} />
      ) : (
        guide.error && (
          <main className="crd dk sg mobile">
            <div className="sg-body">
              <h1>读不到设置向导</h1>
              <p className="sg-lede" role="alert">
                {guide.error.message} <LinkButton onClick={() => void guide.refetch()}>再读一次</LinkButton>
              </p>
            </div>
          </main>
        )
      )}
    </CoordinatorFrame>
  );
}

function Walk({ guide }: { guide: SetupGuide }) {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const decide = useSetupDecision();
  const step = stepIn(search.get('step'));
  useTellInstalled();
  // Installing the App on the last step ends the guide there: the user still reads how to open it, and goes home by hand.
  const [endsHere, setEndsHere] = useState(false);
  if (!guide.completedAt && endsHere !== (step === 'app')) setEndsHere(step === 'app');
  // Over for good: the menu no longer has it, and an old address goes home.
  if (guide.completedAt && !endsHere) return <Navigate replace to={paths.home()} />;
  // Named in the address from here on: a step that gets done while it is read does not take the page away.
  if (!step) return <Navigate replace to={paths.welcome(firstStep(guide.steps))} />;
  const Step = STEPS[step];
  const later = () => {
    // Home opens the guide by itself until this is known, so it is put in before the answer.
    sync.storeSetupGuide({ ...guide, shouldOpen: false });
    if (guide.shouldOpen) decide.mutate({ action: 'close' });
    void navigate(paths.home());
  };
  return (
    <Guide.Provider value={{ guide, go: (to) => void navigate(paths.welcome(to)) }}>
      <Shell guide={guide} step={step} onLater={later}>
        <Step key={step} />
      </Shell>
    </Guide.Provider>
  );
}

function Shell({
  guide,
  step,
  onLater,
  children,
}: {
  guide: SetupGuide;
  step: SetupStepId;
  onLater: () => void;
  children: ReactNode;
}) {
  const phone = usePhone();
  const navigate = useNavigate();
  const [listed, setListed] = useState(false);
  const go = (to: SetupStepId) => {
    setListed(false);
    void navigate(paths.welcome(to));
  };
  useEffect(() => {
    if (!listed) return;
    const close = (event: KeyboardEvent) => event.key === 'Escape' && setListed(false);
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [listed]);
  const at = STEP_IDS.indexOf(step) + 1;
  const before = neighbour(step, -1);
  const list = <StepList guide={guide} step={step} onGo={go} />;
  return (
    <div className={`crd dk sg${phone ? ' mobile' : ''}`}>
      {!phone && (
        <>
          <aside className="sg-left" aria-label="设置向导的七步">
            <div className="dk-head">
              <span className="sg-brand">Vibench</span>
            </div>
            <div className="scroll">
              <div className="sg-hello">
                <h2>欢迎用 Vibench</h2>
                <p>
                  七步设好 {guide.device?.name ?? '这台 Mac'}。第 6 步会真的跑起一个 Coordinator，最后一步安装 App。
                </p>
              </div>
              {list}
            </div>
            <footer>每一步都能点回去改。没做完也可以先离开，下次从菜单的「设置向导」回来。</footer>
          </aside>
          <div className="split" />
        </>
      )}
      <main className="sg-main">
        {phone ? (
          <div className="sg-bar">
            <div>
              {before ? (
                <button type="button" className="back" aria-label="上一步" onClick={() => go(before)}>
                  <Ic name="chev" />
                </button>
              ) : (
                <span style={{ width: 12 }} />
              )}
              <button type="button" className="where" aria-expanded={listed} onClick={() => setListed(!listed)}>
                {stepName(step)}{' '}
                <small>
                  {at} / {STEP_IDS.length}
                </small>
                <Ic name="down" />
              </button>
              <Btn kind="quiet" onClick={onLater}>
                以后再说
              </Btn>
            </div>
            <div className="sg-track" aria-hidden="true">
              {guide.steps.map(({ id, status }) => {
                const icon = stepIcon(status, id === step);
                return <i key={id} className={icon === 'doing' ? 'now' : icon} />;
              })}
            </div>
          </div>
        ) : (
          <div className="dk-head">
            <span>
              第 {at} 步，共 {STEP_IDS.length} 步
            </span>
            <Btn kind="quiet" onClick={onLater}>
              以后再说
            </Btn>
          </div>
        )}
        <div className="sg-under">
          <div className="sg-step-page" inert={listed && phone}>
            {children}
          </div>
          {listed && phone && (
            <>
              <button type="button" className="sg-back" aria-label="收起七步" onClick={() => setListed(false)} />
              <div className="sg-pop">{list}</div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function StepList({ guide, step, onGo }: { guide: SetupGuide; step: SetupStepId; onGo: (step: SetupStepId) => void }) {
  return (
    <ol className="sg-steps">
      {STEP_IDS.map((id) => {
        const status = stepStatus(guide, id);
        return (
          <li key={id}>
            <button
              type="button"
              className="sg-step"
              aria-current={id === step ? 'step' : undefined}
              onClick={() => onGo(id)}
            >
              <span className={`si si-${stepIcon(status, id === step)}`} role="img" aria-label={STATUS_WORDS[status]} />
              <b>{stepName(id)}</b>
              {(id === 'phone' || id === 'app') && status === 'todo' && <small>可以跳过</small>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
