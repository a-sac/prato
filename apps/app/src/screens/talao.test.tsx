import { localIsoDate } from '@prato/domain';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import * as extract from '@/receipts/extract';
import type { ReceiptApi } from '@/receipts/receipt-api';
import { createAppRouter } from '@/router';
import type { ProductsApi } from '@/shopping/api';
import type { PriceSummary, Store, StoreProduct } from '@/shopping/stores-api';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeStores } from '@/test/fake-stores';

vi.mock('@/receipts/extract', async (orig) => ({
  ...(await orig<typeof import('@/receipts/extract')>()),
  extractReceipt: vi.fn(),
}));

// The product index and combobox are lazy chunks: a cold first load can exceed the 5 s default.
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.mocked(extract.extractReceipt).mockReset();
});

const R = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.receipt.${key}` as Parameters<typeof t>[0], vars);
const S = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.stores.${key}` as Parameters<typeof t>[0], vars);

const TODAY = localIsoDate(Date.now(), 'Europe/Lisbon');
const [Y, M, D] = TODAY.split('-');
const UM: Store = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Loja Um' };
const DOIS: Store = { id: '00000000-0000-4000-8000-0000000000a2', name: 'Loja Dois' };

const LINES = [
  'LOJA UM',
  `Data ${D ?? ''}-${M ?? ''}-${Y ?? ''}`,
  'ARROZ CRU 1KG 1,89 A',
  'LEITE UHT 1L 0,89 A',
  'TOTAL 2,78',
].map((text) => ({ text }));

const summary = (over: Partial<PriceSummary> = {}): PriceSummary => ({
  pointId: 'pt-1',
  priceCents: 189,
  unitPrice: { cents: 189, per: 'kg' },
  observedOn: '2026-01-10',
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
  label: 'ARROZ CRU 1KG',
  unit: 'g',
  packSize: 1000,
  loose: false,
  price: summary(),
};

function receiptApi(): ReceiptApi {
  return {
    record: vi.fn<ReceiptApi['record']>(() =>
      Promise.resolve({ ok: true, pointIds: ['p1'], filledLabels: [] }),
    ),
    undo: vi.fn<ReceiptApi['undo']>(() => Promise.resolve({ ok: true })),
  };
}

async function setup(
  products: StoreProduct[] = [ARROZ],
  { api = receiptApi(), offline = false, path = '/compras/talao' } = {},
) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  if (offline) onlineManager.setOnline(false);
  const productsApi: ProductsApi = {
    list: vi.fn(() => Promise.resolve([])),
    create: vi.fn(),
    setRecurring: vi.fn(),
  };
  const stores = fakeStores([UM, DOIS], { [UM.id]: products });
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    queryClient,
    auth: fakeAuth(FAKE_ME),
    stores,
    products: productsApi,
    receipts: api,
  });
  await router.load();
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { api, stores, router, queryClient, unmount };
}

const file = (type = 'application/pdf') => new File(['x'], 'talao', { type });

async function readReceipt(
  user: ReturnType<typeof userEvent.setup>,
  lines = LINES,
  source: 'pdf-text' | 'ocr' = 'pdf-text',
) {
  vi.mocked(extract.extractReceipt).mockResolvedValue({ lines, source });
  await user.upload(await screen.findByLabelText(R('pick')), file());
  await screen.findByRole('heading', { name: R('review') });
}

const arrozRow = () => screen.getByRole('checkbox', { name: R('tick', { text: 'ARROZ CRU 1KG' }) });
const leiteRow = () => screen.getByRole('checkbox', { name: R('tick', { text: 'LEITE UHT 1L' }) });

