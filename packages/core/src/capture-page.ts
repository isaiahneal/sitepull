import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  BaseStateEvidenceSchema,
  DocumentManifestSchema,
  ElementRecordSchema,
  ElementsManifestSchema,
  ScenarioStateEvidenceSchema,
  type BaseStateEvidence,
  type DocumentManifest,
  type ElementRecord,
  type NetworkEntry,
  type ReadinessState,
  type ScenarioStateEvidence,
  type ScenarioStep,
  type ScreenshotManifest,
  type Viewport,
} from '@sitepull/contracts';
import type { BrowserContext, Page, Request, Response } from 'playwright';

import { abortableDelay, throwIfAborted } from './async.js';
import { SitepullError } from './errors.js';
import {
  isNonRetryableHttpClientError,
  isRetryableHttpStatus,
  parseRetryAfterMs,
} from './page-retry.js';
import {
  isPngPixelCountWithinLimit,
  MAX_SCREENSHOT_DECODED_PIXELS,
  readPngIhdrDimensions,
} from './png.js';
import type { ResourceBodyReader } from './resource-budget.js';
import { sha256Hex } from './resources.js';

const MAX_DOM_NODES_INSPECTED = 100_000;
const MAX_LINKS_PER_PAGE = 20_000;
const MAX_META_ENTRIES_PER_PAGE = 2_000;
const MAX_CSS_RULES_INSPECTED = 50_000;
const MAX_CSS_VARIABLES = 5_000;
const MAX_CSS_VALUES_PER_VARIABLE = 20;
const MAX_BREAKPOINTS = 2_000;

const STYLE_PROPERTIES = [
  'display',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'width',
  'height',
  'max-width',
  'max-height',
  'min-width',
  'min-height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'gap',
  'row-gap',
  'column-gap',
  'flex',
  'flex-basis',
  'flex-direction',
  'flex-flow',
  'flex-grow',
  'flex-shrink',
  'flex-wrap',
  'grid',
  'grid-auto-columns',
  'grid-auto-flow',
  'grid-auto-rows',
  'grid-column',
  'grid-row',
  'grid-template-areas',
  'grid-template-columns',
  'grid-template-rows',
  'align-content',
  'align-items',
  'align-self',
  'justify-content',
  'justify-items',
  'justify-self',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-transform',
  'color',
  'background',
  'background-color',
  'background-image',
  'border',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'box-shadow',
  'opacity',
  'overflow',
  'overflow-x',
  'overflow-y',
  'transform',
  'transition',
  'animation',
  'backdrop-filter',
  'visibility',
  'object-fit',
] as const;

export interface CapturedResourcePayload {
  readonly originalUrl: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly contentType: string | null;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer | null;
  readonly referencedByPage: string;
  readonly failureReason?: string;
  /** Transient same-origin credentials for explicitly referenced source maps; never serialized. */
  readonly requestCredentials?: Readonly<{ cookie?: string; authorization?: string }>;
}

export interface CapturePageInput {
  /** Legacy/test seam; production supplies createContext for viewport isolation. */
  readonly context?: BrowserContext;
  readonly createContext?: () => Promise<BrowserContext>;
  readonly url: string;
  readonly route: string;
  readonly viewports: readonly Viewport[];
  readonly pageTimeoutMs: number;
  readonly readiness: ReadinessState;
  readonly waitForSelector: string | null;
  readonly scenario: readonly ScenarioStep[];
  readonly maxElements: number;
  readonly screenshotsDirectory: string;
  readonly screenshotRelativeDirectory: string;
  readonly statesDirectory: string;
  readonly stateRelativeDirectory: string;
  readonly resourceBudget: ResourceBodyReader;
  readonly beforeNavigate?: () => Promise<void>;
  readonly signal?: AbortSignal;
}

export interface RawPageLink {
  readonly href: string;
  readonly resolvedUrl: string | null;
  readonly text: string | null;
}

export interface CapturedPageData {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number | null;
  readonly contentType: string | null;
  readonly title: string;
  readonly renderedHtml: string;
  readonly document: DocumentManifest;
  readonly elements: readonly ElementRecord[];
  readonly elementsTruncated: boolean;
  readonly links: readonly RawPageLink[];
  readonly network: readonly NetworkEntry[];
  readonly screenshots: readonly ScreenshotManifest[];
  readonly baseStates: readonly BaseStateEvidence[];
  readonly scenarioStates: readonly ScenarioStateEvidence[];
  readonly cssVariables: Readonly<Record<string, readonly string[]>>;
  readonly breakpoints: readonly string[];
  readonly inaccessibleStylesheets: number;
  /** Browser-delivered bodies from this successful attempt, not yet committed globally. */
  readonly resources: readonly CapturedResourcePayload[];
  /** Structured warnings retained from asynchronous browser response processing. */
  readonly warnings: readonly SitepullError[];
  readonly durationMs: number;
}

