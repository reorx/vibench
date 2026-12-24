import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { Block, PanelView } from '@/lib/update-view.ts';
import { Act, Bar, Command, Facts, More, Notes, Pieces } from './parts.tsx';
import { useUpdateScope } from './update-scope.ts';

/**
 * The one panel the strip, the chip, the card and the menu's line open: in the middle of a desktop, from the bottom of a
 * phone. The focus goes to the panel itself, not to a button: Enter pressed on the way in restarts nothing.
 */
export function UpdatePanel({ panel }: { panel: PanelView }) {
  const { act } = useUpdateScope();
  const { title, blocks, buttons, aside } = panel;
  return (
    <Dialog.Root open onOpenChange={(open) => !open && act({ do: 'close' })}>
      <Dialog.Portal>
        <Dialog.Overlay className="u-veil">
          <Dialog.Content
            className="u u-panel"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).focus();
            }}
          >
            <header>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Close className="u-x" aria-label="关闭">
                <X aria-hidden className="u-i" />
              </Dialog.Close>
            </header>
            <div className="body">
              <Blocks blocks={blocks} />
            </div>
            {(aside || buttons.length > 0) && (
              <footer>
                {aside && <Act button={aside} className="left" />}
                {buttons.map((button) => (
                  <Act key={button.label} button={button} />
                ))}
              </footer>
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, at) => <OneBlock key={`${block.is}-${at}`} block={block} />);
}

function OneBlock({ block }: { block: Block }) {
  switch (block.is) {
    case 'text':
      return (
        <p className={block.meta ? 'meta' : undefined}>
          <Pieces pieces={block.text} />
        </p>
      );
    case 'facts':
      return <Facts facts={block.facts} />;
    case 'notes':
      return <Notes notes={block.notes} />;
    case 'versions':
      return (
        <div className="u-versions">
          {block.versions.map(({ version, notes }) => (
            <section key={version}>
              <h3>{version}</h3>
              <Notes notes={notes} />
            </section>
          ))}
        </div>
      );
    case 'fold':
      return (
        <details open={block.open}>
          <summary>
            {block.title}
            <More />
          </summary>
          <div className="in">
            <Blocks blocks={block.blocks} />
          </div>
        </details>
      );
    case 'command':
      return <Command text={block.text} title={block.title} />;
    case 'progress':
      return (
        <div>
          {block.text && (
            <div className="u-prog">
              <span>{block.text}</span>
              {block.percent !== null && <span>{block.percent}%</span>}
            </div>
          )}
          <Bar percent={block.percent} />
        </div>
      );
    case 'newer':
      return (
        <div className="u-box u-newer">
          <b>{block.title}</b>
          <span>
            <Pieces pieces={block.text} />
          </span>
          {block.button && <Act button={block.button} />}
          {block.percent !== undefined && <Bar percent={block.percent} />}
        </div>
      );
  }
}
