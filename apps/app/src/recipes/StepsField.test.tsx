import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { StepsField } from './StepsField.tsx';
import type { StepRow } from './editor-form.ts';

afterEach(cleanup);

function Harness() {
  const [steps, setSteps] = useState<StepRow[]>([
    { id: 's1', text: 'Um' },
    { id: 's2', text: 'Dois' },
    { id: 's3', text: 'Três' },
  ]);
  return (
    <StepsField
      headingId="h"
      title="Passos"
      steps={steps}
      prefix="step"
      errors={{}}
      stepLabel={(n) => `Passo ${String(n)}`}
      upLabel={(n) => `Subir passo ${String(n)}`}
      downLabel={(n) => `Descer passo ${String(n)}`}
      addLabel="Adicionar passo"
      removeLabel="Remover passo"
      onChange={setSteps}
      onEdit={() => undefined}
      onRemoved={() => undefined}
      requestFocus={() => undefined}
    />
  );
}

describe('StepsField status region', () => {
  it('is set again when two moves announce the same position', async () => {
    const u = userEvent.setup();
    render(<Harness />);
    const status = screen.getByRole('status');
    await u.click(screen.getByRole('button', { name: 'Subir passo 3' }));
    const first = status.textContent;
    expect(first).toContain('Passo movido para a posição 2.');
    await u.click(screen.getByRole('button', { name: 'Subir passo 3' }));
    const second = status.textContent;
    expect(second).toContain('Passo movido para a posição 2.');
    expect(second).not.toBe(first);
  });
});
