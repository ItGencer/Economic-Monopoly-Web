import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { reqHandler } from '../dist/Economic-Monopoly-Web/server/server.mjs';

const browser = new URL('../dist/Economic-Monopoly-Web/browser/', import.meta.url);
const server = createServer(reqHandler);

before(
  () =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    }),
);
after(() => server.close());

async function open(path, status = 200) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
  assert.equal(response.status, status, path);
  const html = await response.text();
  const document = new JSDOM(html).window.document;
  assert.equal(document.documentElement.lang, 'uk');
  return { html, document, headers: response.headers };
}

test('Головна й правила доступні без JavaScript та мають різні метадані', async () => {
  const home = await open('/');
  const rules = await open('/rules');
  for (const [page, file, heading] of [
    [home, 'index.html', 'Бізнес монополія'],
    [rules, 'rules/index.html', 'Правила гри'],
  ]) {
    const { document } = page;
    assert.ok(readFileSync(new URL(file, browser), 'utf8').includes(heading));
    assert.equal(document.querySelectorAll('main').length, 1);
    assert.equal(document.querySelectorAll('h1').length, 1);
    assert.equal(document.querySelector('main h1')?.textContent, heading);
    assert.ok(document.querySelector('main p')?.textContent);
    assert.ok(document.querySelector('header a[href="/"] img[src="logo.svg"][alt=""]'));
    assert.ok(document.querySelector('header nav details:not([open]) > summary'));
    assert.deepEqual(
      Array.from(document.querySelectorAll('header nav a'), (a) => a.getAttribute('href')),
      ['/', '/play', '/profile', '/rules'],
    );
    assert.ok(document.querySelector('footer a[href="/rules"]'));
    assert.equal(document.querySelector('meta[name="robots"]'), null);
    assert.equal(page.headers.has('x-robots-tag'), false);
    assert.ok(document.querySelector('meta[name="description"]')?.content);
  }
  assert.notEqual(home.document.title, rules.document.title);
  assert.notEqual(
    home.document.querySelector('meta[name="description"]').content,
    rules.document.querySelector('meta[name="description"]').content,
  );
});

test('F01. Усі посилання змісту ведуть до розділів у початковому HTML правил', async () => {
  const { document } = await open('/rules');
  const topics = document.querySelectorAll('main nav a');
  assert.equal(topics.length, 8);
  const sections = document.querySelectorAll('main section');
  assert.equal(sections.length, topics.length);
  for (const [i, link] of topics.entries()) {
    const heading = sections[i].querySelector('h2');
    assert.ok(heading.id);
    assert.equal(link.getAttribute('href'), '/rules#' + heading.id);
    assert.equal(link.textContent.trim(), heading.textContent.trim());
    assert.ok(sections[i].querySelector('a[href="/rules#contents"]'));
  }
  for (const link of document.querySelectorAll('main a')) {
    const { pathname, hash } = new URL(link.getAttribute('href'), 'https://example.test/');
    assert.equal(pathname, '/rules');
    assert.ok(hash);
    assert.equal(document.querySelectorAll(hash).length, 1, hash);
  }
});

test('E07. У пререндері є клітинки, продаж, борг, аукціон і обидва способи перемоги', async () => {
  const { document } = await open('/rules');
  const section = (id) =>
    document.getElementById(id).closest('section').textContent.replace(/\s+/g, ' ');
  assert.equal(document.querySelectorAll('main dt').length, 14);
  assert.match(section('cells'), /Фарт/);
  assert.match(section('circles'), /5 успішних угод.*погасіть борг.*більше нуля/);
  assert.match(section('shares'), /до кидка.*80% ціни купівлі/);
  assert.match(section('debt'), /погашення повертаєтеся.*автоматично.*нульового балансу/);
  assert.match(section('auction'), /75% виграшної ставки.*Банку залишиться 25%/);
  assert.match(section('auction'), /5 000 за 20 акцій.*3 750.*1 250/);
  assert.match(section('victory'), /1 020 акцій.*2–6 чинними картками.*51 бал або більше/);
  assert.match(section('victory'), /один учасник.*перемагає автоматично/);
});

