import type { Ref } from 'react';
import type { LinkProps } from 'react-router';
import type { DeckIssueRow, DeckProject, DeckProjectRow } from '@/lib/api/types.ts';
import type { DeckCoordinatorTarget } from './coordinator-link.ts';
export type DeckTag = Pick<DeckIssueRow, 'id' | 'number' | 'title' | 'projectId' | 'projectName' | 'openCoordinators'>;
/** Another Issue named inside one: a dependency, or one its session created. */
export type VisitIssue = (issue: { id: string; number: number }) => void;
export interface ScopeProps {
  scope: string | null;
}
/** Where a row that names a Coordinator, or something of it, leads. */
export type CoordinatorLink = (
  id: string,
  target?: DeckCoordinatorTarget,
) => Pick<LinkProps, 'to' | 'state' | 'replace' | 'onAuxClick'>;
export interface IssueGroupsProps extends ScopeProps {
  selectedId: string | null;
  onOpen: (id: string) => void;
  /** Into the composer, or out of it. */
  onTag: (issue: DeckTag) => void;
  /** Those in the composer. */
  tagged: readonly string[];
  createdId: string | null;
}
export interface IssueDrawerProps extends ScopeProps {
  id: string;
  onOpen: (id: string) => void;
  onClose: () => void;
  onTag: (issue: DeckTag) => void;
}
export interface StartComposerHandle {
  addIssue: (issue: DeckTag) => void;
  /** In, or out where it is in already. */
  toggleIssue: (issue: DeckTag) => void;
  /** For that project, unless something is already written for another. */
  focus: (projectId?: string) => void;
  /** Begins, where 开工 would. False: the key is for what the composer is asking just now. */
  start: () => boolean;
}
export interface StartComposerProps extends ScopeProps {
  ref?: Ref<StartComposerHandle>;
  projects: DeckProjectRow[] | undefined;
  confirmedProject?: DeckProject;
  /** Without it nothing is noted as an Issue here. */
  onCreated?: (id: string) => void;
  /** The project chosen on opening, while the draft has nothing written for another. */
  initialProjectId?: string;
  /** Takes the user to the new Coordinator; the composer does it without. */
  onStarted?: (id: string) => void;
}