interface BrowserSnapshot {
  renderedHtml: string;
  title: string;
  language: string | null;
  doctype: string | null;
  contentType: string;
  scrollWidth: number;
  scrollHeight: number;
  meta: Array<{ name?: string; property?: string; httpEquiv?: string; content: string }>;
  elements: Array<{
    tag: string;
    role: string | null;
    text: string | null;
    id: string | null;
    classes: string[];
    domPath: string;
    bounds: { x: number; y: number; width: number; height: number };
    styles: Record<string, string>;
    pseudoElements?: {
      before?: { content: string | null; styles: Record<string, string> };
      after?: { content: string | null; styles: Record<string, string> };
    };
    attributes?: Record<string, string>;
  }>;
  truncated: boolean;
  links: RawPageLink[];
  cssVariables: Record<string, string[]>;
  breakpoints: string[];
  inaccessibleStylesheets: number;
}

async function waitForNetworkQuiet(
  getOutstanding: () => number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + Math.min(timeoutMs, 8_000);
  let quietSince = getOutstanding() === 0 ? Date.now() : 0;
  while (Date.now() < deadline) {
    throwIfAborted(signal);
    if (getOutstanding() === 0) {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= 500) return;
    } else {
      quietSince = 0;
    }
    await abortableDelay(75, signal);
  }
}

