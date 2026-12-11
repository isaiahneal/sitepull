import type { CrawlConfig, ScenarioAction, ScenarioStep } from '@sitepull/contracts';
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';

import { cn } from '../lib/utils.js';
import { Button } from './ui/button.js';

interface CaptureScopeSettingsProps {
  readonly config: CrawlConfig;
  readonly onChange: (config: CrawlConfig) => void;
}

const ACTIONS: readonly ScenarioAction[] = ['click', 'hover', 'focus', 'press', 'wait', 'dismiss'];

function lines(value: string): string[] {
  return [
    ...new Set(
      value
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function actionStep(name: string, action: ScenarioAction): ScenarioStep {
  if (action === 'wait') return { name, action, durationMs: 500 };
  if (action === 'press') return { name, action, key: 'Enter' };
  if (action === 'dismiss') return { name, action };
  return { name, action, selector: '' };
}

function nextStepName(steps: readonly ScenarioStep[]): string {
  const names = new Set(steps.map((step) => step.name));
  let index = steps.length + 1;
  while (names.has(`step-${index}`)) index += 1;
  return `step-${index}`;
}

export function CaptureScopeSettings({ config, onChange }: CaptureScopeSettingsProps) {
  const set = <K extends keyof CrawlConfig>(key: K, value: CrawlConfig[K]) =>
    onChange({ ...config, [key]: value });
  const updateStep = (index: number, step: ScenarioStep) =>
    set(
      'scenario',
      config.scenario.map((current, currentIndex) => (currentIndex === index ? step : current)),
    );

  return (
    <div className="space-y-5 sm:col-span-2">
      <section className="rounded-[11px] border border-white/[0.075] bg-black/15 p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-[12px] font-medium text-zinc-250">Crawl scope and readiness</h3>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">
              Choose which pages to visit and when to take each screenshot.
            </p>
          </div>
          <span className="rounded border border-white/[0.08] bg-white/[0.035] px-2 py-1 text-[11px] tabular-nums text-zinc-450">
            Up to {config.maxPages} pages · {config.seedUrls.length + 1} seed
            {config.seedUrls.length === 0 ? '' : 's'}
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <LinesField
            label="Additional seeds"
            hint="One absolute route or HTTP(S) URL per line."
            value={config.seedUrls.join('\n')}
            placeholder={'/pricing\nhttps://example.com/about'}
            onChange={(value) => set('seedUrls', lines(value))}
          />
          <LinesField
            label="Include route globs"
            hint="Leave empty to include every otherwise eligible route."
            value={config.includeRouteGlobs.join('\n')}
            placeholder={'/docs/**\n/pricing'}
            onChange={(value) => set('includeRouteGlobs', lines(value))}
          />
          <LinesField
            label="Exclude route globs"
            hint="Exclusions win over inclusions and seeds."
            value={config.excludeRouteGlobs.join('\n')}
            placeholder={'/account/**\n/logout'}
            onChange={(value) => set('excludeRouteGlobs', lines(value))}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <NumberField
              label="Request delay (ms)"
              value={config.requestDelayMs}
              min={0}
              max={60_000}
              onChange={(value) => set('requestDelayMs', value)}
            />
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-zinc-450">Readiness event</span>
              <select
                value={config.readiness}
                onChange={(event) =>
                  set('readiness', event.target.value as CrawlConfig['readiness'])
                }
                className="h-9 w-full appearance-none rounded-[8px] border border-white/[0.09] bg-[#101116] px-2.5 text-[11px] text-zinc-250 outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
              >
                <option value="domcontentloaded">DOM content loaded</option>
                <option value="load">Window load</option>
                <option value="networkidle">Network idle</option>
              </select>
            </label>
            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-[11px] text-zinc-450">
                Wait for selector <span className="text-zinc-450">· optional</span>
              </span>
              <input
                value={config.waitForSelector ?? ''}
                onChange={(event) =>
                  set(
                    'waitForSelector',
                    event.target.value.trim() === '' ? null : event.target.value,
                  )
                }
                placeholder="main[data-ready='true']"
                maxLength={2_048}
                className="h-9 w-full rounded-[8px] border border-white/[0.09] bg-[#101116] px-2.5 font-mono text-[11px] text-zinc-250 outline-none placeholder:text-zinc-450 focus-visible:ring-2 focus-visible:ring-blue-400/50"
              />
            </label>
          </div>
        </div>

        <div className="mt-4 space-y-1">
          <Toggle
            label="Respect robots.txt"
            description="Skip routes disallowed by the site's crawl rules."
            checked={config.respectRobotsTxt}
            onChange={(value) => set('respectRobotsTxt', value)}
          />
          <Toggle
            label="Discover sitemap"
            description="Use same-scope URLs from sitemap.xml as additional crawl seeds."
            checked={config.discoverSitemap}
            onChange={(value) => set('discoverSitemap', value)}
          />
        </div>
      </section>

      <section className="rounded-[11px] border border-white/[0.075] bg-black/15 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[12px] font-medium text-zinc-250">Interaction recipe</h3>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">
              Repeat these steps at each viewport. Each step saves a screenshot and element details.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={config.scenario.length >= 32}
            onClick={() =>
              set('scenario', [
                ...config.scenario,
                actionStep(nextStepName(config.scenario), 'click'),
              ])
            }
          >
            <Plus className="size-3.5" />
            Add step
          </Button>
        </div>

        {config.scenario.length === 0 ? (
          <div className="mt-3 rounded-[8px] border border-dashed border-white/[0.08] px-3 py-5 text-center text-[11px] text-zinc-450">
            Add a step to capture a menu, dialog, or other interaction.
          </div>
        ) : (
          <ol className="mt-3 space-y-2">
            {config.scenario.map((step, index) => (
              <ScenarioRow
                key={index}
                index={index}
                step={step}
                onChange={(next) => updateStep(index, next)}
                onRemove={() =>
                  set(
                    'scenario',
                    config.scenario.filter((_step, currentIndex) => currentIndex !== index),
                  )
                }
              />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function ScenarioRow({
  index,
  step,
  onChange,
  onRemove,
}: {
  readonly index: number;
  readonly step: ScenarioStep;
  readonly onChange: (step: ScenarioStep) => void;
  readonly onRemove: () => void;
}) {
  return (
    <li className="grid gap-2 rounded-[9px] border border-white/[0.07] bg-black/15 p-2.5 sm:grid-cols-[28px_130px_120px_minmax(0,1fr)_32px] sm:items-end">
      <span className="grid size-7 place-items-center rounded-[7px] bg-white/[0.04] text-[11px] tabular-nums text-zinc-450">
        {index + 1}
      </span>
      <label>
        <span className="mb-1 block text-[11px] text-zinc-400">Name</span>
        <input
          value={step.name}
          onChange={(event) => onChange({ ...step, name: event.target.value })}
          maxLength={64}
          className="h-8 w-full rounded-[7px] border border-white/[0.08] bg-[#101116] px-2 font-mono text-[11px] text-zinc-250 outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
        />
      </label>
      <label>
        <span className="mb-1 block text-[11px] text-zinc-400">Action</span>
        <select
          value={step.action}
          onChange={(event) =>
            onChange(actionStep(step.name, event.target.value as ScenarioAction))
          }
          className="h-8 w-full appearance-none rounded-[7px] border border-white/[0.08] bg-[#101116] px-2 text-[11px] capitalize text-zinc-250 outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
        >
          {ACTIONS.map((action) => (
            <option key={action}>{action}</option>
          ))}
        </select>
      </label>
      <ScenarioValue step={step} onChange={onChange} />
      <Button variant="ghost" size="icon" onClick={onRemove} aria-label={`Remove ${step.name}`}>
        <Trash2 className="size-3.5" />
      </Button>
    </li>
  );
}

function ScenarioValue({
  step,
  onChange,
}: {
  readonly step: ScenarioStep;
  readonly onChange: (step: ScenarioStep) => void;
}) {
  if (step.action === 'wait') {
    return (
      <NumberField
        label="Duration (ms)"
        value={step.durationMs}
        min={0}
        max={30_000}
        compact
        onChange={(durationMs) => onChange({ ...step, durationMs })}
      />
    );
  }
  if (step.action === 'press') {
    return (
      <div className="grid grid-cols-[100px_minmax(0,1fr)] gap-2">
        <label>
          <span className="mb-1 block text-[11px] text-zinc-400">Key</span>
          <input
            value={step.key}
            onChange={(event) => onChange({ ...step, key: event.target.value })}
            maxLength={64}
            className="h-8 w-full rounded-[7px] border border-white/[0.08] bg-[#101116] px-2 font-mono text-[11px] text-zinc-250 outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
          />
        </label>
        <SelectorField
          value={step.selector ?? ''}
          optional
          onChange={(selector) =>
            onChange({
              ...step,
              ...(selector.trim() === '' ? { selector: undefined } : { selector }),
            })
          }
        />
      </div>
    );
  }
  return (
    <SelectorField
      value={step.selector ?? ''}
      optional={step.action === 'dismiss'}
      onChange={(selector) =>
        onChange(
          step.action === 'dismiss' && selector.trim() === ''
            ? { ...step, selector: undefined }
            : { ...step, selector },
        )
      }
    />
  );
}

function SelectorField({
  value,
  optional = false,
  onChange,
}: {
  readonly value: string;
  readonly optional?: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label>
      <span className="mb-1 block text-[11px] text-zinc-400">
        Selector {optional ? <span className="text-zinc-500">· optional</span> : null}
      </span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={optional ? 'body or selector' : '[data-sitepull="target"]'}
        maxLength={2_048}
        className="h-8 w-full rounded-[7px] border border-white/[0.08] bg-[#101116] px-2 font-mono text-[11px] text-zinc-250 outline-none placeholder:text-zinc-500 focus-visible:ring-2 focus-visible:ring-blue-400/50"
      />
    </label>
  );
}

function LinesField({
  label,
  hint,
  value,
  placeholder,
  onChange,
}: {
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly placeholder: string;
  readonly onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="block">
      <span className="block text-[11px] text-zinc-450">{label}</span>
      <span className="mt-0.5 block text-[11px] leading-4 text-zinc-450">{hint}</span>
      <textarea
        value={draft ?? value}
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(event.target.value);
        }}
        onBlur={() => setDraft(null)}
        placeholder={placeholder}
        rows={3}
        spellCheck={false}
        className="mt-1.5 w-full resize-y rounded-[8px] border border-white/[0.09] bg-[#101116] px-2.5 py-2 font-mono text-[11px] leading-4 text-zinc-250 outline-none placeholder:text-zinc-500 focus-visible:ring-2 focus-visible:ring-blue-400/50"
      />
    </label>
  );
}

function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-3 rounded-[8px] px-2 py-2 hover:bg-white/[0.025]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      {/* Same switch as the Advanced settings toggles. */}
      <span
        aria-hidden="true"
        className={cn(
          'relative h-[18px] w-8 shrink-0 rounded-full border transition-colors after:absolute after:left-[2px] after:top-[2px] after:size-3 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-focus-visible:ring-2 peer-focus-visible:ring-blue-400/50',
          checked
            ? 'border-white/[0.1] bg-accent after:translate-x-[14px]'
            : 'border-white/[0.12] bg-white/[0.07]',
        )}
      />
      <span className="min-w-0">
        <span className="block text-[12px] font-medium text-zinc-300">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-4 text-zinc-450">{description}</span>
      </span>
    </label>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  compact = false,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly compact?: boolean;
  readonly onChange: (value: number) => void;
}) {
  return (
    <label>
      <span className={cn('mb-1 block text-zinc-400', compact ? 'text-[11px]' : 'text-[11px]')}>
        {label}
      </span>
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
        className={cn(
          'w-full rounded-[8px] border border-white/[0.09] bg-[#101116] px-2.5 text-[11px] tabular-nums text-zinc-250 outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50',
          compact ? 'h-8' : 'h-9',
        )}
      />
    </label>
  );
}
