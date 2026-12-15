import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeRecipes } from '@/test/fake-recipes';

// 026h: the lazy food autocomplete in the recipe editor, over the real catalog.

// 026h: focus survives the swap from the plain name field to the lazy combobox.
const gate = vi.hoisted(() => {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((r) => {
    open = r;
  });
  return { wait, open };
});
vi.mock('@/components/food-combobox', async (orig) => {
  await gate.wait;
  return orig();
});

afterEach(() => {
  cleanup();
  markSignedOut(false);
  onlineManager.setOnline(true);
});

describe('focus across the lazy swap (026h)', () => {
  it('keeps focus, caret and text when the plain name field becomes the combobox', async () => {
    const u = userEvent.setup();
    const queryClient = createQueryClient();
    const history = createMemoryHistory({ initialEntries: ['/hoje', '/receitas/nova'] });
    const router = createAppRouter({
      history,
      queryClient,
      auth: fakeAuth(FAKE_ME),
      recipes: fakeRecipes(),
    });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { level: 1 });
    const group = screen.getByRole('group', { name: 'Ingrediente 1' });
    const plain = within(group).getByRole('textbox', { name: 'Nome' });
    await u.type(plain, 'arroz');
    expect(plain).toHaveFocus();
    gate.open();
    const box = await within(group).findByRole('combobox', { name: 'Nome' }, { timeout: 8000 });
    expect(box).not.toBe(plain);
    await waitFor(() => {
      expect(box).toHaveFocus();
    });
    expect(box).toHaveValue('arroz');
    expect((box as HTMLInputElement).selectionStart).toBe(5);
  }, 20_000); // 066h: the route chunk is lazy, so the first load is slower
});
