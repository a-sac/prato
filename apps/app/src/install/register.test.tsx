import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);

describe('registerInstallListeners (014a, main.tsx path)', () => {
  it('captures an early beforeinstallprompt, prevents it and shows the card', async () => {
    vi.resetModules();
    const { registerInstallListeners } = await import('./install-hint');
    const { InstallCard } = await import('./InstallHint');
    const { t } = await import('@/i18n');
    registerInstallListeners();
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: () => Promise.resolve(),
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    render(<InstallCard />);
    expect(screen.getByRole('heading', { name: t('install.cardTitle') })).toBeInTheDocument();
  });
});
