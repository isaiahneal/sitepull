import { Tabs } from '@base-ui/react/tabs';
import {
  Archive,
  ChevronDown,
  Clipboard,
  Download,
  Ellipsis,
  FolderOpen,
  Hammer,
  LoaderCircle,
  Package,
  PanelTopOpen,
  RotateCw,
  ScanSearch,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';

import type { SitepullController } from '../hooks/use-sitepull.js';
import type { ImplementationHandoffMode } from '../lib/implementation-handoff.js';
import { formatBytes, formatCount, relativeTime } from '../lib/utils.js';
import { ImplementationHandoffDialog } from './ImplementationHandoffDialog.js';
import type { ToastState } from './Toast.js';
import { Button } from './ui/button.js';
import { buttonVariants } from './ui/button-variants.js';
import { Menu, MenuItem } from './ui/menu.js';
import { AssetsTab } from './workspace/AssetsTab.js';
import { CompareTab } from './workspace/CompareTab.js';
import { ComponentsTab } from './workspace/ComponentsTab.js';
import { DesignTab } from './workspace/DesignTab.js';
import { FilesTab } from './workspace/FilesTab.js';
import { LogsTab } from './workspace/LogsTab.js';
import { OverviewTab } from './workspace/OverviewTab.js';
import { PagesTab } from './workspace/PagesTab.js';

interface ResultWorkspaceProps {
  readonly controller: SitepullController;
  readonly notify: (toast: ToastState) => void;
}

const WORKSPACE_TABS = [
  'Overview',
  'Pages',
  'Compare',
  'Design',
  'Components',
  'Assets',
  'Files',
  'Logs',
] as const;

const isMacOs = navigator.userAgent.includes('Macintosh');

function estimatedSize(pack: { readonly estimatedBytes: number } | null): string | undefined {
  return pack === null ? undefined : `~${formatBytes(pack.estimatedBytes)}`;
}

function sentenceCase(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function countLabel(count: number, noun: string): string {
  return `${formatCount(count)} ${count === 1 ? noun : `${noun}s`}`;
}

export function ResultWorkspace({ controller, notify }: ResultWorkspaceProps) {
  const { model, exportCapture, invokeSystemAction, prepareCaptureAgain, readCaptureFile } =
    controller;
  const manifest = model.manifest;
  const [workingAction, setWorkingAction] = useState<string | null>(null);
  const [handoffMode, setHandoffMode] = useState<ImplementationHandoffMode | null>(null);
  if (!manifest) return null;
  const captureRecipe =
    model.viewRecipe ??
    model.recents.find((recent) => recent.captureId === manifest.captureId)?.recipe ??
    null;
  const hasCapturedPage = manifest.pages.some((page) => page.status === 'captured');
  const exporting = workingAction === 'ai-pack' || workingAction === 'full-capture';
  const { counts } = manifest.summary;
  const captureFacts: ReadonlyArray<{ label: string; title?: string }> = [
    manifest.completedAt
      ? {
          label: sentenceCase(relativeTime(manifest.completedAt)),
          title: `Captured ${new Date(manifest.completedAt).toLocaleString()}`,
        }
      : { label: 'Capture complete' },
    { label: countLabel(counts.pages, 'page') },
    { label: countLabel(counts.assets, 'asset') },
    { label: countLabel(counts.components, 'component') },
    { label: formatBytes(counts.bytes) },
  ];

  const exportProject = async (mode: 'ai-pack' | 'full-capture') => {
    setWorkingAction(mode);
    try {
      const response = await exportCapture(mode);
      if (!response) return;
      if (!response.ok) {
        if (response.error.code === 'CAPTURE_CANCELLED') return;
        notify({ tone: 'error', message: response.error.message });
      } else
        notify({
          tone: 'success',
          message: `${mode === 'ai-pack' ? 'AI Pack' : 'Full Capture'} exported · ${formatBytes(response.data.byteSize)}`,
        });
    } catch (error) {
      notify({
        tone: 'error',
        message: error instanceof Error ? error.message : 'The archive could not be exported.',
      });
    } finally {
      setWorkingAction(null);
    }
  };

  const runAction = async (action: 'open' | 'reveal' | 'copy') => {
    setWorkingAction(action);
    try {
      const response = await invokeSystemAction(action);
      if (!response) return;
      if (!response.ok) notify({ tone: 'error', message: response.error.message });
      else
        notify({
          tone: 'success',
          message:
            action === 'copy'
              ? 'AI_CONTEXT.md copied to the clipboard.'
              : action === 'reveal'
                ? 'Capture revealed in the system file browser.'
                : 'Capture folder opened.',
        });
    } catch (error) {
      notify({
        tone: 'error',
        message:
          error instanceof Error ? error.message : 'The desktop action could not be completed.',
      });
    } finally {
      setWorkingAction(null);
    }
  };

  const copyHandoff = async (brief: string): Promise<boolean> => {
    setWorkingAction('handoff');
    try {
      const response = await window.sitepull.copyText({ text: brief });
      if (!response.ok) {
        notify({ tone: 'error', message: response.error.message });
        return false;
      }
      notify({ tone: 'success', message: 'Implementation brief copied to the clipboard.' });
      return true;
    } catch (error) {
      notify({
        tone: 'error',
        message:
          error instanceof Error ? error.message : 'The implementation brief could not be copied.',
      });
      return false;
    } finally {
      setWorkingAction(null);
    }
  };

  return (
    <Tabs.Root defaultValue="Overview" className="flex h-full min-h-0 flex-col bg-[#0a0b0e]">
      {handoffMode !== null ? (
        <ImplementationHandoffDialog
          manifest={manifest}
          mode={handoffMode}
          onOpenChange={(open) => {
            if (!open) setHandoffMode(null);
          }}
          onCopy={copyHandoff}
        />
      ) : null}
      <div className="shrink-0 border-b border-white/[0.065] bg-[#0d0e12] px-6 pt-5">
        <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between xl:gap-8">
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2.5">
                <h1 className="truncate text-[20px] font-semibold leading-7 tracking-[-0.03em] text-zinc-100">
                  {manifest.source.hostname}
                </h1>
                <span className="shrink-0 rounded border border-emerald-400/20 bg-emerald-400/[0.07] px-1.5 py-px text-[10px] font-semibold uppercase leading-4 tracking-[0.08em] text-emerald-300/85">
                  Captured
                </span>
              </div>
              {/* Each fact carries its own leading separator; the negative
                  offset plus overflow-hidden clips the separator that would
                  otherwise start a wrapped line. */}
              <p className="mt-1 overflow-hidden text-[12px] leading-5 text-zinc-400">
                <span className="-ml-4 flex flex-wrap">
                  {captureFacts.map((fact) => (
                    <span
                      key={fact.label}
                      title={fact.title}
                      className="whitespace-nowrap before:inline-block before:w-4 before:text-center before:text-zinc-600 before:content-['·']"
                    >
                      {fact.label}
                    </span>
                  ))}
                </span>
              </p>
            </div>

            <div
              role="group"
              aria-label="Capture actions"
              className="flex shrink-0 flex-wrap items-center justify-between gap-3 xl:justify-end"
            >
              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={workingAction !== null || captureRecipe === null}
                  onClick={() => {
                    if (captureRecipe !== null) prepareCaptureAgain(captureRecipe);
                  }}
                  title={
                    captureRecipe === null
                      ? 'This older capture does not include a saved recipe.'
                      : 'Preload this capture recipe and output folder'
                  }
                >
                  <RotateCw className="size-3.5" />
                  Capture Again
                </Button>
                <Menu
                  disabled={workingAction !== null}
                  align="start"
                  triggerClassName={buttonVariants({ variant: 'secondary', size: 'sm' })}
                  trigger={
                    <>
                      {exporting ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <Download className="size-3.5" />
                      )}
                      {exporting ? 'Exporting…' : 'Export'}
                      <ChevronDown className="-mr-0.5 size-3.5 text-zinc-450" />
                    </>
                  }
                >
                  <MenuItem
                    icon={<Package />}
                    label="Export AI Pack"
                    detail={estimatedSize(manifest.summary.aiPack)}
                    onSelect={() => void exportProject('ai-pack')}
                  />
                  <MenuItem
                    icon={<Archive />}
                    label="Export Full Capture"
                    detail={estimatedSize(manifest.summary.fullCapture)}
                    onSelect={() => void exportProject('full-capture')}
                  />
                </Menu>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={workingAction !== null}
                  onClick={() => void runAction('open')}
                >
                  {workingAction === 'open' ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="size-3.5" />
                  )}
                  {workingAction === 'open' ? 'Opening…' : 'Open Folder'}
                </Button>
                <Menu
                  disabled={workingAction !== null}
                  triggerLabel="More capture actions"
                  triggerTitle="More capture actions"
                  triggerClassName={buttonVariants({ variant: 'ghost', size: 'icon' })}
                  trigger={
                    workingAction === 'reveal' || workingAction === 'copy' ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <Ellipsis className="size-4" />
                    )
                  }
                >
                  <MenuItem
                    icon={<PanelTopOpen />}
                    label={isMacOs ? 'Reveal in Finder' : 'Show in File Browser'}
                    onSelect={() => void runAction('reveal')}
                  />
                  <MenuItem
                    icon={<Clipboard />}
                    label="Copy AI Context"
                    onSelect={() => void runAction('copy')}
                  />
                </Menu>
              </div>

              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="mx-1.5 hidden h-5 w-px bg-white/[0.08] xl:block"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={workingAction !== null || !hasCapturedPage}
                  onClick={() => setHandoffMode('compare')}
                >
                  <ScanSearch className="size-3.5" />
                  Compare with Implementation
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={workingAction !== null || !hasCapturedPage}
                  onClick={() => setHandoffMode('build')}
                >
                  <Hammer className="size-3.5" />
                  Build from Capture
                </Button>
              </div>
            </div>
          </div>

          <Tabs.List
            className="relative -ml-3 flex min-w-0 gap-1 overflow-x-auto"
            aria-label="Capture workspace sections"
          >
            {WORKSPACE_TABS.map((tab) => (
              <Tabs.Tab
                key={tab}
                value={tab}
                className="workspace-tab relative shrink-0 rounded-t-[7px] px-3 py-2 text-xs font-medium text-zinc-450 outline-none transition-colors hover:text-zinc-300 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400/50 data-[selected]:text-zinc-100"
              >
                {tab}
              </Tabs.Tab>
            ))}
            <Tabs.Indicator className="workspace-tab-indicator absolute bottom-0 h-px bg-blue-400 transition-[left,width] duration-200" />
          </Tabs.List>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto w-full max-w-[1440px]">
          <TabPanel value="Overview">
            <OverviewTab manifest={manifest} />
          </TabPanel>
          <TabPanel value="Pages">
            <PagesTab manifest={manifest} />
          </TabPanel>
          <Tabs.Panel
            value="Compare"
            className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
          >
            <CompareTab manifest={manifest} recents={model.recents} />
          </Tabs.Panel>
          <TabPanel value="Design">
            <DesignTab manifest={manifest} />
          </TabPanel>
          <TabPanel value="Components">
            <ComponentsTab manifest={manifest} />
          </TabPanel>
          <TabPanel value="Assets">
            <AssetsTab manifest={manifest} />
          </TabPanel>
          <TabPanel value="Files">
            <FilesTab manifest={manifest} readCaptureFile={readCaptureFile} />
          </TabPanel>
          <TabPanel value="Logs">
            <LogsTab liveLogs={model.session?.logs ?? []} readCaptureFile={readCaptureFile} />
          </TabPanel>
        </div>
      </div>
    </Tabs.Root>
  );
}

function TabPanel({ value, children }: { readonly value: string; readonly children: ReactNode }) {
  return (
    <Tabs.Panel
      value={value}
      keepMounted
      className="outline-none focus-visible:ring-2 focus-visible:ring-blue-400/50"
    >
      {children}
    </Tabs.Panel>
  );
}
