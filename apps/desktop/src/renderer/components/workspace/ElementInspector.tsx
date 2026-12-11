import {
  ElementsManifestSchema,
  ScenarioStatesManifestSchema,
  type CaptureManifest,
  type ElementRecord,
  type ElementsManifest,
  type PageManifest,
  type ScenarioStatesManifest,
  type ScreenshotManifest,
} from '@sitepull/contracts';
import {
  AlertTriangle,
  Box,
  Braces,
  Image as ImageIcon,
  Layers3,
  LoaderCircle,
  MousePointer2,
  Search,
  Tag,
  Type,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  elementEvidenceLabel,
  filterElementEvidence,
  findElementAtPoint,
  overlayBoundsForElement,
  relationshipsForElement,
} from '../../lib/element-evidence.js';
import { captureFileUrl, cn, formatBytes, formatCount } from '../../lib/utils.js';
import { Input } from '../ui/input.js';

const NO_ELEMENTS: ElementRecord[] = [];
const ELEMENT_FILE_LIMIT = 10 * 1_024 * 1_024;

interface ElementInspectorProps {
  readonly manifest: CaptureManifest;
  readonly page: PageManifest;
  readonly screenshot: ScreenshotManifest | undefined;
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly evidence: ElementsManifest }
  | { readonly status: 'error'; readonly message: string };

interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

interface InspectableVisualState {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  readonly viewportName: string;
  readonly screenshotPath: string;
  readonly elementsPath: string;
}

export function ElementInspector({ manifest, page, screenshot }: ElementInspectorProps) {
  const elementsPath = page.files?.elements ?? null;
  const scenarioStatesPath = page.files?.scenarioStates ?? null;
  const [scenarioManifest, setScenarioManifest] = useState<ScenarioStatesManifest | null>(null);
  const [scenarioError, setScenarioError] = useState<string | null>(null);
  const [selectedStateKey, setSelectedStateKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (scenarioStatesPath === null) {
      return () => {
        active = false;
      };
    }
    void window.sitepull
      .readCaptureFile({
        captureId: manifest.captureId,
        relativePath: scenarioStatesPath,
        maxBytes: ELEMENT_FILE_LIMIT,
      })
      .then((response) => {
        if (!active) return;
        if (!response.ok) {
          setScenarioError(response.error.message);
          return;
        }
        if (response.data.truncated) {
          setScenarioError('Scenario state index exceeds the preview limit.');
          return;
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(response.data.content);
        } catch {
          setScenarioError('Scenario state index is not valid JSON.');
          return;
        }
        const parsed = ScenarioStatesManifestSchema.safeParse(parsedJson);
        if (!parsed.success) {
          setScenarioError('Scenario state index does not match the supported capture schema.');
          return;
        }
        setScenarioManifest(parsed.data);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setScenarioError(
          error instanceof Error ? error.message : 'Scenario state evidence could not be read.',
        );
      });
    return () => {
      active = false;
    };
  }, [manifest.captureId, scenarioStatesPath]);

  const visualStates = useMemo<InspectableVisualState[]>(() => {
    if (scenarioManifest !== null) {
      return [
        ...scenarioManifest.baseStates.map((state) => ({
          key: `base:${state.viewport.name}`,
          label: `Base · ${state.viewport.name}`,
          detail: 'Initial page state',
          viewportName: state.viewport.name,
          screenshotPath: state.screenshotPath,
          elementsPath: state.elementsPath,
        })),
        ...scenarioManifest.states.map((state) => ({
          key: `scenario:${state.viewport.name}:${state.stepIndex}`,
          label: `${String(state.stepIndex + 1).padStart(2, '0')}. ${state.stepName}`,
          detail: `${state.action} · ${state.viewport.name}`,
          viewportName: state.viewport.name,
          screenshotPath: state.screenshotPath,
          elementsPath: state.elementsPath,
        })),
      ];
    }
    if (elementsPath === null || screenshot === undefined) return [];
    return [
      {
        key: `base:${screenshot.viewport.name}`,
        label: `Base · ${screenshot.viewport.name}`,
        detail: 'Initial page state',
        viewportName: screenshot.viewport.name,
        screenshotPath: screenshot.fullPagePath,
        elementsPath,
      },
    ];
  }, [elementsPath, scenarioManifest, screenshot]);

  const defaultVisualState =
    visualStates.find(
      (state) => state.key.startsWith('base:') && state.viewportName === screenshot?.viewport.name,
    ) ?? visualStates[0];
  const activeVisualState =
    visualStates.find((state) => state.key === selectedStateKey) ?? defaultVisualState;

  const activeElementsPath = activeVisualState?.elementsPath ?? elementsPath;
  return (
    <StateInspector
      key={JSON.stringify([activeElementsPath, activeVisualState?.screenshotPath])}
      manifest={manifest}
      page={page}
      activeVisualState={activeVisualState}
      visualStates={visualStates}
      onSelectState={setSelectedStateKey}
      scenarioError={scenarioError}
      activeElementsPath={activeElementsPath}
    />
  );
}

