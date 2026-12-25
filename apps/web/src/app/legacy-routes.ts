// Remove one entry when Coordinator takes over that address. Keep the encoded path intact.
export const legacyRoutes: Record<string, (pathname: string) => string> = {
  home: () => '/v1',
  coordinators: () => '/',
  'projects/:projectId/deck': (path) => path.replace(/\/deck\/*$/i, ''),
  'herdr': signalBox,
  'herdr/:deviceId/:paneId': signalBox,
  'prompts': signalBox,
  'prompts/templates/new': signalBox,
  'prompts/templates/:templateId': signalBox,
  'prompts/:promptKey': signalBox,
  'agents': signalBox,
  'appearance': signalBox,
  'projects/:projectId/board': signalBox,
  'projects/:projectId/issues/new': signalBox,
  'issues/:issueId': signalBox,
  'issues/:issueId/sessions/:sessionId': signalBox,
  'issues/:issueId/edit': signalBox,
  'issues/:issueId/items/:itemId/versions/:version': signalBox,
  'workbench': signalBox,
  'workbench/issues/:issueId': signalBox,
  'workbench/issues/:issueId/items/:itemId/versions/:version': signalBox,
};

export function signalBox(pathname: string) {
  return '/v1' + pathname;
}
