import { useDeckCoordinators } from '@/app/queries.ts';

/** The Coordinator that wrote in the user's preferences, as the user knows it. */
export function useWriter(id: string | null): string {
  const title = useDeckCoordinators(null).data?.rows.find((row) => row.id === id)?.title;
  return title ? `「${title}」` : '一个 Coordinator';
}