describe('Talao (062e)', () => {
  it('reads, reviews, saves only on "Guardar" and undoes', async () => {
    const { api } = await setup();
    const user = userEvent.setup();
    await readReceipt(user);
    expect(api.record).not.toHaveBeenCalled();
    // The header names the store; the remembered product is pre-ticked, the other waits.
    expect(screen.getByRole('combobox', { name: R('store') })).toHaveValue(UM.id);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    expect(leiteRow()).not.toBeChecked();
    expect(screen.getByText(R('linked', { name: 'Arroz cru' }))).toBeInTheDocument();
    expect(screen.getByText(R('sumMatches', { total: '2,78 €' }).replace(' €', ' €'))).toBeTruthy();
    const save = screen.getByRole('button', { name: R('saveOne') });
    expect(save).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(save);
    expect(api.record).toHaveBeenCalledTimes(1);
    expect(api.record).toHaveBeenCalledWith({
      storeId: UM.id,
      observedOn: TODAY,
      points: [
        {
          key: 'food:arroz-cru',
          packSize: 1000,
          label: 'ARROZ CRU 1KG',
          priceCents: 189,
          confidence: 'high',
        },
      ],
    });
    expect(await screen.findByText(R('savedOne', { store: 'Loja Um' }))).toBeInTheDocument();
    const undo = screen.getByRole('button', { name: R('undo') });
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    expect(screen.getByRole('link', { name: R('viewPrices', { store: 'Loja Um' }) })).toBeTruthy();
    await user.click(undo);
    expect(api.undo).toHaveBeenCalledWith({ pointIds: ['p1'], filledLabels: [] });
    expect(await screen.findByText(R('undone'))).toBeInTheDocument();
  });

  it('keeps the undo button and says so when undoing fails', async () => {
    const api = receiptApi();
    vi.mocked(api.undo).mockResolvedValueOnce({ ok: false, error: { status: 500 } });
    await setup([ARROZ], { api });
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    await user.click(await screen.findByRole('button', { name: R('undo') }));
    expect(await screen.findByText(R('saveFailed'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: R('undo') })).toBeInTheDocument();
    expect(screen.queryByText(R('undone'))).toBeNull();
  });

  it('preselects the store from ?loja', async () => {
    await setup([ARROZ], { path: `/compras/talao?loja=${DOIS.id}` });
    const user = userEvent.setup();
    await readReceipt(user, [{ text: 'OUTRA LOJA' }, ...LINES.slice(1)]);
    expect(screen.getByRole('combobox', { name: R('store') })).toHaveValue(DOIS.id);
  });

  it('disables saving until a store is chosen and every ticked row is complete', async () => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user, [{ text: 'OUTRA LOJA' }, ...LINES.slice(1)]);
    const save = () => screen.getByRole('button', { name: /Guardar/ });
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    await user.selectOptions(screen.getByRole('combobox', { name: R('store') }), UM.id);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    expect(save()).not.toHaveAttribute('aria-disabled', 'true');
    // A ticked row without a product blocks saving and says what to do.
    await user.click(leiteRow());
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByText(R('chooseHint'))).toHaveLength(1);
    await user.click(leiteRow());
    await user.click(arrozRow());
    expect(screen.getByText(R('pickOne'))).toBeInTheDocument();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
  });

  it('asks "Confirmar" for a price far from the current one before sending confirm', async () => {
    const { api } = await setup();
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    const price = screen.getByLabelText<HTMLInputElement>(/Preço .* ARROZ CRU 1KG/);
    await user.clear(price);
    await user.type(price, '9,50');
    expect(screen.getByText(R('jump', { price: '1,89 €' }))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Guardar/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('button', { name: new RegExp(S('confirm')) }));
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    expect(api.record).toHaveBeenCalledWith(
      expect.objectContaining({
        points: [expect.objectContaining({ priceCents: 950, confidence: 'high', confirm: true })],
      }),
    );
  });

  it('marks the row of a server PRICE_JUMP and asks the same question', async () => {
    const api = receiptApi();
    vi.mocked(api.record).mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'PRICE_JUMP', index: 0, previousCents: 500 },
    });
    await setup([ARROZ], { api });
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    expect(await screen.findByText(R('jump', { price: '5,00 €' }))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: new RegExp(S('confirm')) }));
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    expect(api.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ points: [expect.objectContaining({ confirm: true })] }),
    );
  });

  it('shows a save failure and keeps the review', async () => {
    const api = receiptApi();
    vi.mocked(api.record).mockResolvedValueOnce({ ok: false, error: { status: 500 } });
    await setup([ARROZ], { api });
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    expect(await screen.findByText(R('saveFailed'))).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: R('review') })).toBeInTheDocument();
  });

  it('starts a price that is already saved for this date unticked', async () => {
    const same = { ...ARROZ, price: summary({ observedOn: TODAY, source: 'receipt' }) };
    await setup([same]);
    const user = userEvent.setup();
    await readReceipt(user);
    expect(await screen.findByText(R('alreadySaved'))).toBeInTheDocument();
    expect(arrozRow()).not.toBeChecked();
  });

  it('takes a suggestion with "É este" and only then ticks the row', async () => {
    const { api } = await setup();
    const user = userEvent.setup();
    await readReceipt(user);
    const leite = leiteRow().closest('li') as HTMLElement;
    const [first] = await within(leite).findAllByRole('button', {
      name: new RegExp(R('thisOne')),
    });
    if (!first) throw new Error('no suggestion');
    await user.click(first);
    expect(leiteRow()).toBeChecked();
    expect(within(leite).getByText(/Já associado/)).toBeInTheDocument();
    expect(api.record).not.toHaveBeenCalled();
  });

  it('shows OCR rows as read by photo', async () => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user, LINES, 'ocr');
    expect(screen.getAllByText(R('photoRow')).length).toBeGreaterThan(0);
  });

  it('discards everything and saves nothing', async () => {
    const { api } = await setup();
    const user = userEvent.setup();
    await readReceipt(user);
    await user.click(screen.getByRole('button', { name: R('discard') }));
    expect(await screen.findByText(R('discarded'))).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: R('review') })).toBeNull();
    expect(api.record).not.toHaveBeenCalled();
  });

  it.each([
    ['not-supported', 'notSupported'],
    ['too-large', 'tooLarge'],
    ['unreadable', 'unreadable'],
    ['timeout', 'unreadable'],
  ] as const)('maps the %s read error to its message', async (code, key) => {
    await setup();
    vi.mocked(extract.extractReceipt).mockRejectedValue(new extract.ExtractError(code));
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText(R('pick')), file());
    expect(await screen.findByText(R(key))).toBeInTheDocument();
    expect(screen.getByLabelText(R('another'))).toBeInTheDocument();
  });

  it('says so when no priced product is found', async () => {
    await setup();
    const user = userEvent.setup();
    vi.mocked(extract.extractReceipt).mockResolvedValue({
      lines: [{ text: 'LOJA UM' }],
      source: 'pdf-text',
    });
    await user.upload(await screen.findByLabelText(R('pick')), file());
    expect(await screen.findByText(R('noItems'))).toBeInTheDocument();
  });

  it('shows the reading progress as a progressbar', async () => {
    await setup();
    const user = userEvent.setup();
    let release: (v: Awaited<ReturnType<typeof extract.extractReceipt>>) => void = () => undefined;
    vi.mocked(extract.extractReceipt).mockImplementation(
      (_f, onProgress) =>
        new Promise((resolve) => {
          onProgress?.({ phase: 'ocr', pct: 42 });
          release = resolve;
        }),
    );
    await user.upload(await screen.findByLabelText(R('photo')), file('image/jpeg'));
    const bar = await screen.findByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByText(R('readingPhoto', { pct: 42 }))).toBeInTheDocument();
    expect(screen.getByText(R('firstPhoto'))).toBeInTheDocument();
    release({ lines: LINES, source: 'ocr' });
    await screen.findByRole('heading', { name: R('review') });
  });

  it('disables picking offline', async () => {
    await setup([ARROZ], { offline: true });
    expect(await screen.findByLabelText(R('pick'))).toBeDisabled();
    expect(screen.getByLabelText(R('photo'))).toBeDisabled();
    expect(screen.getByText(R('offline'))).toBeInTheDocument();
  });

  it('has a native capture input and no axe violations', async () => {
    await setup();
    const photo = await screen.findByLabelText(R('photo'));
    expect(photo).toHaveAttribute('capture', 'environment');
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    expect(screen.getByRole('heading', { name: R('review') })).toHaveFocus();
    const result = await axe.run(document.body);
    expect(result.violations).toEqual([]);
  });

  it('blocks a weight row linked to a product sold by count until it is fixed', async () => {
    await setup();
    const user = userEvent.setup();
    const lines = ['LOJA UM', 'OVOS 1,37', '0,456 kg x 3,00 €/kg', 'TOTAL 1,37'].map((text) => ({
      text,
    }));
    await readReceipt(user, lines);
    const ovos = screen.getByRole('checkbox', { name: new RegExp(R('tick', { text: 'OVOS' })) });
    const li = ovos.closest('li') as HTMLElement;
    const save = () => screen.getByRole('button', { name: /Guardar/ });
    // A catalog product sold by count (eggs) is chosen for the weight row.
    const pickByCount = async () => {
      await user.click(within(li).getByRole('button', { name: new RegExp(R('chooseProduct')) }));
      const box = await within(li).findByRole('combobox', {}, { timeout: 15_000 });
      await user.type(box, 'ovo');
      await user.click(await within(li).findByRole('option', { name: /Ovo cru/ }));
    };
    await pickByCount();
    const unitSold = within(li).queryByText(R('looseCount'));
    expect(unitSold).toBeInTheDocument();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    // Unticking the row drops the notice (the row is then simply not saved).
    await user.click(ovos);
    expect(within(li).queryByText(R('looseCount'))).toBeNull();
    // Ticking again brings the block back.
    await user.click(ovos);
    expect(within(li).getByText(R('looseCount'))).toBeInTheDocument();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    // Choosing another product clears it.
    await user.click(within(li).getByRole('button', { name: new RegExp(S('changeProduct')) }));
    await user.click(within(li).getByRole('button', { name: new RegExp(R('chooseProduct')) }));
    const rice = await within(li).findByRole('combobox', {}, { timeout: 15_000 });
    await user.type(rice, 'arroz cru');
    await user.click(await within(li).findByRole('option', { name: /Arroz cru/i }));
    expect(within(li).queryByText(R('looseCount'))).toBeNull();
  });

  it.each([
    ['tooOld', '2000-01-01'],
    ['future', '2999-01-01'],
  ] as const)('blocks saving for a %s date', async (key, date) => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    const input = screen.getByLabelText<HTMLInputElement>(R('date'));
    fireEvent.change(input, { target: { value: date } });
    expect(await screen.findByText(R(key))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Guardar/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.change(input, { target: { value: TODAY } });
    expect(screen.queryByText(R(key))).toBeNull();
    expect(screen.getByRole('button', { name: /Guardar/ })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('locks the store, date, rows and discard while saving, then shows the saved banner', async () => {
    const api = receiptApi();
    let release: (v: Awaited<ReturnType<ReceiptApi['record']>>) => void = () => undefined;
    vi.mocked(api.record).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    await setup([ARROZ], { api });
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    expect(screen.getByRole('combobox', { name: R('store') })).toBeDisabled();
    expect(screen.getByLabelText(R('date'))).toBeDisabled();
    expect(screen.getByRole('button', { name: R('discard') })).toBeDisabled();
    release({ ok: true, pointIds: ['p1'], filledLabels: [] });
    expect(await screen.findByText(R('savedOne', { store: 'Loja Um' }))).toBeInTheDocument();
    expect(screen.queryByText(R('discarded'))).toBeNull();
  });

  it('keeps the receipt out of storage and the query cache, and drops it on unmount', async () => {
    const view = await setup();
    const user = userEvent.setup();
    await readReceipt(user);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    const cached = JSON.stringify(
      view.router.options.context.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
    expect(cached).not.toContain('ARROZ CRU 1KG 1,89');
    expect(cached).not.toContain('LEITE UHT 1L');
    view.unmount();
    render(
      <QueryClientProvider client={view.queryClient}>
        <RouterProvider router={view.router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByLabelText(R('pick'))).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: R('review') })).toBeNull();
  });

  it('warns when the sum differs from the total', async () => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user, [...LINES.slice(0, 4), { text: 'TOTAL 9,99' }]);
    expect(screen.getByText(R('sumDiffers', { sum: '2,78 €', total: '9,99 €' }))).toBeTruthy();
  });

  it('warns when the receipt has no readable total', async () => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user, LINES.slice(0, 4));
    expect(screen.getByText(R('noTotal'))).toBeInTheDocument();
  });

  it('flags a line whose arithmetic does not add up and counts unread lines', async () => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user, [
      { text: 'LOJA UM' },
      { text: 'BANANA 3,00' },
      { text: '0,456 kg x 2,99 €/kg' },
      { text: 'Total 3,00' },
    ]);
    expect(await screen.findByText(R('checkLine'))).toBeInTheDocument();
    // The orphan weight line cannot be read as an item and is counted.
    expect(screen.getByText(R('unparsed', { n: 1 }))).toBeInTheDocument();
  });

  it('flags two ticked rows for the same product at different prices', async () => {
    await setup();
    const user = userEvent.setup();
    await readReceipt(user, [
      ...LINES.slice(0, 3),
      { text: 'ARROZ CRU 1KG 2,09 A' },
      { text: 'TOTAL 3,98' },
    ]);
    await waitFor(() => {
      expect(screen.getAllByText(R('duplicate')).length).toBeGreaterThan(0);
    });
    expect(screen.getByRole('button', { name: /Guardar/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('shows the offline message when the save cannot reach the server', async () => {
    const api = receiptApi();
    vi.mocked(api.record).mockResolvedValueOnce({ ok: false, error: 'network' });
    await setup([ARROZ], { api });
    const user = userEvent.setup();
    await readReceipt(user);
    await waitFor(() => {
      expect(arrozRow()).toBeChecked();
    });
    await user.click(screen.getByRole('button', { name: R('saveOne') }));
    expect(await screen.findAllByText(R('offline'))).not.toHaveLength(0);
    expect(screen.getByRole('heading', { name: R('review') })).toBeInTheDocument();
  });

  it('has no axe violations with the dark scheme on, in every phase', async () => {
    // Token contrast in both themes is covered by styles/tokens.test.ts; this checks structure.
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query.includes('dark'),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          onchange: null,
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList,
    );
    try {
      await setup();
      const user = userEvent.setup();
      await readReceipt(user);
      await waitFor(() => {
        expect(arrozRow()).toBeChecked();
      });
      expect((await axe.run(document.body)).violations).toEqual([]);
      await user.click(screen.getByRole('button', { name: R('saveOne') }));
      await screen.findByRole('button', { name: R('undo') });
      expect((await axe.run(document.body)).violations).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
