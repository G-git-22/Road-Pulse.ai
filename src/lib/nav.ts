export type Page = 'dashboard' | 'map' | 'fleet' | 'drivers' | 'trips' | 'events' | 'risk' | 'relay' | 'analytics' | 'system';

export const PAGES: Page[] = ['dashboard', 'map', 'fleet', 'drivers', 'trips', 'events', 'risk', 'relay', 'analytics', 'system'];

export function go(page: Page, id?: string) {
  window.location.hash = `/${page}${id ? `/${encodeURIComponent(id)}` : ''}`;
}

export function parse(hash: string): { page: Page; id?: string } {
  const [, page, id] = hash.replace(/^#/, '').split('/');
  if ((PAGES as string[]).includes(page)) return { page: page as Page, id: id ? decodeURIComponent(id) : undefined };
  return { page: 'dashboard' };
}