async function stabilizePage(
  page: Page,
  getOutstanding: () => number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  await Promise.race([
    page.evaluate(async () => {
      if ('fonts' in document) await document.fonts.ready;
    }),
    abortableDelay(2_500, signal),
  ]).catch(() => undefined);
  await waitForNetworkQuiet(getOutstanding, timeoutMs, signal);

  let previousBottomHeight = -1;
  let stableBottomIterations = 0;
  const scrollDeadline = Date.now() + Math.min(timeoutMs, 8_000);
  for (
    let iteration = 0;
    iteration < 80 && stableBottomIterations < 2 && Date.now() < scrollDeadline;
    iteration += 1
  ) {
    throwIfAborted(signal);
    await page.evaluate(() => {
      window.scrollBy(0, Math.max(320, Math.floor(window.innerHeight * 0.78)));
    });
    await abortableDelay(140, signal);

    const metrics = await page.evaluate(() => ({
      height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
      y: window.scrollY,
      viewportHeight: window.innerHeight,
    }));
    const atBottom = metrics.y + metrics.viewportHeight >= metrics.height - 1;
    if (!atBottom) {
      stableBottomIterations = 0;
      continue;
    }

    await waitForNetworkQuiet(getOutstanding, Math.min(timeoutMs, 2_500), signal);
    const settledHeight = await page.evaluate(() =>
      Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
    );
    stableBottomIterations =
      settledHeight === previousBottomHeight ? stableBottomIterations + 1 : 0;
    previousBottomHeight = settledHeight;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitForNetworkQuiet(getOutstanding, 2_500, signal);
}

async function extractSnapshot(page: Page, maxElements: number): Promise<BrowserSnapshot> {
  return page.evaluate(
    ({
      max,
      styleProperties,
      MAX_DOM_NODES_INSPECTED,
      MAX_LINKS_PER_PAGE,
      MAX_META_ENTRIES_PER_PAGE,
      MAX_CSS_RULES_INSPECTED,
      MAX_CSS_VARIABLES,
      MAX_CSS_VALUES_PER_VARIABLE,
      MAX_BREAKPOINTS,
    }) => {
      const readStyles = (style: CSSStyleDeclaration): Record<string, string> => {
        const result: Record<string, string> = {};
        for (const property of styleProperties) {
          const value = style.getPropertyValue(property);
          if (value !== '') result[property] = value;
        }
        return result;
      };

      const domPath = (element: Element): string => {
        const segments: string[] = [];
        let current: Element | null = element;
        while (current !== null && current !== document.documentElement) {
          let segment = current.tagName.toLowerCase();
          if (current.id !== '') {
            segment += `#${CSS.escape(current.id)}`;
            segments.unshift(segment);
            break;
          }
          const parentElement: Element | null = current.parentElement;
          if (parentElement !== null) {
            const currentTagName = current.tagName;
            const peers = [...parentElement.children].filter(
              (child) => child.tagName === currentTagName,
            );
            if (peers.length > 1) segment += `:nth-of-type(${peers.indexOf(current) + 1})`;
          }
          segments.unshift(segment);
          current = parentElement;
        }
        return segments.join(' > ');
      };

      const pseudo = (element: Element, selector: '::before' | '::after') => {
        const style = getComputedStyle(element, selector);
        const content = style.content;
        const materiallyRelevant =
          (content !== 'none' && content !== 'normal' && content !== '""') ||
          style.backgroundImage !== 'none' ||
          style.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
          style.width !== 'auto' ||
          style.height !== 'auto';
        if (!materiallyRelevant) return undefined;
        return {
          content: content === 'none' || content === 'normal' ? null : content,
          styles: readStyles(style),
        };
      };

      const isVisible = (element: Element): element is HTMLElement | SVGElement => {
        if (!(element instanceof HTMLElement) && !(element instanceof SVGElement)) return false;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          Number.parseFloat(style.opacity || '1') > 0
        );
      };
      const selected: Array<HTMLElement | SVGElement> = [];
      let visibleCount = 0;
      let inspectedNodes = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      let candidate: Node | null = document.body;
      while (candidate !== null && inspectedNodes < MAX_DOM_NODES_INSPECTED) {
        inspectedNodes += 1;
        if (candidate instanceof Element && isVisible(candidate)) {
          visibleCount += 1;
          if (selected.length < max) selected.push(candidate);
          else break;
        }
        candidate = walker.nextNode();
      }
      const elements = selected.map((element) => {
        const rect = element.getBoundingClientRect();
        const before = pseudo(element, '::before');
        const after = pseudo(element, '::after');
        const text = (element instanceof HTMLElement ? element.innerText : element.textContent)
          ?.replace(/\s+/gu, ' ')
          .trim()
          .slice(0, 20_000);
        const attributes: Record<string, string> = {};
        for (const name of ['aria-label', 'alt', 'href', 'src', 'type', 'name']) {
          const value = element.getAttribute(name);
          if (value !== null) attributes[name] = value.slice(0, 20_000);
        }
        return {
          tag: element.tagName.toLowerCase(),
          role: (() => {
            const explicit = element.getAttribute('role');
            if (explicit !== null) return explicit;
            const roles: Record<string, string> = {
              A: 'link',
              ARTICLE: 'article',
              ASIDE: 'complementary',
              BUTTON: 'button',
              FOOTER: 'contentinfo',
              FORM: 'form',
              H1: 'heading',
              H2: 'heading',
              H3: 'heading',
              H4: 'heading',
              H5: 'heading',
              H6: 'heading',
              HEADER: 'banner',
              IMG: 'img',
              INPUT: 'textbox',
              MAIN: 'main',
              NAV: 'navigation',
              SECTION: 'region',
            };
            return roles[element.tagName] ?? null;
          })(),
          text: text === '' || text === undefined ? null : text,
          id: element.id === '' ? null : element.id,
          classes: [...element.classList].slice(0, 200),
          domPath: domPath(element),
          bounds: {
            x: rect.x + window.scrollX,
            y: rect.y + window.scrollY,
            width: rect.width,
            height: rect.height,
          },
          styles: readStyles(getComputedStyle(element)),
          ...(before !== undefined || after !== undefined
            ? {
                pseudoElements: {
                  ...(before === undefined ? {} : { before }),
                  ...(after === undefined ? {} : { after }),
                },
              }
            : {}),
          ...(Object.keys(attributes).length === 0 ? {} : { attributes }),
        };
      });

      const cssVariables = new Map<string, Set<string>>();
      const addVariable = (name: string, value: string): void => {
        const trimmed = value.trim().slice(0, 4_096);
        if (!name.startsWith('--') || trimmed === '') return;
        if (!cssVariables.has(name) && cssVariables.size >= MAX_CSS_VARIABLES) return;
        const values = cssVariables.get(name) ?? new Set<string>();
        if (values.size < MAX_CSS_VALUES_PER_VARIABLE) values.add(trimmed);
        cssVariables.set(name, values);
      };
      const rootStyle = getComputedStyle(document.documentElement);
      for (let index = 0; index < rootStyle.length; index += 1) {
        const name = rootStyle.item(index);
        if (name.startsWith('--')) addVariable(name, rootStyle.getPropertyValue(name));
      }
      const breakpoints = new Set<string>();
      let inaccessibleStylesheets = 0;
      let inspectedRules = 0;
      const inspectRules = (rules: CSSRuleList, depth = 0): void => {
        if (depth > 64 || inspectedRules >= MAX_CSS_RULES_INSPECTED) return;
        for (const rule of rules) {
          inspectedRules += 1;
          if (inspectedRules > MAX_CSS_RULES_INSPECTED) return;
          if (rule instanceof CSSMediaRule) {
            if (breakpoints.size < MAX_BREAKPOINTS)
              breakpoints.add(rule.conditionText.slice(0, 4_096));
            inspectRules(rule.cssRules, depth + 1);
          } else if (rule instanceof CSSStyleRule) {
            for (let index = 0; index < rule.style.length; index += 1) {
              const name = rule.style.item(index);
              if (name.startsWith('--')) addVariable(name, rule.style.getPropertyValue(name));
            }
          } else if ('cssRules' in rule) {
            try {
              inspectRules((rule as CSSGroupingRule).cssRules, depth + 1);
            } catch {
              // Some CSS rule types are intentionally opaque.
            }
          }
        }
      };
      for (const sheet of document.styleSheets) {
        try {
          inspectRules(sheet.cssRules);
        } catch {
          inaccessibleStylesheets += 1;
        }
      }

      const links = [...document.querySelectorAll('a')]
        .slice(0, MAX_LINKS_PER_PAGE)
        .map((anchor) => ({
          href: anchor.getAttribute('href') ?? '',
          resolvedUrl: anchor.href === '' ? null : anchor.href,
          text: anchor.textContent?.replace(/\s+/gu, ' ').trim().slice(0, 2_000) || null,
        }));
      const meta = [...document.querySelectorAll('meta')]
        .slice(0, MAX_META_ENTRIES_PER_PAGE)
        .map((entry) => {
          const property = entry.getAttribute('property');
          return {
            ...(entry.name === '' ? {} : { name: entry.name }),
            ...(property === null ? {} : { property }),
            ...(entry.httpEquiv === '' ? {} : { httpEquiv: entry.httpEquiv }),
            content: entry.content.slice(0, 100_000),
          };
        });

      return {
        renderedHtml: `${document.doctype === null ? '' : '<!DOCTYPE html>\n'}${document.documentElement.outerHTML}`,
        title: document.title,
        language: document.documentElement.lang || null,
        doctype: document.doctype?.name ?? null,
        contentType: document.contentType,
        scrollWidth: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth),
        scrollHeight: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
        meta,
        elements,
        truncated:
          visibleCount > max ||
          (inspectedNodes >= MAX_DOM_NODES_INSPECTED && walker.nextNode() !== null),
        links,
        cssVariables: Object.fromEntries(
          [...cssVariables].map(([name, values]) => [name, [...values].sort()]),
        ),
        breakpoints: [...breakpoints].sort(),
        inaccessibleStylesheets,
      };
    },
    {
      max: maxElements,
      styleProperties: [...STYLE_PROPERTIES],
      MAX_DOM_NODES_INSPECTED,
      MAX_LINKS_PER_PAGE,
      MAX_META_ENTRIES_PER_PAGE,
      MAX_CSS_RULES_INSPECTED,
      MAX_CSS_VARIABLES,
      MAX_CSS_VALUES_PER_VARIABLE,
      MAX_BREAKPOINTS,
    },
  );
}

