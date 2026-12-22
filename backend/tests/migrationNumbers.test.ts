import fs from 'fs';
import path from 'path';
import { it, expect } from 'vitest';

it('every migration has its own number: a second file with the same number never runs', () => {
  const files = fs.readdirSync(path.join(__dirname, '../src/db/migrations')).filter((f) => f.endsWith('.sql'));
  const numbers = files.map((f) => parseInt(f, 10));
  expect(numbers.filter((n, i) => numbers.indexOf(n) !== i)).toEqual([]);
});
