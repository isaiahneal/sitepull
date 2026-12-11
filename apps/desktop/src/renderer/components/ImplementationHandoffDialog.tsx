import { Dialog } from '@base-ui/react/dialog';
import type { CaptureManifest } from '@sitepull/contracts';
import { Check, Clipboard, LoaderCircle, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import {
  buildImplementationHandoff,
  DEFAULT_HANDOFF_EVIDENCE,
  HANDOFF_ACCEPTANCE_CRITERIA,
  type HandoffEvidenceSelection,
  type ImplementationHandoffMode,
} from '../lib/implementation-handoff.js';
import { cn } from '../lib/utils.js';
import { Button } from './ui/button.js';
import { buttonVariants } from './ui/button-variants.js';

const FRAMEWORKS = [
  'React + Vite',
  'Next.js',
  'SvelteKit',
  'Astro',
  'HTML + CSS',
  'Custom',
] as const;

const EVIDENCE_OPTIONS: readonly {
  key: keyof HandoffEvidenceSelection;
  label: string;
  description: string;
}[] = [
  { key: 'screenshots', label: 'Screenshots', description: 'Viewport and full-page references' },
  { key: 'elements', label: 'Elements', description: 'DOM paths, bounds, and computed styles' },
  {
    key: 'designSystem',
    label: 'Design system',
    description: 'Tokens, type, spacing, and breakpoints',
  },
  { key: 'components', label: 'Components', description: 'Repeated component candidates' },
  { key: 'assets', label: 'Assets', description: 'Captured images, fonts, and stylesheets' },
  { key: 'network', label: 'Network', description: 'Request and response evidence' },
];

interface ImplementationHandoffDialogProps {
  readonly manifest: CaptureManifest;
  readonly mode: ImplementationHandoffMode;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCopy: (brief: string) => Promise<boolean>;
}

export function ImplementationHandoffDialog({
  manifest,
  mode,
  onOpenChange,
  onCopy,
}: ImplementationHandoffDialogProps) {
  const pages = useMemo(
    () => manifest.pages.filter((page) => page.status === 'captured'),
    [manifest.pages],
  );
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>(() =>
    manifest.pages.filter((page) => page.status === 'captured').map((page) => page.id),
  );
  const [frameworkChoice, setFrameworkChoice] =
    useState<(typeof FRAMEWORKS)[number]>('React + Vite');
  const [customFramework, setCustomFramework] = useState('');
  const [target, setTarget] = useState('');
  const [evidence, setEvidence] = useState<HandoffEvidenceSelection>(DEFAULT_HANDOFF_EVIDENCE);
  const [criteria, setCriteria] = useState<string[]>([...HANDOFF_ACCEPTANCE_CRITERIA]);
  const [additionalCriteria, setAdditionalCriteria] = useState('');
  const [notes, setNotes] = useState('');
  const [copying, setCopying] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);

  const framework = frameworkChoice === 'Custom' ? customFramework.trim() : frameworkChoice;
  const requiresTarget = mode === 'compare';
  const canCopy =
    selectedPageIds.length > 0 &&
    framework !== '' &&
    (!requiresTarget || target.trim() !== '') &&
    (criteria.length > 0 || additionalCriteria.trim() !== '');

  const togglePage = (pageId: string) => {
    setSelectedPageIds((current) =>
      current.includes(pageId) ? current.filter((id) => id !== pageId) : [...current, pageId],
    );
  };

  const copyBrief = async () => {
    if (!canCopy) return;
    setCopying(true);
    setGenerationError(null);
    try {
      const copied = await onCopy(
        buildImplementationHandoff({
          manifest,
          mode,
          selectedPageIds,
          framework,
          target,
          evidence,
          acceptanceCriteria: criteria,
          additionalCriteria,
          notes,
        }),
      );
      if (copied) onOpenChange(false);
    } catch (error) {
      setGenerationError(
        error instanceof Error ? error.message : 'The implementation brief could not be generated.',
      );
    } finally {
      setCopying(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop fixed inset-0 z-[90] bg-black/70 backdrop-blur-[3px]" />
        <Dialog.Viewport className="fixed inset-0 z-[91] grid place-items-center overflow-y-auto p-4 sm:p-6">
          <Dialog.Popup className="dialog-popup flex max-h-[min(900px,calc(100vh-32px))] w-full max-w-[980px] flex-col overflow-hidden rounded-[15px] border border-white/[0.1] bg-[#14151a] shadow-[0_32px_100px_rgba(0,0,0,.65)] outline-none">
            <div className="flex items-start justify-between border-b border-white/[0.075] px-5 py-4">
              <div>
                <Dialog.Title className="text-[16px] font-semibold tracking-[-0.02em] text-zinc-100">
                  {mode === 'build' ? 'Build from this capture' : 'Compare with implementation'}
                </Dialog.Title>
                <Dialog.Description className="mt-1 max-w-[700px] text-[12px] leading-4 text-zinc-450">
                  Create an agent-ready brief with exact routes, evidence paths, framework context,
                  and acceptance criteria. Nothing is uploaded or executed.
                </Dialog.Description>
              </div>
              <Dialog.Close
                className={buttonVariants({ variant: 'ghost', size: 'icon' })}
                aria-label="Close implementation handoff"
              >
                <X className="size-4" />
              </Dialog.Close>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <section>
                  <SectionHeading
                    title="Routes"
                    detail={`${selectedPageIds.length} of ${pages.length} selected`}
                  />
                  <div className="mt-2 max-h-[220px] space-y-1 overflow-y-auto rounded-[9px] border border-white/[0.07] bg-black/15 p-1.5">
                    {pages.length === 0 ? (
                      <p className="px-2 py-6 text-center text-[12px] text-zinc-450">
                        This capture has no completed routes to hand off.
                      </p>
                    ) : (
                      pages.map((page) => (
                        <CheckRow
                          key={page.id}
                          checked={selectedPageIds.includes(page.id)}
                          label={page.route}
                          description={page.title || page.url}
                          onChange={() => togglePage(page.id)}
                        />
                      ))
                    )}
                  </div>
                  {pages.length > 0 ? (
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className="text-[11px] font-medium text-blue-300 hover:text-blue-200"
                        onClick={() => setSelectedPageIds(pages.map((page) => page.id))}
                      >
                        Select all
                      </button>
                      <span className="text-zinc-500">·</span>
                      <button
                        type="button"
                        className="text-[11px] font-medium text-zinc-450 hover:text-zinc-250"
                        onClick={() => setSelectedPageIds([])}
                      >
                        Clear
                      </button>
                    </div>
                  ) : null}

                  <SectionHeading title="Target" className="mt-5" />
                  <label className="mt-2 block text-[11px] font-medium text-zinc-350">
                    Framework
                    <select
                      value={frameworkChoice}
                      onChange={(event) =>
                        setFrameworkChoice(event.target.value as (typeof FRAMEWORKS)[number])
                      }
                      className="mt-1.5 h-9 w-full rounded-[8px] border border-white/[0.1] bg-[#0d0e12] px-2.5 text-[12px] text-zinc-200 outline-none focus:border-blue-400/50 focus:ring-2 focus:ring-blue-400/15"
                    >
                      {FRAMEWORKS.map((option) => (
                        <option key={option}>{option}</option>
                      ))}
                    </select>
                  </label>
                  {frameworkChoice === 'Custom' ? (
                    <label className="mt-3 block text-[11px] font-medium text-zinc-350">
                      Custom framework
                      <input
                        value={customFramework}
                        onChange={(event) => setCustomFramework(event.target.value)}
                        placeholder="For example, Nuxt 4"
                        maxLength={128}
                        className="mt-1.5 h-9 w-full rounded-[8px] border border-white/[0.1] bg-[#0d0e12] px-2.5 text-[12px] text-zinc-200 outline-none placeholder:text-zinc-500 focus:border-blue-400/50 focus:ring-2 focus:ring-blue-400/15"
                      />
                    </label>
                  ) : null}
                  <label className="mt-3 block text-[11px] font-medium text-zinc-350">
                    {mode === 'build'
                      ? 'Destination path or project (optional)'
                      : 'Implementation path or URL'}
                    <input
                      value={target}
                      onChange={(event) => setTarget(event.target.value)}
                      placeholder={
                        mode === 'build'
                          ? '/workspace/new-site'
                          : '/workspace/app or https://staging.example.com'
                      }
                      maxLength={2_048}
                      required={requiresTarget}
                      className="mt-1.5 h-9 w-full rounded-[8px] border border-white/[0.1] bg-[#0d0e12] px-2.5 font-mono text-[11px] text-zinc-200 outline-none placeholder:text-zinc-500 focus:border-blue-400/50 focus:ring-2 focus:ring-blue-400/15"
                    />
                  </label>

                  <SectionHeading title="Evidence" className="mt-5" />
                  <div className="mt-2 grid gap-1 sm:grid-cols-2">
                    {EVIDENCE_OPTIONS.map((option) => (
                      <CheckRow
                        key={option.key}
                        checked={evidence[option.key]}
                        label={option.label}
                        description={option.description}
                        onChange={() =>
                          setEvidence((current) => ({
                            ...current,
                            [option.key]: !current[option.key],
                          }))
                        }
                      />
                    ))}
                  </div>
                </section>

                <section>
                  <SectionHeading
                    title="Acceptance criteria"
                    detail={`${criteria.length} selected`}
                  />
                  <div className="mt-2 space-y-1">
                    {HANDOFF_ACCEPTANCE_CRITERIA.map((criterion) => (
                      <CheckRow
                        key={criterion}
                        checked={criteria.includes(criterion)}
                        label={criterion}
                        onChange={() =>
                          setCriteria((current) =>
                            current.includes(criterion)
                              ? current.filter((item) => item !== criterion)
                              : [...current, criterion],
                          )
                        }
                      />
                    ))}
                  </div>
                  <label className="mt-3 block text-[11px] font-medium text-zinc-350">
                    Additional criteria
                    <textarea
                      value={additionalCriteria}
                      onChange={(event) => setAdditionalCriteria(event.target.value)}
                      placeholder="One criterion per line"
                      maxLength={10_000}
                      rows={4}
                      className="mt-1.5 w-full resize-y rounded-[8px] border border-white/[0.1] bg-[#0d0e12] px-2.5 py-2 text-[12px] leading-4 text-zinc-200 outline-none placeholder:text-zinc-500 focus:border-blue-400/50 focus:ring-2 focus:ring-blue-400/15"
                    />
                  </label>
                  <label className="mt-3 block text-[11px] font-medium text-zinc-350">
                    Notes for the implementer
                    <textarea
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                      placeholder="Constraints, existing commands, or scope boundaries"
                      maxLength={20_000}
                      rows={5}
                      className="mt-1.5 w-full resize-y rounded-[8px] border border-white/[0.1] bg-[#0d0e12] px-2.5 py-2 text-[12px] leading-4 text-zinc-200 outline-none placeholder:text-zinc-500 focus:border-blue-400/50 focus:ring-2 focus:ring-blue-400/15"
                    />
                  </label>
                </section>
              </div>
            </div>

            <div className="flex flex-col gap-3 border-t border-white/[0.075] bg-black/10 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-[11px] text-zinc-450">
                  The brief references local files under{' '}
                  <span className="font-mono text-zinc-350">
                    {manifest.summary.outputDirectory}
                  </span>
                  .
                </p>
                {generationError ? (
                  <p role="alert" className="mt-1 text-[11px] text-red-400">
                    {generationError}
                  </p>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                <Dialog.Close className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                  Cancel
                </Dialog.Close>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!canCopy || copying}
                  onClick={() => void copyBrief()}
                >
                  {copying ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Clipboard className="size-3.5" />
                  )}
                  {copying ? 'Copying…' : 'Copy agent brief'}
                </Button>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SectionHeading({
  title,
  detail,
  className,
}: {
  readonly title: string;
  readonly detail?: string;
  readonly className?: string;
}) {
  return (
    <div className={cn('flex items-center justify-between', className)}>
      <h2 className="text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-350">
        {title}
      </h2>
      {detail ? <span className="text-[11px] text-zinc-450">{detail}</span> : null}
    </div>
  );
}

function CheckRow({
  checked,
  label,
  description,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly description?: string;
  readonly onChange: () => void;
}) {
  return (
    <label className="flex cursor-default items-start gap-2 rounded-[7px] px-2 py-2 transition-colors hover:bg-white/[0.035]">
      <input type="checkbox" checked={checked} onChange={onChange} className="peer sr-only" />
      <span className="mt-px grid size-4 shrink-0 place-items-center rounded border border-white/[0.14] bg-black/20 text-transparent peer-checked:border-blue-400/60 peer-checked:bg-blue-500/20 peer-checked:text-blue-300 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-400/45">
        <Check className="size-3" strokeWidth={3} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[11px] font-medium leading-4 text-zinc-250">
          {label}
        </span>
        {description ? (
          <span className="block truncate text-[11px] leading-3.5 text-zinc-450">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}
