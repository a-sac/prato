import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdProduct, Product } from '@prato/domain';
import { QuickAdd } from './QuickAdd';
import type { ProductsApi } from './api';

afterEach(cleanup);

const bought = (key: string): HouseholdProduct => ({
  key,
  custom: null,
  usage: { freq: 3, lastWeek: new Date().toISOString().slice(0, 10) },
  recurring: null,
});

function setup(rows: HouseholdProduct[], over: Partial<ProductsApi> = {}, exclude: string[] = []) {
  const created: Product = {
    key: 'name:zorbax tubo',
    name: 'Zorbax Tubo',
    aliases: [],
    aisle: 'other',
    unit: 'unit',
    source: 'custom',
  };
  const list = vi.fn(() => Promise.resolve(rows));
  const create = vi.fn(() =>
    Promise.resolve({ ok: true as const, product: created, created: true }),
  );
  const api: ProductsApi = { list, create, ...over };
  const onAdd = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <QuickAdd label="Adicionar à lista" exclude={exclude} onAdd={onAdd} api={api} />
    </QueryClientProvider>,
  );
  return { create: over.create ? vi.fn() : create, onAdd, ...view };
}

// The index and the combobox are lazy chunks: wait for the real combobox.
const field = () =>
  screen.findByRole('combobox', { name: 'Adicionar à lista' }, { timeout: 15_000 });

describe('QuickAdd', () => {
  it('picking an existing product calls onAdd without a POST', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    const input = await field();
    await user.type(input, 'Leite meio');
    await user.click(await screen.findByRole('option', { name: /Leite meio-gordo/ }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect((onAdd.mock.calls[0]?.[0] as Product).key).toMatch(/^food:/);
    expect(create).not.toHaveBeenCalled();
  });

  it('"Adicionar «X»" POSTs once and hands over the server product', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    const input = await field();
    await user.type(input, 'Zorbax Tubo');
    await user.click(await screen.findByRole('option', { name: /Adicionar «Zorbax Tubo»/ }));
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('Zorbax Tubo');
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({ key: 'name:zorbax tubo' });
  });

  it('shows an error and keeps the text when the POST fails', async () => {
    const user = userEvent.setup();
    const { onAdd } = setup([], {
      create: () => Promise.resolve({ ok: false, error: 'network' }),
    });
    const input = await field();
    await user.type(input, 'Zorbax Tubo');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Precisas de ligação para criar um produto novo.',
    );
    expect(input).toHaveValue('Zorbax Tubo');
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('rejects names over 60 characters without a request', async () => {
    const user = userEvent.setup();
    const { create } = setup([]);
    const input = await field();
    await user.type(input, 'x'.repeat(61));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('até 60 caracteres');
    expect(create).not.toHaveBeenCalled();
  });

  it('renders chips only for products with a positive score, and not excluded ones', async () => {
    const user = userEvent.setup();
    const { onAdd, unmount } = setup(
      [bought('food:leite-meio-gordo'), bought('food:leite-magro')],
      {},
      ['food:leite-magro'],
    );
    const chip = await screen.findByRole(
      'button',
      { name: 'Adicionar Leite meio-gordo' },
      { timeout: 15_000 },
    );
    expect(screen.queryByRole('button', { name: 'Adicionar Leite magro' })).toBeNull();
    await user.click(chip);
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ key: 'food:leite-meio-gordo' }));
    unmount();
    setup([{ ...bought('food:leite-meio-gordo'), usage: { freq: 0, lastWeek: null } }]);
    await field();
    expect(screen.queryByText('Compras habituais')).toBeNull();
  });

  it('is axe clean', async () => {
    const { container } = setup([bought('food:leite-meio-gordo')]);
    await screen.findByRole('button', { name: 'Adicionar Leite meio-gordo' }, { timeout: 15_000 });
    const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });
});
