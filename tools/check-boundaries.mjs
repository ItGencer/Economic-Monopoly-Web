import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { relative, sep } from 'node:path';
import { readConfiguration } from '@angular/compiler-cli';
import ts from 'typescript';

const { rootNames, options, errors } = readConfiguration('tsconfig.app.json');
if (errors.length) {
  throw new Error(
    errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'),
  );
}

const localPath = (file) => relative(process.cwd(), file).split(sep).join('/');
const isContract = (path) => path.startsWith('src/contracts/');
const serverPackage = /^(?:@angular\/(?:ssr|platform-server)|express|pg|socket\.io)(?:\/|$)/;

// E05 / M01. Angular збирає SSR і браузер разом. Навіть імпорт типу з сервера
// зв'язує клієнт із внутрішньою моделлю партії замість публічного контракту.
const files = rootNames.filter((file) => {
  const path = localPath(file);
  const client = path === 'src/main.ts' || path.startsWith('src/app/') || isContract(path);
  return client && !path.endsWith('.server.ts');
});
const allowed = new Set(files.map(localPath));
if (!allowed.has('src/main.ts')) throw new Error('Не знайдено вхідний файл клієнта src/main.ts');

function canImport(file, name) {
  if (isBuiltin(name) || serverPackage.test(name)) return false;

  const { resolvedModule } = ts.resolveModuleName(name, file, options, ts.sys);
  if (!resolvedModule) return false;
  const contract = isContract(localPath(file));
  if (resolvedModule.isExternalLibraryImport) return !contract;

  const target = localPath(resolvedModule.resolvedFileName);
  return allowed.has(target) && (!contract || isContract(target));
}

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const { importedFiles } = ts.preProcessFile(source, true, true);
  for (const { fileName, pos } of importedFiles) {
    if (!canImport(file, fileName)) {
      const line = source.slice(0, pos).split('\n').length;
      console.error(`${localPath(file)}:${line} — заборонений або невідомий імпорт "${fileName}"`);
      process.exitCode = 1;
    }
  }
}

if (!process.exitCode) {
  console.log(`Перевірено межі клієнта й контрактів. Файлів: ${files.length}.`);
}
