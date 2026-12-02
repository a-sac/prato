/**
 * Full-page navigation to a server-provided URL (013a: the OAuth consent page after sign-in, the
 * client's callback after consent). A `location` assignment, never a `<form>` POST: CSP
 * `form-action 'self'` would block a form whose response redirects to claude.ai.
 * Its own module so component tests can replace it.
 */
export function leavePage(url: string): void {
  window.location.assign(url);
}
