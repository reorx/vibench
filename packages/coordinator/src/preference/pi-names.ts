// What a name after pi/ means: [provider/]model[:effort], in the models Pi has on the device, each a provider/model
// (kb/plans/2026-12-25-pi-support/coordinator.md「Pi 的名字」). The model may have slashes and a colon of its own
// (openrouter/qwen/qwen3:free), so it is never cut before it has been looked for whole. Pure functions.
import { type ModelCatalog, PI_MODELS_SHOWN, withColon } from '@vibench/prompts';
import type { AgentCatalog } from '../host.ts';

type Models = Readonly<Record<string, readonly string[]>>;

/** words: what was written after pi/, without the effort. model: also given when only the effort is wrong. */
export interface PiName {
  problem: 'unknown_model' | 'ambiguous_model' | 'ambiguous_provider' | 'unsupported_effort' | 'slash_effort' | null;
  words: string;
  model: string | null;
  effort: string | null;
  /** The IDs an ambiguous name fits, of each family the newest. */
  fits: string[];
}

/** One piece of an ID between its slashes: claude-opus-5-6 is the words claude opus and the version 5.6, as 5-6 is. */
interface Piece {
  text: string;
  segments: string[];
  words: string[];
  version: number[];
  date: string;
}
interface Model {
  id: string;
  provider: string;
  pieces: Piece[];
  /** After the first colon: free, batch, 0. It says which variant, and counts only where it is written. */
  suffix: string;
}

const isNumber = (segment: string) => /^\d+(?:\.\d+)*$/.test(segment);

function pieceOf(text: string): Piece {
  const segments = text.split('-').flatMap((each) => (isNumber(each) ? each.split('.') : each || []));
  const date = segments.find((segment) => /^\d{8}$/.test(segment)) ?? '';
  const numbers = segments.filter((segment) => isNumber(segment) && segment !== date);
  return {
    text,
    segments,
    words: segments.filter((segment) => !isNumber(segment)),
    version: numbers.map(Number),
    date,
  };
}

/** The pieces before the first colon and what stands after it. */
function cut(text: string) {
  const at = text.indexOf(':');
  const body = at < 0 ? text : text.slice(0, at);
  return { tokens: body.split('/'), suffix: at < 0 ? '' : text.slice(at + 1) };
}

function modelOf(id: string): Model {
  const { tokens, suffix } = cut(id.toLowerCase());
  const [provider = '', ...rest] = tokens;
  return { id, provider, pieces: rest.map(pieceOf), suffix };
}

const within = (all: string[], some: string[]) => all.some((_, i) => some.every((each, j) => all[i + j] === each));
const atEnd = (all: string[], some: string[]) => some.every((each, j) => all[all.length - some.length + j] === each);

/** Piece by piece from the last one back: opus and anthropic/opus fit openrouter/anthropic/claude-opus-5.6. */
const fitting = (models: readonly Model[], name: Piece[], fits: (its: Piece, piece: Piece) => boolean) =>
  models.filter(
    ({ pieces }) =>
      name.length <= pieces.length &&
      name.every((piece, i) => fits(pieces[pieces.length - name.length + i]!, piece)),
  );

/** With the version that is written; without one, also those that have it between the words. */
function fittingOne(models: readonly Model[], name: Piece[]): Model[] {
  const found = fitting(models, name, (its, piece) => within(its.segments, piece.segments));
  return found.length ? found : fitting(models, name, (its, piece) => within(its.words, piece.segments));
}

/** The same but for version and date. */
const familyOf = ({ provider, pieces, suffix }: Model) =>
  JSON.stringify([provider, ...pieces.map(({ words }) => words.join('-')), suffix]);

function newer(a: Model, b: Model): Model {
  const [x, y] = [a.pieces.at(-1), b.pieces.at(-1)];
  if (!x || !y) return a;
  for (let i = 0; i < Math.max(x.version.length, y.version.length); i++) {
    const diff = (x.version[i] ?? 0) - (y.version[i] ?? 0);
    if (diff) return diff > 0 ? a : b;
  }
  return x.date >= y.date ? a : b;
}