test('E02. Початковий HTML головної містить мету, обидва режими та пояснення про поле', async () => {
  const { document } = await open('/');
  const main = document.querySelector('main');
  const content = main.textContent.replace(/\s+/g, ' ');
  assert.match(content, /2–6 учасників/);
  assert.match(content, /контрольні пакети акцій/);
  assert.match(content, /генеральним директором/);
  assert.match(content, /ботами/);
  assert.match(content, /1024 px.*обидва кола.*перемикайтеся/);
  assert.deepEqual(
    Array.from(main.querySelectorAll('a'), (a) => [a.textContent.trim(), a.getAttribute('href')]),
    [
      ['Доєднатись до гри', '/play?mode=join'],
      ['Створити гру', '/play?mode=create'],
    ],
  );
  assert.doesNotMatch(content, /Доступні партії|Продовжити гру/);
});

test('E05. Сторінки участі віддають лише порожній клієнтський корінь із noindex', async () => {
  for (const path of ['play', 'profile', 'games', 'games/008251-gencer']) {
    assert.ok(!existsSync(new URL(`${path}/index.html`, browser)));
    const { document, html, headers } = await open(`/${path}?nick=private-test`);
    assert.equal(document.querySelector('emw-root')?.innerHTML.trim(), '');
    assert.equal(document.querySelector('meta[name="robots"]')?.content, 'noindex');
    assert.equal(headers.get('x-robots-tag'), 'noindex');
    assert.doesNotMatch(html, /008251|gencer|private-test/);
  }
});

test('E05. Зібраний сервер без cookie не відновлює профіль чи доступ із параметрів URL', async () => {
  const api = `http://127.0.0.1:${server.address().port}/api`;
  const guest = await fetch(api + '/profile?nickname=private-test');
  assert.equal(guest.status, 200);
  assert.equal(guest.headers.get('cache-control'), 'no-store');
  assert.equal(guest.headers.get('x-robots-tag'), 'noindex');
  assert.equal(guest.headers.has('set-cookie'), false);
  assert.equal(await guest.json(), null);
  const denied = await fetch(api + '/games/008251-gencer/membership');
  assert.equal(denied.status, 404);
  assert.doesNotMatch(await denied.text(), /008251|gencer/);
});

test('E03. Обидві форми надходять без даних учасника та коду', async () => {
  for (const mode of ['join', 'create']) {
    const { document, headers, html } = await open(
      `/play?mode=${mode}&nickname=private-test&code=008251`,
    );
    assert.equal(document.querySelector('emw-root')?.innerHTML.trim(), '');
    assert.equal(document.querySelector('meta[name="robots"]')?.content, 'noindex');
    assert.equal(headers.get('x-robots-tag'), 'noindex');
    assert.doesNotMatch(html, /private-test|008251/);
  }
});

test('E05 / F03. HTTP 404 без даних партії з посиланням на головну без JavaScript', async () => {
  for (const path of [
    '/404',
    '/unknown/private-test',
    '/games/008251-gencer/extra?nick=private-test',
  ]) {
    const { document, html } = await open(path, 404);
    assert.doesNotMatch(html, /008251|gencer|private-test/);
    assert.match(document.title, /404/);
    assert.ok(document.querySelector('meta[name="description"]')?.content);
    assert.equal(document.querySelector('meta[name="robots"]')?.content, 'noindex');
    assert.equal(document.querySelectorAll('h1').length, 1);
    assert.match(document.querySelector('main h1').textContent, /404.*Сторінку не знайдено/s);
    assert.equal(document.querySelector('main a[href="/"]')?.textContent.trim(), 'На головну');
  }
});
