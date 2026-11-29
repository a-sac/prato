import { nextFloat, seedRng } from '@prato/domain';
import { expect, it } from 'vitest';

it('resolves @prato/domain from source and is deterministic', () => {
  const [a] = nextFloat(seedRng(7));
  const [b] = nextFloat(seedRng(7));
  expect(a).toBe(b);
});
