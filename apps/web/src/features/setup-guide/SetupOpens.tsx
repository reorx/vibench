import { Navigate, useLocation } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useSetupGuide } from '@/app/queries.ts';
import { hosted } from '@/app/runtime.ts';
import { useTellInstalled } from './use-app-install.ts';

// Apart from the guide's other pieces: it is in the main chunk, and takes none of their styles there.

/** After the first login the host's own home page opens the guide; any other page, and a phone's, is left alone. */
export function SetupOpens() {
  const guide = useSetupGuide().data;
  const { pathname, search } = useLocation();
  // Here too: the App opens at the home page, and may be the first to know that it is one (Safari).
  useTellInstalled();
  if (hosted.connection || pathname !== '/' || search || !guide?.shouldOpen) return null;
  return <Navigate replace to={paths.welcome()} />;
}