async function fileByteSize(filePath: string): Promise<number> {
  return (await stat(filePath)).size;
}

async function validateCapturedScreenshot(filePath: string): Promise<void> {
  const dimensions = await readPngIhdrDimensions(filePath);
  if (dimensions === null) {
    throw new SitepullError({
      code: 'CRAWL_FAILED',
      message: 'The browser produced a malformed PNG screenshot.',
      stage: 'rendering',
    });
  }
  if (!isPngPixelCountWithinLimit(dimensions)) {
    throw new SitepullError({
      code: 'RESOURCE_TOO_LARGE',
      message: `The ${dimensions.width}×${dimensions.height} screenshot exceeds Sitepull's decoded-pixel safety limit.`,
      stage: 'rendering',
      details: {
        width: dimensions.width,
        height: dimensions.height,
        maximumPixels: MAX_SCREENSHOT_DECODED_PIXELS,
      },
    });
  }
}

async function fileSha256(filePath: string): Promise<string> {
  return sha256Hex(await readFile(filePath));
}

async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function assertFullPageScreenshotWithinLimit(
  snapshot: Pick<BrowserSnapshot, 'scrollWidth' | 'scrollHeight'>,
  viewport: Viewport,
): void {
  const width = Math.max(viewport.width, Math.ceil(snapshot.scrollWidth));
  const height = Math.max(viewport.height, Math.ceil(snapshot.scrollHeight));
  if (isPngPixelCountWithinLimit({ width, height })) return;
  throw new SitepullError({
    code: 'RESOURCE_TOO_LARGE',
    message: `The estimated ${width}×${height} full-page screenshot exceeds Sitepull's decoded-pixel safety limit.`,
    stage: 'rendering',
    retryable: false,
    details: { width, height, maximumPixels: MAX_SCREENSHOT_DECODED_PIXELS },
  });
}

function documentForSnapshot(
  snapshot: BrowserSnapshot,
  pageUrl: string,
  route: string,
  viewport: Viewport,
  capturedAt: string,
): DocumentManifest {
  return DocumentManifestSchema.parse({
    schemaVersion: 1,
    url: pageUrl,
    canonicalUrl: pageUrl,
    route,
    title: snapshot.title,
    language: snapshot.language,
    doctype: snapshot.doctype,
    contentType: snapshot.contentType,
    capturedAt,
    viewport,
    scrollWidth: Math.max(0, Math.round(snapshot.scrollWidth)),
    scrollHeight: Math.max(0, Math.round(snapshot.scrollHeight)),
    meta: snapshot.meta,
  });
}

async function runScenarioAction(
  page: Page,
  step: ScenarioStep,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  if (step.action === 'wait') {
    await abortableDelay(step.durationMs, signal);
    return;
  }
  if (step.action === 'press') {
    if (step.selector === undefined) await page.keyboard.press(step.key);
    else await page.locator(step.selector).first().press(step.key);
    return;
  }
  if (step.action === 'dismiss') {
    if (step.selector !== undefined) {
      const target = page.locator(step.selector).first();
      if ((await target.count()) > 0 && (await target.isVisible().catch(() => false))) {
        await target.click();
        return;
      }
    }
    await page.keyboard.press('Escape');
    return;
  }
  const target = page.locator(step.selector).first();
  if (step.action === 'click') await target.click();
  else if (step.action === 'hover') await target.hover();
  else await target.focus();
}

