// Локальна перевірка без запису. Не входить до збірки Angular.
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const source = String.raw`D:\IT Project\Frontend Developer\Project\Economic-Monopoly`;
const target = String.raw`D:\IT Project\Frontend Developer\Project\Economic-Monopoly-Web`;
const read = (root, path) => {
  const name = join(root, path);
  assert.equal(realpathSync.native(name), name, 'Шлях перенаправлено: ' + name);
  return readFileSync(name, 'utf8');
};

try {
  assert.equal(process.platform, 'win32', 'Перевірка призначена для локальних шляхів Windows');
  assert.equal(resolve(process.cwd()), target, 'Запустіть із кореня Economic-Monopoly-Web');
  assert.equal(realpathSync.native('.'), target, 'Невідповідний каталог сайту');
  assert.equal(realpathSync.native(source), source, 'Невідповідний каталог документації');
  assert.equal(realpathSync.native(fileURLToPath(import.meta.url)), join(target, 'tools', 'check-workspace.mjs'));
  assert.equal(JSON.parse(read(target, 'package.json')).name, 'economic-monopoly-web');
  assert.ok(JSON.parse(read(target, 'angular.json')).projects['Economic-Monopoly-Web']);
  const instructions = read(target, 'AGENTS.md');
  assert.ok(instructions.includes('SOURCE_PATH = `' + source + '`'));
  assert.ok(instructions.includes('TARGET_PATH = `' + target + '`'));
  for (const path of ['CODEX.md', 'PROJECT_PROGRESS.md', 'design/board.js', 'design/prices.js']) {
    assert.ok(read(source, path).length, 'Порожній файл ' + path);
  }
  const plan = read(target, 'DEVELOPMENT_PLAN.md');
  const diagrams = [['mind-map', 'M', 1], ['flowchart', 'F', 31], ['state-diagram', 'S', 6]];
  for (const [name, prefix, count] of diagrams) {
    const js = read(source, 'docs/e08/' + name + '.js');
    const ids = [...js.matchAll(/(?:flow|sheet)\(\s*['"]([MFS]\d+)['"]/g)].map(m => m[1]);
    const expected = Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, '0'));
    assert.deepEqual(ids.sort(), expected, 'Змінився перелік вузлів ' + name + '. Звірте план із E08.');
    for (const id of ids) assert.ok(plan.includes(id), 'Перевірте план для ' + id);
  }
  console.log('Джерело для читання:', source);
  console.log('Робоча папка:', target);
  console.log('Angular і 38 позначень діаграм знайдено. Зміст правил перевіряйте окремо.');
} catch (error) {
  console.error('Перевірка не пройдена.', error.message);
  process.exitCode = 1;
}
