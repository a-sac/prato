import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { Notice, NoticeBox } from './notice';

afterEach(cleanup);

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

describe('Notice', () => {
  it('danger uses a persistent role=alert region; content changes only', () => {
    const { rerender } = render(<Notice tone="danger" />);
    const region = screen.getByRole('alert');
    expect(region).toBeEmptyDOMElement();
    rerender(<Notice tone="danger">Erro</Notice>);
    expect(screen.getByRole('alert')).toBe(region);
    expect(region).toHaveTextContent('Erro');
  });

  it.each(['warning', 'success', 'info'] as const)('%s uses role=status', (tone) => {
    render(<Notice tone={tone}>Texto</Notice>);
    expect(screen.getByRole('status')).toHaveTextContent('Texto');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['danger', 'warning', 'success', 'info'] as const)(
    '%s has tone classes, left border and an aria-hidden icon; axe clean',
    async (tone) => {
      const { container } = render(<Notice tone={tone}>Texto</Notice>);
      const box = container.querySelector('[data-tone]');
      expect(box?.className).toContain(`border-${tone}`);
      expect(box?.className).toContain(`bg-${tone}-soft`);
      expect(box?.className).toContain('border-l-4');
      const svg = container.querySelector('svg');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect((await axe.run(container, axeOpts)).violations).toEqual([]);
    },
  );

  it('NoticeBox has no live-region role of its own', () => {
    render(<NoticeBox tone="info">Olá</NoticeBox>);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