async function captureScenarioState(options: {
  page: Page;
  viewport: Viewport;
  step: ScenarioStep;
  stepIndex: number;
  route: string;
  maxElements: number;
  statesDirectory: string;
  stateRelativeDirectory: string;
  startedAt: number;
}): Promise<ScenarioStateEvidence> {
  const snapshot = await extractSnapshot(options.page, options.maxElements);
  const elements = snapshot.elements.map((element) => ElementRecordSchema.parse(element));
  const folderName = `${String(options.stepIndex + 1).padStart(2, '0')}-${options.step.name}`;
  const relativeBase = `${options.stateRelativeDirectory}/${options.viewport.name}/${folderName}`;
  const directory = path.join(options.statesDirectory, options.viewport.name, folderName);
  await mkdir(directory, { recursive: true });
  const screenshotFile = path.join(directory, 'screenshot.png');
  const renderedHtmlFile = path.join(directory, 'rendered.html');
  const documentFile = path.join(directory, 'document.json');
  const elementsFile = path.join(directory, 'elements.json');
  const capturedAt = new Date().toISOString();
  const pageUrl = options.page.url();
  const document = documentForSnapshot(
    snapshot,
    pageUrl,
    options.route,
    options.viewport,
    capturedAt,
  );
  const elementsManifest = ElementsManifestSchema.parse({
    schemaVersion: 1,
    pageUrl,
    capturedAt,
    viewport: options.viewport,
    elementCount: elements.length,
    truncated: snapshot.truncated,
    maxElements: options.maxElements,
    elements,
  });

  assertFullPageScreenshotWithinLimit(snapshot, options.viewport);
  await options.page.screenshot({
    path: screenshotFile,
    fullPage: true,
    type: 'png',
    animations: 'disabled',
  });
  await validateCapturedScreenshot(screenshotFile);
  await Promise.all([
    writeFile(renderedHtmlFile, snapshot.renderedHtml, 'utf8'),
    writeJsonFile(documentFile, document),
    writeJsonFile(elementsFile, elementsManifest),
  ]);
  return ScenarioStateEvidenceSchema.parse({
    kind: 'scenario',
    stepIndex: options.stepIndex,
    stepName: options.step.name,
    action: options.step.action,
    viewport: options.viewport,
    capturedAt,
    url: pageUrl,
    screenshotPath: `${relativeBase}/screenshot.png`,
    screenshotByteSize: await fileByteSize(screenshotFile),
    screenshotSha256: await fileSha256(screenshotFile),
    renderedHtmlPath: `${relativeBase}/rendered.html`,
    documentPath: `${relativeBase}/document.json`,
    elementsPath: `${relativeBase}/elements.json`,
    durationMs: Date.now() - options.startedAt,
  });
}

async function captureBaseState(options: {
  snapshot: BrowserSnapshot;
  pageUrl: string;
  viewport: Viewport;
  route: string;
  maxElements: number;
  statesDirectory: string;
  stateRelativeDirectory: string;
  screenshotFile: string;
  screenshotRelativePath: string;
  startedAt: number;
}): Promise<BaseStateEvidence> {
  const elements = options.snapshot.elements.map((element) => ElementRecordSchema.parse(element));
  const relativeBase = `${options.stateRelativeDirectory}/${options.viewport.name}/base`;
  const directory = path.join(options.statesDirectory, options.viewport.name, 'base');
  await mkdir(directory, { recursive: true });
  const renderedHtmlFile = path.join(directory, 'rendered.html');
  const documentFile = path.join(directory, 'document.json');
  const elementsFile = path.join(directory, 'elements.json');
  const capturedAt = new Date().toISOString();
  const document = documentForSnapshot(
    options.snapshot,
    options.pageUrl,
    options.route,
    options.viewport,
    capturedAt,
  );
  const elementsManifest = ElementsManifestSchema.parse({
    schemaVersion: 1,
    pageUrl: options.pageUrl,
    capturedAt,
    viewport: options.viewport,
    elementCount: elements.length,
    truncated: options.snapshot.truncated,
    maxElements: options.maxElements,
    elements,
  });
  await Promise.all([
    writeFile(renderedHtmlFile, options.snapshot.renderedHtml, 'utf8'),
    writeJsonFile(documentFile, document),
    writeJsonFile(elementsFile, elementsManifest),
  ]);
  return BaseStateEvidenceSchema.parse({
    kind: 'base',
    viewport: options.viewport,
    capturedAt,
    url: options.pageUrl,
    screenshotPath: options.screenshotRelativePath,
    screenshotByteSize: await fileByteSize(options.screenshotFile),
    screenshotSha256: await fileSha256(options.screenshotFile),
    renderedHtmlPath: `${relativeBase}/rendered.html`,
    documentPath: `${relativeBase}/document.json`,
    elementsPath: `${relativeBase}/elements.json`,
    durationMs: Date.now() - options.startedAt,
  });
}

