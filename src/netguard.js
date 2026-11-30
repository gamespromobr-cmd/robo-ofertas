// Proteção contra SSRF: links que chegam dos grupos (de terceiros) só podem levar a endereços públicos da internet.
// Bloqueia localhost, IPs privados/internos, metadados de nuvem e portas que não sejam 80/443,
// checando o DNS de cada endereço e de cada redirecionamento.
import dns from 'node:dns/promises';
import net from 'node:net';

function privateV4(ip) {
  const p = ip.split('.').map(Number);
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 192 && b === 0 && p[2] === 0) || (a === 198 && (b === 18 || b === 19));
}
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return privateV4(mapped[1]);
    return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
  }
  return true;
}

const dnsCache = new Map(); // host -> { ok, at }
export async function guardUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw Object.assign(new Error('endereço inválido'), { unsafe: true }); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error(`protocolo não permitido (${u.protocol})`), { unsafe: true });
  if (u.port && !['80', '443'].includes(u.port)) throw Object.assign(new Error(`porta não permitida (${u.port})`), { unsafe: true });
  if (u.username || u.password) throw Object.assign(new Error('endereço com usuário/senha não permitido'), { unsafe: true });
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw Object.assign(new Error('endereço interno bloqueado'), { unsafe: true });
  }
  const cached = dnsCache.get(host);
  if (cached && Date.now() - cached.at < 10 * 60000) {
    if (!cached.ok) throw Object.assign(new Error('endereço interno bloqueado'), { unsafe: true });
    return u;
  }
  let addrs;
  // Nos testes automáticos não há DNS (as respostas são simuladas); a checagem de IP literal continua valendo
  if (process.env.NETGUARD_SKIP_DNS === '1' && !net.isIP(host)) return u;
  if (net.isIP(host)) addrs = [{ address: host }];
  else {
    try { addrs = await dns.lookup(host, { all: true }); } catch { throw Object.assign(new Error(`domínio não encontrado (${host})`), { unsafe: true }); }
  }
  const ok = addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  if (dnsCache.size > 5000) dnsCache.clear();
  dnsCache.set(host, { ok, at: Date.now() });
  if (!ok) throw Object.assign(new Error('endereço interno bloqueado'), { unsafe: true });
  return u;
}

/** fetch para endereços de terceiros: segue redirecionamentos um a um, checando cada destino. */
export async function safeFetch(url, opts = {}, { maxHops = 6 } = {}) {
  let current = url;
  for (let i = 0; i <= maxHops; i++) {
    await guardUrl(current);
    const res = await fetch(current, { ...opts, redirect: 'manual' });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc && opts.redirect !== 'manual') {
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('redirecionamentos demais');
}

/** Lê o corpo como texto, parando num limite de tamanho. */
export async function readLimited(res, maxBytes = 2_000_000) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    chunks.push(value);
    if (size >= maxBytes) { reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(chunks).toString('utf8');
}
export async function readBufferLimited(res, maxBytes = 8_000_000) {
  return Buffer.from(await readLimited(res, maxBytes), 'utf8');
}
