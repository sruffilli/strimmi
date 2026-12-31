// The LAN server's paths, used by the server, the TV app, and the phone page.

export const ROUTES = {
  info: '/info',
  pair: '/pair',
  pairReset: '/pair/reset',
  setupState: '/setup-state',
  setupActions: '/setup-actions',
} as const;

export function setupActionPath(id: number): string {
  return ROUTES.setupActions + '/' + encodeURIComponent(String(id));
}
