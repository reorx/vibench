import type { DeckLayout } from '@/lib/api/types.ts';
import type { DemoCoordinator } from '../coordinator/home-demo.ts';
import type { Stage } from './stage.ts';

function opened(record: DemoCoordinator) {
  const reopened = record.demo.work.entries.findLast(
    (entry) => entry.kind === 'system.event' && entry.content.event === 'coordinator_reopened',
  );
  return reopened?.at ?? record.createdAt;
}

function initialOrder(stage: Stage) {
  const open = (stage.world.coordinators ?? [])
    .filter((record) => record.demo.work.life.state === 'open')
    .sort((a, b) => opened(a).localeCompare(opened(b)) || a.id.localeCompare(b.id));
  return [...new Set(open.map((record) => record.projectId))].reverse();
}

export function layoutOf(stage: Stage): DeckLayout {
  const kept = (stage.world.deckLayout ??= {});
  const projects = (kept.projects ??= initialOrder(stage));
  const updatedAt = (kept.updatedAt ??= stage.now());
  const added = stage.world.projects
    .filter((p) => !projects.includes(p.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { pinned: [...(kept.pinned ?? [])], projects: [...projects, ...added.map((p) => p.id)], updatedAt };
}

export function projectPresence(stage: Stage, record: DemoCoordinator) {
  const { projectId } = record;
  if (
    stage.world.coordinators?.some(
      (other) => other.id !== record.id && other.projectId === projectId && other.demo.work.life.state === 'open',
    )
  )
    return;
  const kept = (stage.world.deckLayout ??= {});
  const rest = (kept.projects ?? initialOrder(stage)).filter((id) => id !== projectId);
  kept.projects = record.demo.work.life.state === 'open' ? [projectId, ...rest] : rest;
  kept.updatedAt = stage.now();
  stage.push({ type: 'deck.layout.updated', layout: layoutOf(stage) });
}
