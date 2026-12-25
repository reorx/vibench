import { validName } from '../workers/registry.ts';

// A name is the last part of the branch and the directory, which the device makes of the branch. The worktrees of Issues
// are beside these, by number, on branches of the same prefix: a name begins with a letter, so the two never meet.

/** The same rule as a Worker's name: it refuses t5 too, which is another Task in another Coordinator. */
export const validWorktreeName = validName;

export const worktreeBranch = (name: string): string => `vibench/${name}`;