function StateInspector({
  manifest,
  page,
  visualStates,
  activeVisualState,
  onSelectState,
  scenarioError,
  activeElementsPath,
}: {
  readonly manifest: CaptureManifest;
  readonly page: PageManifest;
  readonly visualStates: readonly InspectableVisualState[];
  readonly activeVisualState: InspectableVisualState | undefined;
  readonly onSelectState: (key: string) => void;
  readonly scenarioError: string | null;
  readonly activeElementsPath: string | null;
}) {
  const [loadState, setLoadState] = useState<LoadState>(
    activeElementsPath === null
      ? { status: 'error', message: 'This page has no captured element file.' }
      : { status: 'loading' },
  );
  const [query, setQuery] = useState('');
  const [hovered, setHovered] = useState<ElementRecord | null>(null);
  const [selected, setSelected] = useState<ElementRecord | null>(null);
  const [imageDimensions, setImageDimensions] = useState<ImageDimensions | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    if (activeElementsPath === null) return;
    let active = true;
    void window.sitepull
      .readCaptureFile({
        captureId: manifest.captureId,
        relativePath: activeElementsPath,
        maxBytes: ELEMENT_FILE_LIMIT,
      })
      .then((response) => {
        if (!active) return;
        if (!response.ok) {
          setLoadState({ status: 'error', message: response.error.message });
          return;
        }
        if (response.data.truncated) {
          setLoadState({
            status: 'error',
            message: `Element evidence is larger than the ${formatBytes(ELEMENT_FILE_LIMIT)} preview limit.`,
          });
          return;
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(response.data.content);
        } catch {
          setLoadState({ status: 'error', message: 'Element evidence is not valid JSON.' });
          return;
        }
        const parsed = ElementsManifestSchema.safeParse(parsedJson);
        if (!parsed.success) {
          setLoadState({
            status: 'error',
            message: 'Element evidence does not match the supported capture schema.',
          });
          return;
        }
        setLoadState({ status: 'ready', evidence: parsed.data });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLoadState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Element evidence could not be read.',
        });
      });

    return () => {
      active = false;
    };
  }, [activeElementsPath, manifest.captureId]);

  const elements = loadState.status === 'ready' ? loadState.evidence.elements : NO_ELEMENTS;
  const filteredElements = useMemo(() => filterElementEvidence(elements, query), [elements, query]);
  const activeElement = hovered ?? selected;
  const selectedIndex = selected === null ? undefined : elements.indexOf(selected);
  const relationships = useMemo(
    () =>
      selected === null
        ? null
        : relationshipsForElement(
            manifest,
            page.route,
            loadState.status === 'ready' ? loadState.evidence.pageUrl : page.url,
            selected,
            selectedIndex === -1 ? undefined : selectedIndex,
          ),
    [loadState, manifest, page.route, page.url, selected, selectedIndex],
  );

  const pointElement = (event: {
    readonly currentTarget: HTMLImageElement;
    readonly clientX: number;
    readonly clientY: number;
  }): ElementRecord | null => {
    if (imageDimensions === null) return null;
    const rectangle = event.currentTarget.getBoundingClientRect();
    if (rectangle.width <= 0 || rectangle.height <= 0) return null;
    const x = ((event.clientX - rectangle.left) / rectangle.width) * imageDimensions.width;
    const y = ((event.clientY - rectangle.top) / rectangle.height) * imageDimensions.height;
    return findElementAtPoint(elements, x, y);
  };

  const selectedOverlay =
    selected && imageDimensions
      ? overlayBoundsForElement(selected, imageDimensions.width, imageDimensions.height)
      : null;
  const hoverOverlay =
    hovered && hovered !== selected && imageDimensions
      ? overlayBoundsForElement(hovered, imageDimensions.width, imageDimensions.height)
      : null;

  const evidenceViewport =
    loadState.status === 'ready'
      ? (loadState.evidence.viewport?.name ??
        activeVisualState?.viewportName ??
        manifest.config.viewports[0]?.name ??
        null)
      : (activeVisualState?.viewportName ?? manifest.config.viewports[0]?.name ?? null);

  return (
    <div className="grid min-h-[500px] flex-1 grid-cols-[minmax(0,1fr)_340px] overflow-hidden max-xl:grid-cols-[minmax(0,1fr)_310px] max-lg:grid-cols-1">
      <div className="relative min-h-[420px] overflow-auto bg-[linear-gradient(45deg,rgba(255,255,255,.012)_25%,transparent_25%,transparent_75%,rgba(255,255,255,.012)_75%),linear-gradient(45deg,rgba(255,255,255,.012)_25%,transparent_25%,transparent_75%,rgba(255,255,255,.012)_75%)] bg-[length:18px_18px] bg-[position:0_0,9px_9px] p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-400/15 bg-blue-400/[0.05] px-3 py-2 text-[11px] text-blue-200/70">
          <span className="flex items-center gap-2">
            <MousePointer2 className="size-3.5" />
            Hover to locate an element. Click to inspect its details.
          </span>
          <span className="flex items-center gap-2">
            {evidenceViewport ? (
              <span className="font-mono text-[11px] text-blue-300/55">
                evidence viewport · {evidenceViewport}
              </span>
            ) : null}
            {visualStates.length > 1 ? (
              <select
                aria-label="Inspectable page state"
                value={activeVisualState?.key ?? ''}
                onChange={(event) => onSelectState(event.target.value)}
                className="h-7 max-w-[260px] rounded-md border border-blue-300/15 bg-[#10141b] px-2 text-[11px] text-blue-100 outline-none focus:border-blue-300/40"
              >
                {visualStates.map((state) => (
                  <option key={state.key} value={state.key}>
                    {state.label} · {state.detail}
                  </option>
                ))}
              </select>
            ) : null}
          </span>
        </div>

        {scenarioError ? (
          <p className="mb-3 flex items-center gap-1.5 rounded-md border border-amber-300/10 bg-amber-300/[0.035] px-2.5 py-1.5 text-[11px] text-amber-200/60">
            <AlertTriangle className="size-3 shrink-0" /> Scenario state index unavailable:{' '}
            {scenarioError}
          </p>
        ) : null}

        {loadState.status === 'loading' ? (
          <InspectorMessage icon={LoaderCircle} title="Loading element evidence" spin />
        ) : loadState.status === 'error' ? (
          <InspectorMessage icon={AlertTriangle} title="Element inspector unavailable">
            {loadState.message}
          </InspectorMessage>
        ) : !activeVisualState ? (
          <InspectorMessage icon={ImageIcon} title="Screenshot unavailable">
            This page has element evidence, but no screenshot to map it onto.
          </InspectorMessage>
        ) : imageFailed ? (
          <InspectorMessage icon={ImageIcon} title="Screenshot could not be loaded">
            The element records are available, but their full-page screenshot is missing.
          </InspectorMessage>
        ) : (
          <div className="mx-auto w-fit max-w-full rounded-[8px] border border-white/[0.1] bg-white shadow-[0_18px_60px_rgba(0,0,0,.4)]">
            <div className="relative w-fit max-w-full overflow-hidden">
              <img
                draggable={false}
                src={captureFileUrl(manifest.captureId, activeVisualState.screenshotPath)}
                alt={`Inspectable ${activeVisualState.label} screenshot for ${page.route}`}
                className="block h-auto max-w-full cursor-crosshair select-none"
                onLoad={(event) => {
                  setImageDimensions({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  });
                  setImageFailed(false);
                }}
                onError={() => setImageFailed(true)}
                onPointerMove={(event) => setHovered(pointElement(event))}
                onPointerLeave={() => setHovered(null)}
                onClick={(event) => setSelected(pointElement(event))}
              />
              {selectedOverlay ? (
                <ElementOverlay
                  bounds={selectedOverlay}
                  label={selected ? elementEvidenceLabel(selected) : ''}
                  tone="selected"
                />
              ) : null}
              {hoverOverlay ? (
                <ElementOverlay
                  bounds={hoverOverlay}
                  label={hovered ? elementEvidenceLabel(hovered) : ''}
                  tone="hover"
                />
              ) : null}
            </div>
          </div>
        )}
      </div>

      <aside className="flex min-h-0 flex-col border-l border-white/[0.065] bg-[#0d0e12] max-lg:max-h-[620px] max-lg:border-l-0 max-lg:border-t">
        <div className="border-b border-white/[0.06] p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-450">
              Elements
            </p>
            <span className="font-mono text-[11px] text-zinc-500">
              {formatCount(elements.length)} recorded
            </span>
          </div>
          <div className="relative mt-2">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Tag, text, class, attribute…"
              aria-label="Filter captured elements"
              disabled={loadState.status !== 'ready'}
              className="h-8 pl-8 text-[12px]"
            />
          </div>
          {loadState.status === 'ready' && loadState.evidence.truncated ? (
            <p className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-300/65">
              <AlertTriangle className="size-3" /> Capture reached its element limit.
            </p>
          ) : null}
        </div>

        <div className="max-h-44 shrink-0 overflow-auto border-b border-white/[0.06] p-1.5">
          {loadState.status === 'ready' && filteredElements.length === 0 ? (
            <p className="px-3 py-6 text-center text-[11px] text-zinc-500">
              No captured element matches this filter.
            </p>
          ) : (
            filteredElements.map((element, index) => (
              <button
                key={`${element.domPath}-${index}`}
                type="button"
                onMouseEnter={() => setHovered(element)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => setSelected(element)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-[7px] px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-400/50',
                  selected === element
                    ? 'bg-blue-400/[0.1] text-blue-100'
                    : 'text-zinc-450 hover:bg-white/[0.04] hover:text-zinc-300',
                )}
              >
                <span className="mt-px rounded bg-white/[0.05] px-1 py-0.5 font-mono text-[11px] text-zinc-450">
                  {element.tag}
                </span>
                <span className="min-w-0 flex-1 truncate text-[11px]">
                  {elementEvidenceLabel(element)}
                </span>
              </button>
            ))
          )}
          {loadState.status === 'ready' && elements.length > filteredElements.length ? (
            <p className="px-2.5 py-1.5 text-[11px] text-zinc-500">
              Showing {formatCount(filteredElements.length)} of {formatCount(elements.length)}{' '}
              records
            </p>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          {selected && relationships ? (
            <ElementDetails element={selected} relationships={relationships} />
          ) : (
            <div className="grid min-h-[260px] place-items-center px-6 text-center">
              <div>
                <Box className="mx-auto mb-2 size-5 text-zinc-500" />
                <p className="text-[12px] font-medium text-zinc-450">No element pinned</p>
                <p className="mt-1 text-[11px] leading-4 text-zinc-500">
                  Click the screenshot or choose a record to inspect its DOM and design evidence.
                </p>
                {activeElement ? (
                  <p className="mt-3 truncate font-mono text-[11px] text-blue-300/60">
                    Hovering {elementEvidenceLabel(activeElement)}
                  </p>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function ElementOverlay({
  bounds,
  label,
  tone,
}: {
  readonly bounds: NonNullable<ReturnType<typeof overlayBoundsForElement>>;
  readonly label: string;
  readonly tone: 'hover' | 'selected';
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute border-2',
        tone === 'selected'
          ? 'border-blue-400 bg-blue-400/15 shadow-[0_0_0_1px_rgba(0,0,0,.55)]'
          : 'border-amber-300 bg-amber-300/10 shadow-[0_0_0_1px_rgba(0,0,0,.45)]',
      )}
      style={{
        left: `${bounds.leftPercent}%`,
        top: `${bounds.topPercent}%`,
        width: `${bounds.widthPercent}%`,
        height: `${bounds.heightPercent}%`,
      }}
    >
      <span
        className={cn(
          'absolute -top-5 left-[-2px] max-w-[280px] truncate rounded-t px-1.5 py-0.5 font-mono text-[11px] text-[#090a0c]',
          tone === 'selected' ? 'bg-blue-300' : 'bg-amber-200',
        )}
      >
        {label}
      </span>
    </div>
  );
}

function InspectorMessage({
  icon: Icon,
  title,
  spin = false,
  children,
}: {
  readonly icon: typeof AlertTriangle;
  readonly title: string;
  readonly spin?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <div className="grid min-h-[380px] place-items-center rounded-lg border border-dashed border-white/[0.08] px-6 text-center">
      <div>
        <Icon className={cn('mx-auto mb-3 size-5 text-zinc-500', spin && 'animate-spin')} />
        <p className="text-[12px] font-medium text-zinc-400">{title}</p>
        {children ? (
          <p className="mt-1 max-w-[420px] text-[11px] text-zinc-500">{children}</p>
        ) : null}
      </div>
    </div>
  );
}

function ElementDetails({
  element,
  relationships,
}: {
  readonly element: ElementRecord;
  readonly relationships: ReturnType<typeof relationshipsForElement>;
}) {
  const attributes = Object.entries(element.attributes ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const styles = Object.entries(element.styles)
    .filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '',
    )
    .sort(([left], [right]) => left.localeCompare(right));

  return (
    <div className="space-y-4 p-3">
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-blue-400/[0.12] px-1.5 py-0.5 font-mono text-[11px] text-blue-200">
            {element.tag}
          </span>
          {element.role ? (
            <span className="rounded border border-white/[0.07] px-1.5 py-0.5 text-[11px] text-zinc-450">
              role={element.role}
            </span>
          ) : null}
          {element.id ? (
            <span className="font-mono text-[11px] text-zinc-450">#{element.id}</span>
          ) : null}
        </div>
        <p className="mt-2 break-all font-mono text-[11px] leading-4 text-zinc-500">
          {element.domPath}
        </p>
        <p className="mt-2 font-mono text-[11px] text-zinc-500">
          x {Math.round(element.bounds.x)} · y {Math.round(element.bounds.y)} ·{' '}
          {Math.round(element.bounds.width)} × {Math.round(element.bounds.height)}
        </p>
      </div>

      {element.text?.trim() ? (
        <EvidenceSection icon={Type} title="Text">
          <p className="whitespace-pre-wrap break-words text-[11px] leading-4 text-zinc-450">
            {element.text.trim()}
          </p>
        </EvidenceSection>
      ) : null}

      {element.classes.length > 0 ? (
        <EvidenceSection icon={Tag} title="Classes">
          <div className="flex flex-wrap gap-1">
            {element.classes.map((className) => (
              <span
                key={className}
                className="rounded bg-white/[0.045] px-1.5 py-1 font-mono text-[11px] text-zinc-450"
              >
                .{className}
              </span>
            ))}
          </div>
        </EvidenceSection>
      ) : null}

      <EvidenceSection icon={Braces} title={`Computed styles · ${styles.length}`}>
        {styles.length > 0 ? (
          <DefinitionList entries={styles} />
        ) : (
          <EvidenceEmpty>No computed style values were recorded.</EvidenceEmpty>
        )}
      </EvidenceSection>

      <EvidenceSection icon={Tag} title={`Attributes · ${attributes.length}`}>
        {attributes.length > 0 ? (
          <DefinitionList entries={attributes} />
        ) : (
          <EvidenceEmpty>No attributes were recorded.</EvidenceEmpty>
        )}
      </EvidenceSection>

      <EvidenceSection icon={Box} title={`Design tokens · ${relationships.tokens.length}`}>
        {relationships.tokens.length > 0 ? (
          <div className="space-y-1.5">
            {relationships.tokens.map((token) => (
              <div
                key={`${token.category}-${token.property}-${token.value}`}
                className="rounded-md border border-white/[0.055] bg-white/[0.025] p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-zinc-400">{token.category}</span>
                  <span className="font-mono text-[11px] text-zinc-500">{token.property}</span>
                </div>
                <p className="mt-1 break-all font-mono text-[11px] text-blue-300/70">
                  {token.value}
                </p>
                <p className="mt-0.5 text-[11px] text-zinc-500">{token.label}</p>
              </div>
            ))}
          </div>
        ) : (
          <EvidenceEmpty>No extracted design token maps to this element.</EvidenceEmpty>
        )}
      </EvidenceSection>

      <EvidenceSection icon={Layers3} title={`Components · ${relationships.components.length}`}>
        {relationships.components.length > 0 ? (
          <div className="space-y-1.5">
            {relationships.components.map((component) => (
              <div
                key={component.signature}
                className="rounded-md border border-white/[0.055] bg-white/[0.025] p-2"
              >
                <p className="text-[11px] font-medium text-zinc-350">{component.suggestedName}</p>
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  {formatCount(component.occurrences)} occurrences ·{' '}
                  {Math.round(component.confidence * 100)}% confidence
                </p>
              </div>
            ))}
          </div>
        ) : (
          <EvidenceEmpty>No component candidate cites this element.</EvidenceEmpty>
        )}
      </EvidenceSection>

      <EvidenceSection icon={ImageIcon} title={`Assets · ${relationships.assets.length}`}>
        {relationships.assets.length > 0 ? (
          <div className="space-y-1.5">
            {relationships.assets.map((asset) => (
              <div
                key={asset.originalUrl}
                className="rounded-md border border-white/[0.055] bg-white/[0.025] p-2"
              >
                <p className="truncate text-[11px] text-zinc-400" title={asset.originalUrl}>
                  {asset.originalUrl}
                </p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                  {asset.localPath ?? 'Not captured'}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <EvidenceEmpty>No captured asset URL is referenced by this element.</EvidenceEmpty>
        )}
      </EvidenceSection>
    </div>
  );
}

function EvidenceSection({
  icon: Icon,
  title,
  children,
}: {
  readonly icon: typeof Box;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-zinc-500">
        <Icon className="size-3" /> {title}
      </h3>
      {children}
    </section>
  );
}

function DefinitionList({ entries }: { readonly entries: readonly (readonly [string, string])[] }) {
  return (
    <dl className="divide-y divide-white/[0.045] overflow-hidden rounded-md border border-white/[0.055] bg-white/[0.02]">
      {entries.map(([name, value]) => (
        <div key={name} className="grid grid-cols-[128px_minmax(0,1fr)] gap-2 px-2 py-1.5">
          <dt className="break-words font-mono text-[11px] leading-4 text-zinc-500">{name}</dt>
          <dd className="break-all font-mono text-[11px] leading-4 text-zinc-300">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function EvidenceEmpty({ children }: { readonly children: string }) {
  return <p className="text-[11px] leading-4 text-zinc-500">{children}</p>;
}
