import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

// Перевіряємо CSS, який отримує браузер після npm run build.
const browser = new URL('../dist/Economic-Monopoly-Web/browser/', import.meta.url);
const read = (file) => readFileSync(new URL(file, browser), 'utf8');
const index = new JSDOM(read('index.html')).window.document;
const href = index.querySelector('link[rel="stylesheet"]')?.getAttribute('href');
assert.ok(href, 'У збірці немає глобальних стилів');

const { window } = new JSDOM(`
  <style>${read(href)}</style>
  <h1>Бізнес монополія</h1>
  <button class="button">Далі</button>
  <button class="button button--accent">Вибрати</button>
  <button class="button" disabled>Недоступно</button>
  <button class="button" disabled aria-busy="true">Очікування…</button>
  <input class="field" aria-invalid="true">
  <span class="field-error">Помилка</span>
`);
const style = (selector) => window.getComputedStyle(window.document.querySelector(selector));

function luminance(rgb) {
  const channels = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(rgb);
  assert.ok(channels, `Очікувався непрозорий колір, отримано ${rgb}`);
  const [r, g, b] = channels.slice(1).map((value) => {
    const c = Number(value) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('Контраст тексту на базових поверхнях становить щонайменше 4,5 до 1', () => {
  for (const selector of [
    'body',
    '.button',
    '.button--accent',
    ':disabled',
    '[aria-busy]',
    '.field',
    '.field-error',
  ]) {
    const { color, backgroundColor } = style(selector);
    const a = luminance(color);
    const b = luminance(
      selector === '.field-error' ? style('body').backgroundColor : backgroundColor,
    );
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    assert.ok(ratio >= 4.5, `${selector} — ${ratio.toFixed(2)}`);
  }
});

test('Текст зберігає інтервал 1,4 і масштабується разом із заголовком та кнопкою', () => {
  for (const size of [16, 32]) {
    window.document.documentElement.style.fontSize = `${size}px`;
    assert.equal(style('body').fontSize, `${size}px`);
    assert.equal(style('body').lineHeight, `${size * 1.4}px`);
    assert.equal(style('h1').fontSize, `${size * 2}px`);
    assert.equal(style('.button').minBlockSize, `${size * 2.75}px`);
  }
});
