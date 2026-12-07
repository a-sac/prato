import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { InstallCard, InstallRow } from './InstallHint';
import { createInstallStore } from './install-hint';

afterEach(cleanup);

function store(ua = 'Chrome') {
  const handlers = new Map<string, (e: Event) => void>();
  const data = new Map<string, string>();
  const s = createInstallStore({
    matchMedia: () => ({ matches: false }),
    navigator: { userAgent: ua },
    getStorage: () => ({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    }),
    addEventListener: (type, fn) => void handlers.set(type, fn),
  });
  const prompt = vi.fn(() => Promise.resolve({}));
  return {
    s,
    prompt,
    fire: () => handlers.get('beforeinstallprompt')?.(Object.assign(new Event('x'), { prompt })),
  };
}

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

describe('InstallCard (014a)', () => {
  it('renders nothing without an install path', () => {
    const { s } = store();
    const { container } = render(<InstallCard store={s} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('iOS: shows the steps without an install button; dismiss hides it; axe clean', async () => {
    const { s } = store('iPhone');
    const { container } = render(<InstallCard store={s} />);
    expect(screen.getByRole('heading', { name: t('install.cardTitle') })).toBeInTheDocument();
    expect(screen.getByText(t('install.iosSteps'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('install.install') })).toBeNull();
    expect((await axe.run(container, axeOpts)).violations).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: t('install.notNow') }));
    expect(container).toBeEmptyDOMElement();
  });

  it('Chromium: Instalar calls prompt()', async () => {
    const { s, prompt, fire } = store();
    render(<InstallCard store={s} />);
    expect(screen.queryByRole('heading')).toBeNull();
    fire();
    await userEvent.click(await screen.findByRole('button', { name: t('install.install') }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

describe('InstallRow (014a)', () => {
  it('stays after the card is dismissed; iOS toggles the steps', async () => {
    const { s } = store('iPhone');
    s.dismiss();
    render(
      <ul>
        <InstallRow store={s} />
      </ul>,
    );
    const row = screen.getByRole('button', { name: t('install.row') });
    expect(screen.queryByText(t('install.iosSteps'))).toBeNull();
    await userEvent.click(row);
    expect(screen.getByText(t('install.iosSteps'))).toBeInTheDocument();
  });

  it('Chromium: the row prompts; nothing without a path', async () => {
    const { s, prompt, fire } = store();
    const { container } = render(
      <ul>
        <InstallRow store={s} />
      </ul>,
    );
    expect(screen.queryByRole('button')).toBeNull();
    fire();
    await userEvent.click(await screen.findByRole('button', { name: t('install.row') }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button')).toBeNull();
  });
});
