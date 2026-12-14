import { isYupooAlbum } from './platforms/yupoo';

const TRACKING_PARAM = /^(utm_.*|gclid|fbclid|ref)$/i;

/** Forma única do link, para reconhecer o mesmo produto importado de novo */
export function normalizeSourceUrl(raw: string): string {
  const url = new URL(raw.trim());
  url.hash = '';
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }
  // Álbum da Yupoo: só o número identifica o álbum, e sem uid=1 a página responde 404
  const album = url.hostname.endsWith('.yupoo.com') ? url.pathname.match(/^\/albums\/(\d+)/) : null;
  if (album) {
    url.protocol = 'https:';
    url.pathname = `/albums/${album[1]}`;
    url.search = '?uid=1';
  }
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString().replace(/\/(?=\?|$)/, '');
}

/** O que buscar: álbum da Yupoo na forma normalizada (o link colado pode dar 404) */
export function fetchTarget(link: string): string {
  const normalized = normalizeSourceUrl(link);
  return isYupooAlbum(new URL(normalized)) ? normalized : link;
}

/** O link como pode ficar na auditoria: normalizado, sem rastreio, usuário ou senha */
export function auditSourceUrl(raw: unknown): string {
  try {
    const url = new URL(normalizeSourceUrl(String(raw)));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'inválido';
    url.username = '';
    url.password = '';
    return url.toString().slice(0, 2048);
  } catch {
    return 'inválido';
  }
}
