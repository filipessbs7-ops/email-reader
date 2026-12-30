// Regras do auto-clique: só abre links de sites que o usuário liberou.

const URL_REGEX = /https?:\/\/[^\s<>"')\]]+/g;
const MAX_REDIRECTS = 5;

export function extractLinks(text) {
  const links = (text || '').match(URL_REGEX) || [];
  return Array.from(new Set(links.map(l => l.replace(/&amp;/g, '&').replace(/[.,;:!?]+$/, ''))));
}

// "https://Site.com/x, *.outro.com" -> ["site.com", "outro.com"]
export function parseDomains(value) {
  return String(value || '')
    .split(/[\s,;]+/)
    .map(d => d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/[/:].*$/, ''))
    .filter(d => d.includes('.'));
}

export function isAllowed(url, domains) {
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    const host = hostname.toLowerCase();
    return domains.some(d => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

export async function clickLink(url, { domains, filter = '' }, fetchFn = fetch) {
  if (!isAllowed(url, domains)) return { skipped: true };
  if (filter && !url.toLowerCase().includes(filter.toLowerCase())) return { skipped: true };

  try {
    let current = url;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const res = await fetchFn(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) EmailReader77' }
      });
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location) return { success: res.ok, status: res.status };

      current = new URL(location, current).href;
      if (!isAllowed(current, domains)) {
        return { success: false, error: `redireciona para um site não liberado (${new URL(current).hostname})` };
      }
    }
    return { success: false, error: 'redirecionamentos demais' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}
