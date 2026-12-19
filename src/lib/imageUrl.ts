/**
 * Resolve a stored R2 image key to the URL the browser/print pipeline loads.
 * Pure (no Supabase / API imports) so both the print data loader and the
 * live-preview builder share the exact same URL rule without pulling the
 * storage client into unit tests.
 */
export function getProxiedImageUrl(key: string): string {
  if (key.startsWith("data:") || key.startsWith("http://") || key.startsWith("https://")) {
    return key;
  }
  return `/api/storage/image-proxy?key=${encodeURIComponent(key)}`;
}
