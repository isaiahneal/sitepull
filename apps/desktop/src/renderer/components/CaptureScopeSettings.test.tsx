// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_CRAWL_CONFIG, type CrawlConfig } from '@sitepull/contracts';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { CaptureScopeSettings } from './CaptureScopeSettings.js';

afterEach(cleanup);

function Harness() {
  const [config, setConfig] = useState<CrawlConfig>(DEFAULT_CRAWL_CONFIG);
  return <CaptureScopeSettings config={config} onChange={setConfig} />;
}

describe('CaptureScopeSettings', () => {
  it('keeps multiline routes editable and preserves focus while renaming a step', () => {
    render(<Harness />);
    const seeds = screen.getByRole<HTMLTextAreaElement>('textbox', { name: /Additional seeds/ });
    fireEvent.change(seeds, { target: { value: '/docs\n' } });
    expect(seeds.value).toBe('/docs\n');
    fireEvent.change(seeds, { target: { value: seeds.value + '/pricing' } });
    expect(screen.getByText(/3 seeds/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    const name = screen.getByDisplayValue('step-1');
    name.focus();
    fireEvent.change(name, { target: { value: 'open-menu' } });
    expect(document.activeElement).toBe(name);
  });

  it('edits responsible crawl scope and a deterministic interaction recipe', () => {
    render(<Harness />);

    fireEvent.change(screen.getByLabelText(/Additional seeds/), {
      target: { value: '/pricing' },
    });
    expect(screen.getByText(/2 seeds/)).toBeTruthy();

    const robots = screen.getByRole('checkbox', { name: /Respect robots\.txt/ });
    expect((robots as HTMLInputElement).checked).toBe(true);
    fireEvent.click(robots);
    expect((robots as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    expect(screen.getByDisplayValue('step-1')).toBeTruthy();
    expect(screen.getByPlaceholderText('[data-sitepull="target"]')).toBeTruthy();
  });
});