async function capturePageAtViewport(
  input: CapturePageInput & { readonly context: BrowserContext },
): Promise<CapturedPageData> {
  const startedAt = Date.now();
  throwIfAborted(input.signal);
  const firstViewport = input.viewports[0];
  if (firstViewport === undefined) {
    throw new SitepullError({
      code: 'CRAWL_FAILED',
      message: 'At least one viewport is required.',
    });
  }
  const page = await input.context.newPage();
  await page.setViewportSize({ width: firstViewport.width, height: firstViewport.height });

  const requestStarted = new Map<Request, number>();
  const networkEntries: NetworkEntry[] = [];
  const resourcesToCommit: CapturedResourcePayload[] = [];
  const responseWarnings: SitepullError[] = [];
  const responseTasks = new Set<Promise<void>>();
  let outstandingRequests = 0;

  const onRequest = (request: Request): void => {
    outstandingRequests += 1;
    requestStarted.set(request, Date.now());
  };
  const completeRequest = (_request: Request): void => {
    outstandingRequests = Math.max(0, outstandingRequests - 1);
  };
  const onRequestFailed = (request: Request): void => {
    completeRequest(request);
    const started = requestStarted.get(request) ?? Date.now();
    const failure = request.failure();
    networkEntries.push({
      url: request.url(),
      method: request.method(),
      kind: 'other',
      status: null,
      contentType: null,
      byteSize: null,
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      failed: true,
      failureText: failure?.errorText ?? 'Request failed',
    });
  };
  const onResponse = (response: Response): void => {
    const task = (async () => {
      const request = response.request();
      const requestHeaders = await request.allHeaders();
      const headers = await response.allHeaders();
      const contentType = headers['content-type']?.split(';')[0]?.trim() ?? null;
      const declaredLength = Number.parseInt(headers['content-length'] ?? '', 10);
      const retryableMainDocument =
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        isRetryableHttpStatus(response.status());
      let body: Buffer | null = null;
      let failureReason: string | undefined;
      if (retryableMainDocument) {
        failureReason = `Retryable main document response HTTP ${response.status()} is recorded as attempt evidence.`;
      } else {
        const bodyResult = await input.resourceBudget.read({
          declaredBytes:
            Number.isSafeInteger(declaredLength) && declaredLength >= 0 ? declaredLength : null,
          read: () => response.body(),
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
        body = bodyResult.body;
        failureReason = bodyResult.failureReason;
      }
      const started = requestStarted.get(request) ?? Date.now();
      networkEntries.push({
        url: response.url(),
        method: request.method(),
        kind: 'other',
        status: response.status(),
        contentType,
        byteSize: body?.byteLength ?? (Number.isFinite(declaredLength) ? declaredLength : null),
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        failed: !response.ok() && response.status() >= 400,
        failureText: response.ok() || response.status() < 400 ? null : `HTTP ${response.status()}`,
      });
      if (!retryableMainDocument) {
        resourcesToCommit.push({
          originalUrl: request.url(),
          finalUrl: response.url(),
          status: response.status(),
          contentType,
          headers,
          body,
          referencedByPage: input.url,
          ...(requestHeaders.cookie === undefined && requestHeaders.authorization === undefined
            ? {}
            : {
                requestCredentials: {
                  ...(requestHeaders.cookie === undefined ? {} : { cookie: requestHeaders.cookie }),
                  ...(requestHeaders.authorization === undefined
                    ? {}
                    : { authorization: requestHeaders.authorization }),
                },
              }),
          ...(failureReason === undefined ? {} : { failureReason }),
        });
      }
    })();
    responseTasks.add(task);
    void task.then(
      () => responseTasks.delete(task),
      (error: unknown) => {
        responseTasks.delete(task);
        const message = error instanceof Error ? error.message : String(error);
        responseWarnings.push(
          new SitepullError({
            code: 'CRAWL_FAILED',
            message: `A browser response could not be fully recorded: ${message}`,
            stage: 'capturing-assets',
            retryable: false,
            details: { url: response.url() },
            cause: error,
          }),
        );
      },
    );
  };

  const drainResponseTasks = async (): Promise<void> => {
    while (responseTasks.size > 0) {
      await Promise.allSettled([...responseTasks]);
    }
  };

  page.on('request', onRequest);
  page.on('requestfinished', completeRequest);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);

  let browserPhase: 'navigation' | 'capture' = 'navigation';
  try {
    await input.beforeNavigate?.();
    const navigation = await page.goto(input.url, {
      waitUntil: input.readiness,
      timeout: input.pageTimeoutMs,
    });
    browserPhase = 'capture';
    if (navigation === null) {
      throw new SitepullError({
        code: 'NO_HTML_DOCUMENT',
        message: `No HTML document was returned for ${input.url}.`,
        stage: 'rendering',
      });
    }
    const navigationHeaders = await navigation.allHeaders();
    const navigationType = navigationHeaders['content-type'] ?? '';
    const navigationStatus = navigation.status();
    const proxyErrorCode = navigationHeaders['x-sitepull-proxy-error'];
    if (
      navigationStatus === 502 &&
      navigationHeaders['x-sitepull-proxy'] === 'network-policy' &&
      proxyErrorCode !== undefined
    ) {
      throw new SitepullError({
        code: 'CRAWL_FAILED',
        message: `Sitepull's upstream proxy could not reach ${input.url}.`,
        stage: 'rendering',
        retryable: false,
        details: {
          status: navigationStatus,
          proxyErrorCode,
          networkPolicyProxyError: true,
        },
      });
    }
    if (isRetryableHttpStatus(navigationStatus)) {
      const retryAfter = navigationHeaders['retry-after'];
      const retryAfterMs = parseRetryAfterMs(retryAfter);
      throw new SitepullError({
        code: 'HTTP_RETRYABLE_STATUS',
        message: `The site returned retryable HTTP ${navigationStatus} for ${input.url}.`,
        stage: 'rendering',
        retryable: true,
        details: {
          status: navigationStatus,
          ...(retryAfter === undefined ? {} : { retryAfter }),
          ...(retryAfterMs === null ? {} : { retryAfterMs }),
        },
      });
    }
    if (navigationStatus === 403) {
      throw new SitepullError({
        code: 'HTTP_FORBIDDEN',
        message: `The site returned HTTP 403 for ${input.url}.`,
        stage: 'rendering',
        retryable: false,
        details: {
          status: navigationStatus,
          statusText: navigation.statusText(),
          url: input.url,
          finalUrl: navigation.url(),
        },
      });
    }
    if (isNonRetryableHttpClientError(navigationStatus)) {
      const statusText = navigation.statusText().trim();
      throw new SitepullError({
        code: 'HTTP_CLIENT_ERROR',
        message: `The site returned HTTP ${navigationStatus}${statusText === '' ? '' : ` ${statusText}`} for ${input.url}.`,
        stage: 'rendering',
        retryable: false,
        details: {
          status: navigationStatus,
          statusText,
          url: input.url,
          finalUrl: navigation.url(),
        },
      });
    }
    if (!navigationType.toLowerCase().includes('text/html')) {
      throw new SitepullError({
        code: 'NO_HTML_DOCUMENT',
        message: `The URL returned ${navigationType || 'a non-HTML response'}.`,
        stage: 'rendering',
        details: { status: navigationStatus, contentType: navigationType },
      });
    }

    if (input.waitForSelector !== null) {
      await page.locator(input.waitForSelector).first().waitFor({
        state: 'visible',
        timeout: input.pageTimeoutMs,
      });
    }
    await stabilizePage(page, () => outstandingRequests, input.pageTimeoutMs, input.signal);
    const snapshot = await extractSnapshot(page, input.maxElements);
    const parsedElements = snapshot.elements.map((element) => ElementRecordSchema.parse(element));

    await mkdir(input.screenshotsDirectory, { recursive: true });
    const screenshots: ScreenshotManifest[] = [];
    const baseStates: BaseStateEvidence[] = [];
    for (const viewport of input.viewports) {
      throwIfAborted(input.signal);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await abortableDelay(180, input.signal);
      const viewportName = `${viewport.name}.png`;
      const fullName = `${viewport.name}-full.png`;
      const viewportPath = path.join(input.screenshotsDirectory, viewportName);
      const fullPath = path.join(input.screenshotsDirectory, fullName);
      await page.screenshot({
        path: viewportPath,
        fullPage: false,
        type: 'png',
        animations: 'disabled',
      });
      await validateCapturedScreenshot(viewportPath);
      assertFullPageScreenshotWithinLimit(snapshot, viewport);
      await page.screenshot({
        path: fullPath,
        fullPage: true,
        type: 'png',
        animations: 'disabled',
      });
      await validateCapturedScreenshot(fullPath);
      screenshots.push({
        viewport,
        viewportPath: `${input.screenshotRelativeDirectory}/${viewportName}`,
        fullPagePath: `${input.screenshotRelativeDirectory}/${fullName}`,
        viewportByteSize: await fileByteSize(viewportPath),
        fullPageByteSize: await fileByteSize(fullPath),
        viewportSha256: await fileSha256(viewportPath),
        fullPageSha256: await fileSha256(fullPath),
      });
      baseStates.push(
        await captureBaseState({
          snapshot,
          pageUrl: page.url(),
          viewport,
          route: input.route,
          maxElements: input.maxElements,
          statesDirectory: input.statesDirectory,
          stateRelativeDirectory: input.stateRelativeDirectory,
          screenshotFile: fullPath,
          screenshotRelativePath: `${input.screenshotRelativeDirectory}/${fullName}`,
          startedAt,
        }),
      );
    }

    const scenarioStates: ScenarioStateEvidence[] = [];
    for (const [stepIndex, step] of input.scenario.entries()) {
      const stepStartedAt = Date.now();
      try {
        await runScenarioAction(page, step, input.signal);
        await waitForNetworkQuiet(
          () => outstandingRequests,
          Math.min(input.pageTimeoutMs, 2_500),
          input.signal,
        );
        scenarioStates.push(
          await captureScenarioState({
            page,
            viewport: firstViewport,
            step,
            stepIndex,
            route: input.route,
            maxElements: input.maxElements,
            statesDirectory: input.statesDirectory,
            stateRelativeDirectory: input.stateRelativeDirectory,
            startedAt: stepStartedAt,
          }),
        );
      } catch (error) {
        if (error instanceof SitepullError) throw error;
        throw new SitepullError({
          code: 'CRAWL_FAILED',
          message: `Scenario step "${step.name}" (${step.action}) failed for ${firstViewport.name}.`,
          stage: 'rendering',
          retryable: false,
          details: {
            stepIndex,
            stepName: step.name,
            action: step.action,
            viewport: firstViewport.name,
          },
          cause: error,
        });
      }
    }
    page.off('response', onResponse);
    await drainResponseTasks();
    throwIfAborted(input.signal);

    return {
      url: input.url,
      finalUrl: page.url(),
      status: navigationStatus,
      contentType: navigationType,
      title: snapshot.title,
      renderedHtml: snapshot.renderedHtml,
      document: documentForSnapshot(
        snapshot,
        page.url(),
        input.route,
        firstViewport,
        new Date().toISOString(),
      ),
      elements: parsedElements,
      elementsTruncated: snapshot.truncated,
      links: snapshot.links,
      network: networkEntries,
      screenshots,
      baseStates,
      scenarioStates,
      cssVariables: snapshot.cssVariables,
      breakpoints: snapshot.breakpoints,
      inaccessibleStylesheets: snapshot.inaccessibleStylesheets,
      resources: resourcesToCommit,
      warnings: responseWarnings,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    if (error instanceof SitepullError) throw error;
    if (input.signal?.aborted === true) {
      throw new SitepullError({
        code: 'CAPTURE_CANCELLED',
        message: 'The capture was cancelled.',
        cause: error,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|could not resolve host/iu.test(message)) {
      throw new SitepullError({
        code: 'DNS_FAILED',
        message: `Could not resolve host ${new URL(input.url).hostname}.`,
        stage: 'rendering',
        retryable: true,
        details: { browserPhase },
        cause: error,
      });
    }
    if (/ERR_CERT|certificate|TLS|SSL/iu.test(message)) {
      throw new SitepullError({
        code: 'TLS_FAILED',
        message: `TLS connection failed for ${new URL(input.url).hostname}.`,
        stage: 'rendering',
        retryable: true,
        details: { browserPhase },
        cause: error,
      });
    }
    if (/timeout/iu.test(message)) {
      throw new SitepullError({
        code: 'NAVIGATION_TIMEOUT',
        message: `Navigation timed out after ${input.pageTimeoutMs} ms for ${input.url}.`,
        stage: 'rendering',
        retryable: true,
        details: { browserPhase },
        cause: error,
      });
    }
    throw new SitepullError({
      code: 'CRAWL_FAILED',
      message: `Could not capture ${input.url}: ${message}`,
      stage: 'crawling-pages',
      retryable: true,
      details: { browserPhase },
      cause: error,
    });
  } finally {
    page.removeAllListeners();
    await page.close().catch(() => undefined);
    await drainResponseTasks();
  }
}

/**
 * Captures each viewport in a newly-created Page. A BrowserContext remains bound to
 * its isolated crawl worker/proxy, while DOM, JavaScript globals, navigation, and
 * scenario state cannot leak from one viewport page into the next.
 */
export async function capturePage(input: CapturePageInput): Promise<CapturedPageData> {
  const startedAt = Date.now();
  const captures: CapturedPageData[] = [];
  for (const viewport of input.viewports) {
    throwIfAborted(input.signal);
    const createdContext =
      input.createContext === undefined ? undefined : await input.createContext();
    const context = createdContext ?? input.context;
    if (context === undefined) {
      throw new SitepullError({
        code: 'INTERNAL_ERROR',
        message: 'A browser context factory was unavailable for viewport capture.',
        stage: 'launching-browser',
      });
    }
    try {
      captures.push(
        await capturePageAtViewport({
          ...input,
          context,
          viewports: [viewport],
        }),
      );
    } finally {
      if (createdContext !== undefined) await createdContext.close().catch(() => undefined);
    }
  }
  const primary = captures[0];
  if (primary === undefined) {
    throw new SitepullError({
      code: 'CRAWL_FAILED',
      message: 'At least one viewport is required.',
      stage: 'rendering',
    });
  }
  return {
    ...primary,
    network: captures.flatMap((capture) => capture.network),
    screenshots: captures.flatMap((capture) => capture.screenshots),
    baseStates: captures.flatMap((capture) => capture.baseStates),
    scenarioStates: captures.flatMap((capture) => capture.scenarioStates),
    resources: captures.flatMap((capture) => capture.resources),
    warnings: captures.flatMap((capture) => capture.warnings),
    durationMs: Date.now() - startedAt,
  };
}
