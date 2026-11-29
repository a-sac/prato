import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import { t } from './i18n/index.ts';

afterEach(cleanup);

describe('App', () => {
  it('renders one main landmark with the catalog h1 and tagline', () => {
    render(<App />);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('app.name'));
    expect(screen.getByText(t('app.tagline'))).toBeInTheDocument();
  });

  it('has no axe violations (color-contrast covered by tokens test)', async () => {
    const { container } = render(<App />);
    const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });
});
