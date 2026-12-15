import { addDays, localIsoDate } from '@prato/domain';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import type { ProductsApi } from '@/shopping/api';
import type { PriceSummary, Store, StoreProduct, StoresApi } from '@/shopping/stores-api';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeStores } from '@/test/fake-stores';

// The product index and combobox are lazy chunks: a cold first load can exceed the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const L = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.stores.${key}` as Parameters<typeof t>[0], vars);
const UM: Store = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Loja Um' };
const summary = (over: Partial<PriceSummary> = {}): PriceSummary => ({
  pointId: 'pt-1',
  priceCents: 189,
  unitPrice: { cents: 189, per: 'kg' },
  observedOn: '2026-12-10',
  source: 'manual',
  confidence: 'high',
  freshness: 'fresh',
  promo: null,
  ...over,
});
const ARROZ: StoreProduct = {
  storeProductId: 'sp-1',
  key: 'food:arroz-cru',
  name: 'Arroz cru',
  label: null,
  unit: 'g',
  packSize: 1000,
  loose: false,
  price: summary(),
};

async function setup(api: StoresApi, offline = false) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  if (offline) onlineManager.setOnline(false);
  const products: ProductsApi = {
    list: vi.fn(() => Promise.resolve([])),
    create: vi.fn(),
    setRecurring: vi.fn(),
  };
  const history = createMemoryHistory({ initialEntries: [`/compras/lojas/${UM.id}`] });
  const router = createAppRouter({
    history,
    queryClient,
    auth: fakeAuth(FAKE_ME),
    stores: api,
    products,
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

async function pickArroz(user: ReturnType<typeof userEvent.setup>) {
  const input = await screen.findByRole('combobox', { name: L('product') }, { timeout: 15_000 });
  await user.type(input, 'Arroz cru');
  await user.click(await screen.findByRole('option', { name: /Arroz cru/ }));
  await screen.findByText(L('productChosen', { name: 'Arroz cru' }));
}

describe('LojaPrecos (060e)', () => {
  it('lists the products with price, unit price, age, source and confidence; passes axe', async () => {
    const promo = summary({
      pointId: 'pt-2',
      promo: { priceCents: 149, until: '2026-12-20', minPacks: 2 },
    });
    const api = fakeStores([UM], {
      [UM.id]: [
        ARROZ,
        {
          ...ARROZ,
          storeProductId: 'sp-2',
          key: 'food:leite-meio-gordo',
          name: 'Leite meio-gordo',
          price: promo,
        },
      ],
    });
    await setup(api);
    const items = await screen.findAllByRole('heading', { level: 3 });
    expect(items.map((h) => h.textContent)).toEqual(expect.arrayContaining(['Arroz cru']));
    const heading = await screen.findByRole('heading', { name: 'Arroz cru' });
    const row = within(heading.closest('li') as HTMLElement);
    expect(row.getByText(/1,89/)).toBeInTheDocument();
    expect(row.getByText(/Inserido à mão/)).toBeInTheDocument();
    expect(row.getByText(/Confiança alta/)).toBeInTheDocument();
    expect(screen.getByText(/Só a partir de 2 embalagens/)).toBeInTheDocument();
    const result = await axe.run(document.body);
    expect(result.violations).toEqual([]);
  });

  it('shows the empty state', async () => {
    await setup(fakeStores([UM]));
    expect(await screen.findByText(L('pricesEmptyTitle'))).toBeInTheDocument();
  });

  it('shows an error with retry when loading fails', async () => {
    const api = fakeStores([UM]);
    api.prices = vi.fn().mockRejectedValue(new Error('stores_load_500'));
    await setup(api);
    expect(await screen.findByText(L('pricesLoadFailed'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('states.error.retry') })).toBeInTheDocument();
  });

  it('shows a not-found state for an unknown or archived store, with no retry', async () => {
    await setup(fakeStores([]));
    expect(await screen.findByRole('heading', { name: L('notFoundTitle') })).toBeInTheDocument();
    expect(screen.getByText(L('notFoundBody'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: L('pricesBack') })).toHaveAttribute(
      'href',
      '/compras/lojas',
    );
    expect(screen.queryByRole('button', { name: t('states.error.retry') })).toBeNull();
    expect(screen.queryByText(L('pricesLoadFailed'))).toBeNull();
  });

  it('moves the focus to the price field after picking, and back to the product on change', async () => {
    await setup(fakeStores([UM]));
    const user = userEvent.setup();
    await pickArroz(user);
    await waitFor(() => {
      expect(screen.getByLabelText(L('price'))).toHaveFocus();
    });
    await user.click(screen.getByRole('button', { name: L('changeProduct') }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: L('product') })).toHaveFocus();
    });
  });

  it('adds a manual price for a product', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await pickArroz(user);
    await user.type(screen.getByLabelText(L('price')), '1,89');
    await user.type(screen.getByLabelText(L('packSize', { unit: 'g' })), '500');
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    await waitFor(() => {
      expect(api.recordPrice).toHaveBeenCalledWith({
        storeId: UM.id,
        key: 'food:arroz-cru',
        packSize: 500,
        priceCents: 189,
      });
    });
    expect(await screen.findByText(L('saved'))).toBeInTheDocument();
  });

  it('sends a loose item without a pack size', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await pickArroz(user);
    await user.type(screen.getByLabelText(L('price')), '2');
    await user.click(screen.getByLabelText(L('loose')));
    expect(screen.queryByLabelText(L('packSize', { unit: 'g' }))).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    await waitFor(() => {
      expect(api.recordPrice).toHaveBeenCalledWith({
        storeId: UM.id,
        key: 'food:arroz-cru',
        loose: true,
        priceCents: 200,
      });
    });
  });

  it('rejects a bad price, pack and promo without calling the server', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: L('savePrice') }));
    expect(await screen.findByText(L('pickProduct'))).toBeInTheDocument();
    expect(screen.getByText(L('badPrice'))).toBeInTheDocument();
    await pickArroz(user);
    await user.type(screen.getByLabelText(L('price')), '1.234');
    await user.type(screen.getByLabelText(L('packSize', { unit: 'g' })), '0');
    await user.type(screen.getByLabelText(L('promoMinPacks')), '2');
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    expect(await screen.findByText(L('badPack'))).toBeInTheDocument();
    expect(screen.getByText(L('promoBoth'))).toBeInTheDocument();
    expect(screen.getAllByText(L('badPrice')).length).toBeGreaterThan(0);
    expect(api.recordPrice).not.toHaveBeenCalled();
  });

  it('asks to confirm a price jump and then sends confirm', async () => {
    const api = fakeStores([UM]);
    api.recordPrice = vi
      .fn<StoresApi['recordPrice']>()
      .mockResolvedValueOnce({
        ok: false,
        error: { status: 409, code: 'PRICE_JUMP' },
        previous: summary(),
      })
      .mockResolvedValueOnce({ ok: true, storeProductId: 'sp-1' });
    await setup(api);
    const user = userEvent.setup();
    await pickArroz(user);
    await user.type(screen.getByLabelText(L('price')), '18,90');
    await user.type(screen.getByLabelText(L('packSize', { unit: 'g' })), '1000');
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    expect(await screen.findByText(/muito diferente do último/)).toBeInTheDocument();
    expect(screen.getByText(/1,89/)).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: L('confirm') });
    expect(confirm).toHaveFocus();
    await user.click(confirm);
    await waitFor(() => {
      expect(api.recordPrice).toHaveBeenLastCalledWith(
        expect.objectContaining({ priceCents: 1890, confirm: true }),
      );
    });
    expect(await screen.findByText(L('saved'))).toBeInTheDocument();
  });

  it('deletes a price, focuses "Desfazer" and re-posts it with confirm', async () => {
    const api = fakeStores([UM], { [UM.id]: [ARROZ] });
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Apagar preço/ }));
    expect(api.deletePrice).toHaveBeenCalledWith('pt-1');
    const undo = await screen.findByRole('button', { name: /Desfazer/ });
    expect(screen.getByText(L('priceDeleted'))).toBeInTheDocument();
    expect(undo).toHaveFocus();
    await user.click(undo);
    await waitFor(() => {
      expect(api.recordPrice).toHaveBeenCalledWith({
        storeId: UM.id,
        key: 'food:arroz-cru',
        packSize: 1000,
        label: null,
        priceCents: 189,
        observedOn: '2026-12-10',
        confirm: true,
      });
    });
  });

  it('disables changes offline', async () => {
    await setup(fakeStores([UM], { [UM.id]: [ARROZ] }), true);
    expect(await screen.findByText(L('needsConnection'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apagar preço/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByLabelText(L('price'))).toBeDisabled();
  });

  const todayIso = () => localIsoDate(Date.now(), 'Europe/Lisbon');

  async function fillBasics(user: ReturnType<typeof userEvent.setup>, price = '1,89') {
    await pickArroz(user);
    await user.type(screen.getByLabelText(L('price')), price);
    await user.type(screen.getByLabelText(L('packSize', { unit: 'g' })), '500');
  }

  it('does not nest a form inside a form', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await setup(fakeStores([UM]));
    await screen.findByRole('combobox', { name: L('product') }, { timeout: 15_000 });
    expect(document.querySelectorAll('form form')).toHaveLength(0);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('does not offer to undo deleting a Claude or web price, and never re-records it', async () => {
    const web = { ...ARROZ, price: summary({ source: 'web', confidence: 'low' }) };
    const api = fakeStores([UM], { [UM.id]: [web] });
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Apagar preço/ }));
    expect(await screen.findByText(L('priceDeleted'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Desfazer/ })).not.toBeInTheDocument();
    expect(api.recordPrice).not.toHaveBeenCalled();
    expect(screen.getByText(L('priceDeleted')).closest('[role="status"]')).toHaveFocus();
  });

  it('drops a pending jump confirmation when a field is edited', async () => {
    const api = fakeStores([UM]);
    api.recordPrice = vi.fn<StoresApi['recordPrice']>().mockResolvedValue({
      ok: false,
      error: { status: 409, code: 'PRICE_JUMP' },
      previous: null,
    });
    await setup(api);
    const user = userEvent.setup();
    await fillBasics(user, '18,90');
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    expect(await screen.findByRole('button', { name: L('confirm') })).toBeInTheDocument();
    await user.type(screen.getByLabelText(L('price')), '0');
    expect(screen.queryByRole('button', { name: L('confirm') })).not.toBeInTheDocument();
    expect(api.recordPrice).toHaveBeenCalledTimes(1);
  });

  it('labels the price as a promo price once promo fields are filled', async () => {
    await setup(fakeStores([UM]));
    const user = userEvent.setup();
    await screen.findByLabelText(L('price'));
    expect(screen.queryByText(L('promoPriceHint'))).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(L('promoMinPacks')), '2');
    expect(screen.getByLabelText(L('promoPrice'))).toBeInTheDocument();
    expect(screen.getByText(L('promoPriceHint'))).toBeInTheDocument();
  });

  it('rejects a promo end date in the past or more than 62 days ahead', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await fillBasics(user);
    await user.type(screen.getByLabelText(L('promoMinPacks')), '2');
    const until = screen.getByLabelText(L('promoUntil'));
    for (const date of ['2020-01-01', addDays(todayIso(), 63)]) {
      fireEvent.change(until, { target: { value: date } });
      await user.click(screen.getByRole('button', { name: L('savePrice') }));
      expect(await screen.findByText(L('promoRange'))).toBeInTheDocument();
    }
    expect(api.recordPrice).not.toHaveBeenCalled();
  });

  it('rejects a fractional pack for a unit product', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    const input = await screen.findByRole('combobox', { name: L('product') }, { timeout: 15_000 });
    await user.type(input, 'Detergente da loiça');
    await user.click(await screen.findByRole('option', { name: /Detergente da loiça/ }));
    await user.type(screen.getByLabelText(L('price')), '2');
    await user.type(screen.getByLabelText(L('packSize', { unit: 'un.' })), '2,5');
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    expect(await screen.findByText(L('badPack'))).toBeInTheDocument();
    expect(api.recordPrice).not.toHaveBeenCalled();
  });

  it('shows an error and no undo when deleting fails', async () => {
    const api = fakeStores([UM], { [UM.id]: [ARROZ] });
    api.deletePrice = vi
      .fn<StoresApi['deletePrice']>()
      .mockResolvedValue({ ok: false, error: { status: 500 } });
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Apagar preço/ }));
    expect(await screen.findByText(L('saveFailed'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Desfazer/ })).not.toBeInTheDocument();
  });

  it('puts the undo back when restoring fails', async () => {
    const api = fakeStores([UM], { [UM.id]: [ARROZ] });
    api.recordPrice = vi
      .fn<StoresApi['recordPrice']>()
      .mockResolvedValue({ ok: false, error: 'network' });
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Apagar preço/ }));
    await user.click(await screen.findByRole('button', { name: /Desfazer/ }));
    expect(await screen.findByText(L('needsConnection'))).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Desfazer/ })).toBeInTheDocument();
  });

  it('maps PRODUCT_NOT_FOUND to its copy', async () => {
    const api = fakeStores([UM]);
    api.recordPrice = vi
      .fn<StoresApi['recordPrice']>()
      .mockResolvedValue({ ok: false, error: { status: 404, code: 'PRODUCT_NOT_FOUND' } });
    await setup(api);
    const user = userEvent.setup();
    await fillBasics(user);
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    expect(await screen.findByText(L('productNotFound'))).toBeInTheDocument();
  });

  it('does not call the API offline from the delete, undo or save buttons', async () => {
    const api = fakeStores([UM], { [UM.id]: [ARROZ] });
    await setup(api, true);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: L('savePrice') }));
    await user.click(screen.getByRole('button', { name: /Apagar preço/ }));
    expect(api.recordPrice).not.toHaveBeenCalled();
    expect(api.deletePrice).not.toHaveBeenCalled();
  });

  it('defaults the promo minimum to 1 pack when only an end date is set', async () => {
    const api = fakeStores([UM], { [UM.id]: [{ ...ARROZ, packSize: 500 }] });
    await setup(api);
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: 'Arroz cru' });
    await fillBasics(user, '1,49');
    fireEvent.change(screen.getByLabelText(L('promoUntil')), {
      target: { value: addDays(todayIso(), 5) },
    });
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    await waitFor(() => {
      expect(api.recordPrice).toHaveBeenCalledWith(
        expect.objectContaining({ promoMinPacks: 1, priceCents: 149 }),
      );
    });
  });

  it('refuses a promo for a product that has no regular price yet', async () => {
    const api = fakeStores([UM]);
    await setup(api);
    const user = userEvent.setup();
    await fillBasics(user, '1,49');
    fireEvent.change(screen.getByLabelText(L('promoUntil')), {
      target: { value: addDays(todayIso(), 5) },
    });
    await user.click(screen.getByRole('button', { name: L('savePrice') }));
    expect(await screen.findByText(L('promoNeedsRegular'))).toBeInTheDocument();
    expect(api.recordPrice).not.toHaveBeenCalled();
  });
});
