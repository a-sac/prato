import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertDialog } from './alert-dialog';

afterEach(cleanup);

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

function setup() {
  const onAction = vi.fn();
  render(
    <AlertDialog
      triggerLabel="Apagar"
      title="Apagar a lista?"
      description="Não dá para desfazer."
      cancelLabel="Manter lista"
      actionLabel="Apagar lista"
      onAction={onAction}
    />,
  );
  return { onAction, trigger: screen.getByRole('button', { name: 'Apagar' }) };
}

describe('AlertDialog (012e AC13, DR-31)', () => {
  it('opens an alertdialog labelled by its title and described by its body; the safe choice has focus', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Apagar' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar a lista?' });
    expect(dialog).toHaveAccessibleDescription('Não dá para desfazer.');
    expect(screen.getByRole('button', { name: 'Manter lista' })).toHaveFocus();
    expect((await axe.run(dialog, axeOpts)).violations).toEqual([]);
  });

  it('Escape keeps things as they were and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const { onAction, trigger } = setup();
    trigger.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it('the safe choice closes without acting; focus back on the trigger', async () => {
    const user = userEvent.setup();
    const { onAction, trigger } = setup();
    await user.click(trigger);
    await user.click(await screen.findByRole('button', { name: 'Manter lista' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onAction).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it('focus is trapped: Tab cycles within the dialog', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Apagar' }));
    const dialog = await screen.findByRole('alertdialog');
    for (let i = 0; i < 4; i++) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it('the action closes the dialog and runs once', async () => {
    const user = userEvent.setup();
    const { onAction } = setup();
    await user.click(screen.getByRole('button', { name: 'Apagar' }));
    await user.click(await screen.findByRole('button', { name: 'Apagar lista' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
