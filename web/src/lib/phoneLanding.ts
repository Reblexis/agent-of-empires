/** Desktop width, from which the sidebar sits beside the main pane. */
const WIDE_PX = 768;

/**
 * Whether the session list shows when aoe opens (docs/guides/web/dashboard.md): always on a wide screen, and on a
 * phone unless the address opens a session.
 */
export function sidebarOpenAtStart(width: number, pathname: string): boolean {
  return width >= WIDE_PX || !pathname.startsWith("/session/");
}
