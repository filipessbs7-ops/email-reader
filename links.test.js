import test from 'node:test';
import assert from 'node:assert/strict';
import { extractLinks, parseDomains, isAllowed, clickLink } from './links.js';

const resposta = (status, location) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: () => location ?? null }
});

test('extrai links de texto e HTML, sem repetir', () => {
  const links = extractLinks(
    'Veja https://exemplo.com/verify?token=1. <a href="https://exemplo.com/a?x=1&amp;y=2">ok</a> https://exemplo.com/verify?token=1.'
  );
  assert.deepEqual(links, ['https://exemplo.com/verify?token=1', 'https://exemplo.com/a?x=1&y=2']);
});

test('lê a lista de sites em vários formatos', () => {
  assert.deepEqual(parseDomains('https://Site.com/x, *.outro.com.br; '), ['site.com', 'outro.com.br']);
  assert.deepEqual(parseDomains(undefined), []);
});

test('só aceita o site liberado e seus subdomínios', () => {
  assert.equal(isAllowed('https://site.com/a', ['site.com']), true);
  assert.equal(isAllowed('https://conta.site.com/a', ['site.com']), true);
  assert.equal(isAllowed('https://falsosite.com/a', ['site.com']), false);
  assert.equal(isAllowed('https://site.com.golpe.net/a', ['site.com']), false);
  assert.equal(isAllowed('https://golpe.net/?u=site.com', ['site.com']), false);
  assert.equal(isAllowed('https://site.com@golpe.net/', ['site.com']), false);
  assert.equal(isAllowed('https://site.com/a', []), false);
});

test('não abre link fora da lista nem fora do filtro', async () => {
  let chamadas = 0;
  const f = async () => { chamadas++; return resposta(200); };
  assert.deepEqual(await clickLink('https://golpe.net', { domains: ['site.com'] }, f), { skipped: true });
  assert.deepEqual(await clickLink('https://site.com/x', { domains: ['site.com'], filter: 'verify' }, f), { skipped: true });
  assert.deepEqual(await clickLink('https://site.com/x', { domains: [] }, f), { skipped: true });
  assert.equal(chamadas, 0);
  assert.deepEqual(await clickLink('https://site.com/verify', { domains: ['site.com'], filter: 'verify' }, f), { success: true, status: 200 });
});

test('para se o link redireciona para fora da lista', async () => {
  const abertos = [];
  const f = async (u) => { abertos.push(u); return resposta(302, 'https://golpe.net/x'); };
  const r = await clickLink('https://site.com/a', { domains: ['site.com'] }, f);
  assert.equal(r.success, false);
  assert.deepEqual(abertos, ['https://site.com/a']);
});
