import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { pwaStub } from '@/test/pwa-register-stub';
import { PwaUpdate } from './PwaUpdate';

beforeEach(() => {
  pwaStub.needRefresh = false;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PwaUpdate', () => {
  it('shows no banner without an update', () => {
    render(<PwaUpdate />);
    expect(screen.queryByText(t('pwa.updateAvailable'))).toBeNull();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('shows the banner without stealing focus', () => {
    pwaStub.needRefresh = true;
    const before = document.activeElement;
    render(<PwaUpdate />);
    expect(screen.getByText(t('pwa.updateAvailable'))).toBeVisible();
    expect(document.activeElement).toBe(before);
  });

  it('Atualizar calls updateServiceWorker(true)', async () => {
    pwaStub.needRefresh = true;
    const spy = vi.spyOn(pwaStub, 'updateServiceWorker');
    render(<PwaUpdate />);
    await userEvent.click(screen.getByRole('button', { name: t('pwa.update') }));
    expect(spy).toHaveBeenCalledWith(true);
  });

  it('Agora não hides the banner', async () => {
    pwaStub.needRefresh = true;
    render(<PwaUpdate />);
    await userEvent.click(screen.getByRole('button', { name: t('pwa.later') }));
    expect(screen.queryByText(t('pwa.updateAvailable'))).toBeNull();
  });

  it('checks for updates on visibilitychange and cleans up on unmount', () => {
    const update = vi.spyOn(pwaStub.registration, 'update');
    const { unmount } = render(<PwaUpdate />);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(1);
    unmount();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('swallows update() rejections while offline', async () => {
    const update = vi
      .spyOn(pwaStub.registration, 'update')
      .mockRejectedValue(new TypeError('Failed to fetch'));
    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      render(<PwaUpdate />);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(update).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('is axe clean with the banner visible', async () => {
    pwaStub.needRefresh = true;
    const { container } = render(
      <>
        <main>
          <h1>x</h1>
        </main>
        <PwaUpdate />
      </>,
    );
    const res = await axe.run(container);
    expect(res.violations).toEqual([]);
  });
});

describe('nav height variable', () => {
  it('defines --prato-nav-h so the banner clears the bottom nav', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/index.css', 'utf8');
    expect(css).toMatch(/:root\s*{[^}]*--prato-nav-h:\s*4rem/);
  });

  it('is consumed by BottomNav as its height', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/shell/BottomNav.tsx', 'utf8');
    expect(src).toContain('h-[var(--prato-nav-h)]');
  });
});
