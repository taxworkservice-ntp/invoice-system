/**
 * Sidebar / bottom-nav active matching.
 *
 * A deal (`/deals`, `/deals/new`, `/deals/:id`) belongs to the sales home
 * item (`/home`); document pages keep highlighting `/documents`. Other items
 * use normal path-boundary matching so `/home` never matches `/homes`.
 */
function matchesPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isNavItemActive(pathname: string, itemPath: string): boolean {
  const path = pathname || "/";
  if (itemPath === "/home" && matchesPath(path, "/deals")) return true;
  return matchesPath(path, itemPath);
}