/** Of each family the newest, in the order the families come in. */
function newestOfEach(models: readonly Model[]): Model[] {
  const newest = new Map<string, Model>();
  for (const model of models) {
    const family = familyOf(model);
    const held = newest.get(family);
    newest.set(family, held ? newer(held, model) : model);
  }
  return [...newest.values()];
}

/** The models a name fits, one family of one provider's when it is clear, and what is wrong with it. */
function find(name: string, all: readonly Model[]): { problem: PiName['problem']; found: Model[] } {
  const unknown = { problem: 'unknown_model' as const, found: [] };
  const { tokens, suffix } = cut(name);
  if (tokens.some((token) => !token)) return unknown;
  // What stands before a slash is the provider, logged in or not: another one that has the model asks another price.
  const provider = tokens.length > 1 ? tokens.shift() : undefined;
  const pieces = tokens.map(pieceOf);
  const scope = all.filter((model) => model.suffix === suffix && (!provider || model.provider === provider));
  // Each provider by itself: one more of them never turns a name to its models, it makes the name ambiguous.
  const found = [...Map.groupBy(scope, (model) => model.provider).values()].flatMap((own) => fittingOne(own, pieces));
  if (!found.length) return unknown;
  // Whose it is comes first, whatever each of them calls it and however close it is: the price is another one.
  if (new Set(found.map((model) => model.provider)).size > 1) return { problem: 'ambiguous_provider', found };
  // claude-opus-5 is that model and not the newest. Then the plain one before its variants: sol is gpt-6.2-sol, not
  // gpt-6.2-sol-healthcare.
  const last = pieces.at(-1)!.words;
  const whole = fitting(found, pieces, (its, piece) => its.text === piece.text);
  const named = whole.length ? whole : found;
  const plain = last.length ? named.filter((model) => atEnd(model.pieces.at(-1)!.words, last)) : [];
  const clear = plain.length ? plain : named;
  return { problem: new Set(clear.map(familyOf)).size > 1 ? 'ambiguous_model' : null, found: clear };
}

/** text: as it was written after pi/. models: the IDs Pi has and their efforts. */
export function resolvePi(text: string, models: Models): PiName {
  const all = Object.keys(models).map(modelOf);
  const exact = (words: string) => all.filter(({ id }) => id.toLowerCase() === words.toLowerCase());
  const read = (words: string): PiName => {
    const same = exact(words);
    const { problem, found } = same.length ? { problem: null, found: same } : find(words.toLowerCase(), all);
    const ids = newestOfEach(found).map(({ id }) => id);
    return { problem, words, model: problem ? null : ids[0]!, effort: null, fits: problem ? ids : [] };
  };
  // Told by the words alone, as for the others: only a model of that very name goes before it.
  if (withColon('pi/' + text) !== 'pi/' + text && !exact(text).length)
    return { problem: 'slash_effort', words: text, model: null, effort: null, fits: [] };
  const whole = read(text);
  const at = text.lastIndexOf(':');
  if (whole.problem !== 'unknown_model' || at < 0) return whole;
  const [words, effort] = [text.slice(0, at), text.slice(at + 1).toLowerCase()];
  if (!effort) return { ...whole, words };
  const named = read(words);
  if (named.model === null) return named;
  const level = models[named.model]!.find((each) => each.toLowerCase() === effort);
  return level === undefined ? { ...named, problem: 'unsupported_effort' } : { ...named, effort: level };
}

/** Of each provider's families the newest, `limit` of them; more: how many families are left out. */
export function newestPi(models: Models, limit: number): { models: Record<string, readonly string[]>; more: number } {
  const all = newestOfEach(Object.keys(models).map(modelOf));
  const shown = all.slice(0, limit).map(({ id }) => [id, models[id]!] as const);
  return { models: Object.fromEntries(shown), more: all.length - shown.length };
}

/** The catalog as an Agent is told it: Pi can have hundreds of models, and is not mentioned where it cannot run. */
export function shownModels({ pi, ...others }: AgentCatalog): ModelCatalog {
  return pi ? { ...others, pi: newestPi(pi, PI_MODELS_SHOWN) } : others;
}
