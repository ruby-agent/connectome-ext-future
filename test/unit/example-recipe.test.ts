import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '../../src/config.js';

test('recipe/example.recipe.json: its config parses', () => {
  const recipe = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'recipe', 'example.recipe.json'), 'utf8'));
  expect(Object.keys(recipe.extensions)).toEqual(['future']);
  const c = parseConfig(recipe.extensions.future.config);
  expect(c.timeZone).toBe('Europe/Berlin');
  expect(c.future.debounceMinutes).toBe(10);
});
