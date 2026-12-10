/**
 * @fileoverview Атомарная запись файлов
 * @module lv24-opencode-consilium
 */

import { mkdirSync, renameSync, unlinkSync, writeFileSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { errorMessage } from './errors.js';

/**
 * Атомарно записывает файл: создаёт родительский каталог, пишет во временный
 * файл рядом с целевым и переименовывает его. При ошибке удаляет временный
 * файл и бросает ошибку с путём назначения.
 */
export function writeFileAtomic(target: string, content: string): void {
  const directory = dirname(target);
  mkdirSync(directory, { recursive: true });
  const temporaryPath = join(directory, '.'+basename(target)+'.'+randomUUID()+'.tmp');
  let created=false;
  try {
    const fd=openSync(temporaryPath,'wx',0o600);created=true;
    try{writeFileSync(fd,content,'utf-8');fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(temporaryPath, target);
  } catch (error) {
    try {
      if(created)unlinkSync(temporaryPath);
    } catch {
      // Уборка временного файла не должна маскировать исходную ошибку
    }
    throw new Error(`Не удалось записать ${target}: ${errorMessage(error)}`);
  }
}
