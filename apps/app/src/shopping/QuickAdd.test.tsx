import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdProduct, Product } from '@prato/domain';
import { QuickAdd } from './QuickAdd';
import { ProductsLoadError } from './api';
import type { ProductsApi } from './api';

// The index and combobox are lazy chunks: a cold first load can exceed the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

const gate = vi.hoisted(() => ({ disabled: false }));
vi.mock('./use-product-index', async (orig) => {
  const real = await orig<typeof import('./use-product-index')>();
  return {
    useProductIndex: (rows: Parameters<typeof real.useProductIndex>[0]) => {
      const index = real.useProductIndex(rows);
      return gate.disabled ? undefined : index;
    },
  };
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  gate.disabled = false;
});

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
  const setRecurring = vi.fn(() => Promise.reject(new Error('unused')));
  const api: ProductsApi = { list, create, setRecurring, ...over };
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

  it('a second tap on the create option while the POST is pending sends nothing more', async () => {
    const user = userEvent.setup();
    let resolve: (v: Awaited<ReturnType<ProductsApi['create']>>) => void = () => undefined;
    const create = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<ProductsApi['create']>>>((r) => {
          resolve = r;
        }),
    );
    const { onAdd } = setup([], { create });
    const input = await field();
    await user.type(input, 'Zorbax Tubo');
    const option = await screen.findByRole('option', { name: /Adicionar «Zorbax Tubo»/ });
    await user.click(option);
    await user.keyboard('{Enter}');
    expect(create).toHaveBeenCalledTimes(1);
    resolve({
      ok: true,
      created: true,
      product: {
        key: 'name:zorbax tubo',
        name: 'Zorbax Tubo',
        aliases: [],
        aisle: 'other',
        unit: 'unit',
        source: 'custom',
      },
    });
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
    });
    expect(create).toHaveBeenCalledTimes(1);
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

  it('the frequent heading is h3 by default and h2 when the host asks (axe heading-order)', async () => {
    const { unmount } = setup([bought('food:leite-meio-gordo')]);
    expect(
      await screen.findByRole(
        'heading',
        { level: 3, name: 'Compras habituais' },
        { timeout: 15_000 },
      ),
    ).toBeInTheDocument();
    unmount();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const api: ProductsApi = {
      list: () => Promise.resolve([bought('food:leite-meio-gordo')]),
      create: () => Promise.reject(new Error('unused')),
      setRecurring: () => Promise.reject(new Error('unused')),
    };
    render(
      <QueryClientProvider client={client}>
        <QuickAdd
          label="Adicionar à lista"
          exclude={[]}
          onAdd={vi.fn()}
          api={api}
          headingLevel={2}
        />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole(
        'heading',
        { level: 2, name: 'Compras habituais' },
        { timeout: 15_000 },
      ),
    ).toBeInTheDocument();
  });

  it('offline: a new name shows the notice, sends nothing and keeps the text', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    const input = await field();
    onlineManager.setOnline(false);
    await user.type(input, 'Zorbax Tubo');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Precisas de ligação');
    expect(create).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    expect(input).toHaveValue('Zorbax Tubo');
  });

  it('the Adicionar button adds an existing name without a POST', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    const input = await field();
    await user.type(input, 'Leite meio-gordo');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not add an excluded product typed by name', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([], {}, ['food:leite-meio-gordo']);
    const input = await field();
    await user.type(input, 'Leite meio-gordo');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('já está na lista');
    expect(onAdd).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('keyboard only: Enter with the menu open adds the typed text when no option is focused', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    await user.click(await field());
    await user.keyboard('Zorbax Tubo');
    await screen.findByRole('listbox');
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
    });
    expect(create).toHaveBeenCalledWith('Zorbax Tubo');
  });

  it('keyboard only: Enter picks the focused option', async () => {
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    await user.click(await field());
    await user.keyboard('Leite meio');
    await screen.findByRole('option', { name: /Leite meio-gordo/ });
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect((onAdd.mock.calls[0]?.[0] as Product).key).toMatch(/^food:/);
    expect(create).not.toHaveBeenCalled();
  });

  it('before the index loads, an excluded typed name is not added again', async () => {
    gate.disabled = true;
    const user = userEvent.setup();
    const { create, onAdd } = setup([], {}, ['name:zorbax tubo']);
    await user.type(screen.getByRole('textbox', { name: 'Adicionar à lista' }), ' Zorbax  TUBO ');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('já está na lista');
    expect(create).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('a punctuation-only name shows a neutral error without a request', async () => {
    const user = userEvent.setup();
    const { create } = setup([]);
    const input = await field();
    await user.type(input, '...');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('letras ou números');
    expect(create).not.toHaveBeenCalled();
  });

  it('before the index loads, typed text is POSTed from the plain field', async () => {
    gate.disabled = true;
    const user = userEvent.setup();
    const { create, onAdd } = setup([]);
    await user.type(screen.getByRole('textbox', { name: 'Adicionar à lista' }), 'Zorbax Tubo');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalledTimes(1);
    });
    expect(create).toHaveBeenCalledWith('Zorbax Tubo');
  });

  it('maps a server 400 to the neutral name message and 500 to the generic one', async () => {
    gate.disabled = true;
    const user = userEvent.setup();
    let status = 400;
    setup([], { create: () => Promise.resolve({ ok: false, error: { status } }) });
    await user.type(screen.getByRole('textbox', { name: 'Adicionar à lista' }), 'Zorbax Tubo');
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('letras ou números');
    status = 500;
    await user.click(screen.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível adicionar');
    });
  });

  it('is axe clean with the suggestions open', async () => {
    const user = userEvent.setup();
    const { container } = setup([]);
    await user.type(await field(), 'Leite');
    await screen.findByRole('listbox');
    const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });

  it('is axe clean', async () => {
    const { container } = setup([bought('food:leite-meio-gordo')]);
    await screen.findByRole('button', { name: 'Adicionar Leite meio-gordo' }, { timeout: 15_000 });
    const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });
});

describe('QuickAdd offline reload (042f)', () => {
  it('adds a known product from the rows kept on the phone, with no request', async () => {
    const user = userEvent.setup();
    const row: HouseholdProduct = {
      key: 'name:detergente zorbax',
      custom: { name: 'Detergente Zorbax', aisle: 'other' },
      usage: { freq: 1, lastWeek: null },
      recurring: null,
    };
    const list = vi.fn(() => Promise.reject(new ProductsLoadError(0)));
    const create = vi.fn();
    const api: ProductsApi = { list, create, setRecurring: vi.fn() };
    const onAdd = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <QuickAdd
          label="Adicionar à lista"
          exclude={[]}
          onAdd={onAdd}
          api={api}
          kept={{ load: () => Promise.resolve([row]), save: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    onlineManager.setOnline(false);
    const box = await screen.findByRole('combobox');
    await user.type(box, 'Detergente Zorbax{Enter}');
    await waitFor(() => {
      expect(onAdd).toHaveBeenCalled();
    });
    expect(create).not.toHaveBeenCalled();
  });
});
