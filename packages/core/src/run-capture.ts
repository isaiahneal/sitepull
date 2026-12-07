import { constants } from 'node:fs';
import { access, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  AssetManifestSchema,
  CaptureEventSchema,
  CaptureManifestSchema,
  CrawlConfigSchema,
  ElementsManifestSchema,
  LinksManifestSchema,
  NetworkManifestSchema,
  PageManifestSchema,
  ScenarioStatesManifestSchema,
  SITEPULL_VERSION,
  SitepullMetadataSchema,
  type CaptureEvent,
  type CaptureManifest,
  type CaptureResultSummary,
  type CaptureStage,
  type CrawlConfigInput,
  type JsonValue,
  type PageLink,
  type PageManifest,
  type ProxyPoolRequest,
  type ResourceKind as ContractResourceKind,
  type SkippedUrl,
} from '@sitepull/contracts';
import type { Browser, BrowserContext, BrowserType } from 'playwright';

import { generateAiContext, generatedCaptureReadme } from './ai-context.js';
import { analyzeSiteDesign, designSystemMarkdown, type AnalyzablePage } from './analyze.js';
import { abortableDelay, mapWithConcurrency, throwIfAborted } from './async.js';
import {
  installUntrustedPageNetworkGuards,
  untrustedBrowserLaunchOptions,
} from './browser-network-policy.js';
import { capturePage, type CapturedResourcePayload } from './capture-page.js';
import {
  parseRobotsTxt,
  parseSitemapXml,
  routePolicySkipReason,
  type RobotsPolicy,
} from './crawl-policy.js';
import { asSitepullError, SitepullError } from './errors.js';
import { selectExportFiles } from './export.js';
import { createJsonLinesLogger, type SitepullLogger } from './logger.js';
import { createNetworkPolicyProxy, type NetworkPolicyProxy } from './network-proxy.js';
import {
  assertNetworkUrlAllowed,
  cancelResponseBody,
  fetchValidatedResource,
  readBoundedResponseBody,
} from './network-policy.js';
import { captureWithPageRetries } from './page-retry.js';
import { ProjectWriter } from './project.js';
import { ResourceCaptureBudget } from './resource-budget.js';
import { ResourceStore } from './resource-store.js';
import { classifyResource, type ResourceKind } from './resources.js';
import { createOutboundRouter, type OutboundRouter } from './upstream-proxy.js';
import {
  canonicalizeUrl,
  evaluateDiscoveredUrl,
  isAllowedByOrigin,
  type UrlSkipReason,
} from './url.js';
import { routeSlug } from './paths.js';

export interface RunCaptureInput {
  readonly url: string;
  readonly outputDirectory: string;
  readonly config?: CrawlConfigInput;
  /** Permit HTTPS-to-HTTP fallback only when the caller inferred the scheme. */
  readonly allowHttpFallback?: boolean;
}

export interface RunCaptureOptions {
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: CaptureEvent) => void;
  /** Intended for deterministic loopback fixtures; desktop and CLI leave this false. */
  readonly allowPrivateHosts?: boolean;
  /** Use a distro-managed Chromium build instead of Playwright's bundled binary. */
  readonly chromiumExecutablePath?: string;
  /** Optional authenticated HTTP(S) upstream proxies used by every outbound connection. */
  readonly proxyPool?: ProxyPoolRequest;
}

export interface CaptureRunResult {
  readonly outputDirectory: string;
  readonly summary: CaptureResultSummary;
  readonly manifest: CaptureManifest;
}

interface QueueEntry {
  readonly url: string;
  readonly depth: number;
}

type CrawlAdmissionDecision =
  | ReturnType<typeof evaluateDiscoveredUrl>
  | {
      readonly accepted: false;
      readonly href: string;
      readonly reason: 'include-filter' | 'exclude-filter' | 'robots-disallowed';
    };

const INTERNAL_TO_CONTRACT_KIND: Readonly<Record<ResourceKind, ContractResourceKind>> = {
  html: 'html',
  css: 'css',
  javascript: 'javascript',
  image: 'image',
  svg: 'svg',
  font: 'font',
  json: 'json',
  manifest: 'manifest',
  icon: 'icon',
  media: 'other',
  document: 'other',
  other: 'other',
};

async function browserType(engine: 'webkit' | 'chromium' | 'firefox'): Promise<BrowserType> {
  const { webkit, chromium, firefox } = await import('playwright');
  return engine === 'webkit' ? webkit : engine === 'chromium' ? chromium : firefox;
}

function routePath(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

function jsonContext(
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, JsonValue>> {
  return JSON.parse(JSON.stringify(value)) as Readonly<Record<string, JsonValue>>;
}

function httpUrlOrNull(value: string | null): string | null {
  if (value === null) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function mapSkipReason(
  reason: UrlSkipReason | 'include-filter' | 'exclude-filter' | 'robots-disallowed',
): SkippedUrl['reason'] {
  if (reason === 'query-variant-limit') return 'query-variant-limit';
  if (reason === 'url-limit') return 'page-limit';
  return reason;
}

const MAX_ROBOTS_BYTES = 1024 * 1024;
const MAX_SITEMAP_BYTES = 5 * 1024 * 1024;
const MAX_SITEMAP_DOCUMENTS = 10;

async function fetchCrawlControlText(options: {
  url: string;
  maxBytes: number;
  allowPrivateHosts: boolean;
  timeoutMs: number;
  connectionFactory: OutboundRouter['open'];
  userAgent: string | null;
  signal?: AbortSignal;
}): Promise<{ readonly finalUrl: string; readonly status: number; readonly text: string }> {
  const opened = await fetchValidatedResource(options.url, {
    allowPrivateHosts: options.allowPrivateHosts,
    timeoutMs: options.timeoutMs,
    connectionFactory: options.connectionFactory,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    headersForUrl: () => ({
      'user-agent': options.userAgent ?? `Sitepull/${SITEPULL_VERSION}`,
      accept: 'text/plain, application/xml, text/xml;q=0.9, */*;q=0.1',
    }),
  });
  try {
    const body = await readBoundedResponseBody(opened.response, options.maxBytes, options.signal);
    return {
      finalUrl: opened.finalUrl,
      status: opened.response.status,
      text: body.toString('utf8'),
    };
  } finally {
    await cancelResponseBody(opened.response);
  }
}

function serializeError(error: SitepullError): ReturnType<SitepullError['toJSON']> {
  return error.toJSON();
}

async function launchBrowser(
  engine: 'webkit' | 'chromium' | 'firefox',
  headed: boolean,
  chromiumExecutablePath?: string,
): Promise<Browser> {
  let executablePath: string | undefined;
  if (chromiumExecutablePath !== undefined) {
    if (engine !== 'chromium') {
      throw new SitepullError({
        code: 'BROWSER_NOT_INSTALLED',
        message: 'A system Chromium executable can only be used with the chromium engine.',
        stage: 'launching-browser',
      });
    }
    if (!path.isAbsolute(chromiumExecutablePath)) {
      throw new SitepullError({
        code: 'BROWSER_NOT_INSTALLED',
        message: 'The configured system Chromium path must be absolute.',
        stage: 'launching-browser',
      });
    }
    try {
      executablePath = await realpath(chromiumExecutablePath);
      const executableStats = await stat(executablePath);
      if (!executableStats.isFile()) throw new Error('not a regular file');
      await access(executablePath, constants.X_OK);
    } catch (error) {
      throw new SitepullError({
        code: 'BROWSER_NOT_INSTALLED',
        message: `System Chromium is not an executable file: ${chromiumExecutablePath}`,
        stage: 'launching-browser',
        retryable: false,
        cause: error,
      });
    }
  }

  try {
    return await (
      await browserType(engine)
    ).launch({
      ...untrustedBrowserLaunchOptions(engine, headed, {
        systemChromium: executablePath !== undefined,
      }),
      ...(executablePath === undefined ? {} : { executablePath }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      executablePath === undefined &&
      /executable.*doesn.*exist|browser.*not.*installed|playwright install/iu.test(message)
    ) {
      throw new SitepullError({
        code: 'BROWSER_NOT_INSTALLED',
        message: `Playwright ${engine} is not installed. Run: pnpm exec playwright install ${engine}`,
        stage: 'launching-browser',
        retryable: true,
        cause: error,
      });
    }
    throw new SitepullError({
      code: 'CRAWL_FAILED',
      message:
        executablePath === undefined
          ? `Could not launch Playwright ${engine}: ${message}`
          : `Could not launch system Chromium at ${executablePath}: ${message}`,
      stage: 'launching-browser',
      retryable: true,
      cause: error,
    });
  }
}

async function createContexts(options: {
  browser: Browser;
  sourceUrl: string;
  sameOriginOnly: boolean;
  includeSubdomains: boolean;
  pageTimeoutMs: number;
  proxyServers: readonly string[];
  userAgent: string | null;
  engine: 'webkit' | 'chromium' | 'firefox';
}): Promise<BrowserContext[]> {
  const contexts: BrowserContext[] = [];
  try {
    for (const proxyServer of options.proxyServers) {
      const context = await options.browser.newContext({
        acceptDownloads: false,
        ignoreHTTPSErrors: false,
        serviceWorkers: 'block',
        proxy: { server: proxyServer },
        ...(options.userAgent === null ? {} : { userAgent: options.userAgent }),
      });
      try {
        await installUntrustedPageNetworkGuards(context, options.engine);
        context.setDefaultTimeout(options.pageTimeoutMs);
        await context.route('**/*', async (route) => {
          const request = route.request();
          try {
            if (
              options.sameOriginOnly &&
              request.isNavigationRequest() &&
              request.frame().parentFrame() === null &&
              !isAllowedByOrigin(request.url(), {
                originUrl: options.sourceUrl,
                includeSubdomains: options.includeSubdomains,
              })
            ) {
              await route.abort('blockedbyclient');
              return;
            }
            await route.continue();
          } catch {
            await route.abort('blockedbyclient');
          }
        });
        contexts.push(context);
      } catch (error) {
        await context.close().catch(() => undefined);
        throw error;
      }
    }
    return contexts;
  } catch (error) {
    await Promise.all(contexts.map((context) => context.close().catch(() => undefined)));
    throw error;
  }
}

async function closeNetworkPolicyProxies(proxies: readonly NetworkPolicyProxy[]): Promise<void> {
  const results = await Promise.allSettled(proxies.map((proxy) => proxy.close()));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

async function createIsolatedNetworkPolicyProxies(options: {
  count: number;
  allowPrivateHosts: boolean;
  connectTimeoutMs: number;
  outboundRouter: OutboundRouter;
}): Promise<NetworkPolicyProxy[]> {
  const proxies: NetworkPolicyProxy[] = [];
  try {
    for (let index = 0; index < options.count; index += 1) {
      proxies.push(
        await createNetworkPolicyProxy({
          allowPrivateHosts: options.allowPrivateHosts,
          connectTimeoutMs: options.connectTimeoutMs,
          outboundRouter: options.outboundRouter,
        }),
      );
    }
    return proxies;
  } catch (error) {
    await closeNetworkPolicyProxies(proxies).catch(() => undefined);
    throw error;
  }
}

function isHttpFallbackCandidate(error: unknown): boolean {
  if (
    error instanceof SitepullError &&
    (error.code === 'UPSTREAM_PROXY_INVALID' ||
      error.code === 'UPSTREAM_PROXY_AUTH_REQUIRED' ||
      error.code === 'UPSTREAM_PROXY_TLS_FAILED' ||
      error.code === 'UPSTREAM_PROXY_CONNECT_FAILED')
  ) {
    return false;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/blockedbyclient|ERR_BLOCKED_BY_CLIENT|PRIVATE_NETWORK_BLOCKED/iu.test(message)) return false;
  return /certificate|connection|ERR_CERT|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_SSL|ENOTFOUND|SSL|timeout|TLS/iu.test(
    message,
  );
}

function shouldUseCorrelatedUpstreamError(error: unknown): boolean {
  if (!(error instanceof SitepullError)) return false;
  if (error.details?.browserPhase === 'navigation') return true;

  return (
    error.code === 'CRAWL_FAILED' &&
    error.details?.networkPolicyProxyError === true &&
    error.details.status === 502 &&
    typeof error.details.proxyErrorCode === 'string'
  );
}

async function resolveInferredStartUrl(options: {
  browser: Browser;
  httpsUrl: string;
  includeSubdomains: boolean;
  allowPrivateHosts: boolean;
  pageTimeoutMs: number;
  proxyServer: string;
  userAgent: string | null;
  engine: 'webkit' | 'chromium' | 'firefox';
  signal?: AbortSignal;
  upstreamErrorFor: (target: string, sinceMs: number) => SitepullError | undefined;
  onFallback: (error: unknown, httpUrl: string) => Promise<void>;
}): Promise<string> {
  const candidates = [
    options.httpsUrl,
    canonicalizeUrl(new URL(options.httpsUrl).href.replace(/^https:/u, 'http:')),
  ];
  let httpsError: unknown;

  for (const [index, candidate] of candidates.entries()) {
    throwIfAborted(options.signal);
    await assertNetworkUrlAllowed(candidate, options.allowPrivateHosts);
    if (index === 1) await options.onFallback(httpsError, candidate);
    const [context] = await createContexts({
      browser: options.browser,
      sourceUrl: candidate,
      sameOriginOnly: false,
      includeSubdomains: options.includeSubdomains,
      pageTimeoutMs: options.pageTimeoutMs,
      proxyServers: [options.proxyServer],
      userAgent: options.userAgent,
      engine: options.engine,
    });
    if (context === undefined) {
      throw new SitepullError({
        code: 'INTERNAL_ERROR',
        message: 'Browser context pool was unavailable while resolving the start URL.',
      });
    }
    const page = await context.newPage();
    const attemptStartedAt = Date.now();
    try {
      await page.goto(candidate, {
        waitUntil: 'commit',
        timeout: options.pageTimeoutMs,
      });
      return canonicalizeUrl(page.url());
    } catch (error) {
      const upstreamError = options.upstreamErrorFor(candidate, attemptStartedAt);
      if (upstreamError !== undefined) throw upstreamError;
      if (index === 0 && isHttpFallbackCandidate(error)) {
        httpsError = error;
        continue;
      }
      throw error;
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  throw httpsError;
}

export async function runCapture(
  input: RunCaptureInput,
  options: RunCaptureOptions = {},
): Promise<CaptureRunResult> {
  const startedAt = new Date();
  let sequence = 0;
  let writer: ProjectWriter | undefined;
  let logger: SitepullLogger | undefined;
  let browser: Browser | undefined;
  let outboundRouter: OutboundRouter | undefined;
  let inferredNetworkProxy: NetworkPolicyProxy | undefined;
  let contextNetworkProxies: NetworkPolicyProxy[] = [];
  let contexts: BrowserContext[] = [];
  let completedPages = 0;
  let elementCount = 0;
  let discoveredPages = 0;
  let resourceStore: ResourceStore | undefined;

  const counters = () => ({
    discoveredPages,
    completedPages,
    assets: resourceStore?.count ?? 0,
    elements: elementCount,
    bytesCaptured: resourceStore?.totalUniqueBytes ?? 0,
  });
  const emit = (event: CaptureEvent): void => {
    try {
      options.onEvent?.(CaptureEventSchema.parse(event));
    } catch {
      // A UI/progress subscriber cannot invalidate a capture job.
    }
  };
  const emitProgress = (
    stage: CaptureStage,
    state: 'started' | 'progress' | 'completed',
    message: string,
    currentUrl: string | null = null,
    determinate: { completed: number; total: number } | null = null,
  ): void => {
    if (writer === undefined) return;
    emit({
      type: 'progress',
      captureId: writer.captureId,
      sequence: sequence++,
      timestamp: new Date().toISOString(),
      stage,
      state,
      message,
      currentUrl,
      elapsedMs: Date.now() - startedAt.getTime(),
      counters: counters(),
      determinate,
    });
  };
  const log = async (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    stage: CaptureStage | null,
    context?: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    const safeContext = context === undefined ? undefined : jsonContext(context);
    await logger?.log({
      level,
      stage,
      message,
      ...(safeContext === undefined ? {} : { context: safeContext }),
    });
    if (writer !== undefined) {
      emit({
        type: 'log',
        captureId: writer.captureId,
        sequence: sequence++,
        timestamp: new Date().toISOString(),
        level,
        stage,
        message,
        ...(safeContext === undefined ? {} : { context: safeContext }),
      });
    }
  };

  try {
    throwIfAborted(options.signal);
    let normalizedUrl = canonicalizeUrl(input.url);
    const config = CrawlConfigSchema.parse(input.config ?? {});
    const resourceBudget = new ResourceCaptureBudget({
      maxResourceBytes: config.maxResourceBytes,
      maxCaptureBytes: config.maxCaptureResourceBytes,
      bodyConcurrency: config.resourceBodyConcurrency,
    });
    const allowPrivateHosts = options.allowPrivateHosts ?? false;
    await assertNetworkUrlAllowed(normalizedUrl, allowPrivateHosts);
    writer = await ProjectWriter.create(input.outputDirectory, normalizedUrl, startedAt);
    logger = await createJsonLinesLogger(writer.resolve('logs/sitepull.jsonl'));
    resourceStore = new ResourceStore(writer);
    emitProgress(
      'normalizing-url',
      'completed',
      'URL normalized and output path validated.',
      normalizedUrl,
    );
    await log('info', 'Capture started.', 'normalizing-url', {
      url: normalizedUrl,
      engine: config.engine,
      maxResourceBytes: config.maxResourceBytes,
      maxCaptureResourceBytes: config.maxCaptureResourceBytes,
      resourceBodyConcurrency: config.resourceBodyConcurrency,
    });

    emitProgress('launching-browser', 'started', `Launching ${config.engine}.`, normalizedUrl);
    browser = await launchBrowser(config.engine, config.headed, options.chromiumExecutablePath);
    const activeBrowser = browser;
    outboundRouter = createOutboundRouter({
      connectTimeoutMs: config.pageTimeoutMs,
      ...(options.proxyPool === undefined ? {} : { proxyPool: options.proxyPool }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const activeOutboundRouter = outboundRouter;
    const openNetworkConnection = activeOutboundRouter.open;
    if (input.allowHttpFallback === true && new URL(normalizedUrl).protocol === 'https:') {
      inferredNetworkProxy = await createNetworkPolicyProxy({
        allowPrivateHosts,
        connectTimeoutMs: config.pageTimeoutMs,
        outboundRouter: activeOutboundRouter,
      });
      const activeInferredNetworkProxy = inferredNetworkProxy;
      normalizedUrl = await resolveInferredStartUrl({
        browser: activeBrowser,
        httpsUrl: normalizedUrl,
        includeSubdomains: config.includeSubdomains,
        allowPrivateHosts,
        pageTimeoutMs: config.pageTimeoutMs,
        proxyServer: activeInferredNetworkProxy.serverUrl,
        userAgent: config.userAgent,
        engine: config.engine,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        upstreamErrorFor: (target, sinceMs) =>
          activeInferredNetworkProxy.upstreamErrorFor(target, sinceMs),
        onFallback: async (error, httpUrl) => {
          emitProgress(
            'launching-browser',
            'progress',
            'HTTPS was unavailable; retrying this inferred address over HTTP.',
            httpUrl,
          );
          await log(
            'warn',
            'HTTPS was unavailable; retrying the inferred address over HTTP.',
            'launching-browser',
            {
              httpsUrl: canonicalizeUrl(input.url),
              httpUrl,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        },
      });
    }
    contextNetworkProxies = await createIsolatedNetworkPolicyProxies({
      count: config.crawlConcurrency,
      allowPrivateHosts,
      connectTimeoutMs: config.pageTimeoutMs,
      outboundRouter: activeOutboundRouter,
    });
    const activeContextNetworkProxies = contextNetworkProxies;
    emitProgress('launching-browser', 'completed', `${config.engine} launched.`, normalizedUrl);

    const defaultPolicy: RobotsPolicy = { sitemaps: [], allows: () => true };
    const closedPolicy: RobotsPolicy = { sitemaps: [], allows: () => false };
    const policies = new Map<string, RobotsPolicy>();
    const policyFor = async (url: string): Promise<RobotsPolicy> => {
      if (!config.respectRobotsTxt) return defaultPolicy;
      const origin = new URL(url).origin;
      const cached = policies.get(origin);
      if (cached) return cached;
      if (policies.size >= config.maxPages) return closedPolicy;
      let robotsPolicy = defaultPolicy;
      const robotsUrl = new URL('/robots.txt', origin).href;
      try {
        const fetched = await fetchCrawlControlText({
          url: robotsUrl,
          maxBytes: MAX_ROBOTS_BYTES,
          allowPrivateHosts,
          timeoutMs: config.pageTimeoutMs,
          connectionFactory: openNetworkConnection,
          userAgent: config.userAgent,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
        if (fetched.status >= 200 && fetched.status < 300) {
          robotsPolicy = parseRobotsTxt(fetched.text, origin);
          await log('info', 'Loaded the site robots policy.', 'discovering-routes', {
            url: fetched.finalUrl,
            sitemapDirectives: robotsPolicy.sitemaps.length,
          });
        } else if (fetched.status >= 400 && fetched.status < 500) {
          await log('debug', 'No applicable robots policy was returned.', 'discovering-routes', {
            url: fetched.finalUrl,
            status: fetched.status,
          });
        } else {
          robotsPolicy = closedPolicy;
          await log(
            'warn',
            'The robots policy was temporarily unavailable; route admission is fail-closed for this run.',
            'discovering-routes',
            { url: fetched.finalUrl, status: fetched.status },
          );
        }
      } catch (error) {
        if (
          error instanceof SitepullError &&
          (error.code === 'CAPTURE_CANCELLED' || error.code.startsWith('UPSTREAM_PROXY_'))
        )
          throw error;
        robotsPolicy = closedPolicy;
        await log(
          'warn',
          'The robots policy could not be reached; route admission is fail-closed for this run.',
          'discovering-routes',
          {
            url: robotsUrl,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
      policies.set(origin, robotsPolicy);
      return robotsPolicy;
    };

    const seen = new Set<string>();
    const queryVariants = new Map<string, Set<string>>();
    const queue: QueueEntry[] = [];
    discoveredPages = 0;
    const skippedUrls: SkippedUrl[] = [];
    const pageManifests: PageManifest[] = [];
    const analyzablePages: AnalyzablePage[] = [];
    const explicitSourceMaps = new Set<string>();
    let crawlStarted = false;
    let lastPageFailure: SitepullError | undefined;

    const considerLink = async (
      href: string,
      sourceUrl: string,
    ): Promise<CrawlAdmissionDecision> => {
      let candidatePolicyUrl = normalizedUrl;
      if (!config.sameOriginOnly) {
        try {
          candidatePolicyUrl = new URL(href, sourceUrl).origin;
        } catch {
          // evaluateDiscoveredUrl will provide the structured invalid decision.
        }
      }
      const decision = evaluateDiscoveredUrl(href, sourceUrl, {
        originUrl: candidatePolicyUrl,
        includeSubdomains: config.sameOriginOnly ? config.includeSubdomains : true,
      });
      if (!decision.accepted) return decision;
      const routeSkip = routePolicySkipReason(
        decision.url,
        config.includeRouteGlobs,
        config.excludeRouteGlobs,
      );
      if (routeSkip !== null) return { accepted: false as const, href, reason: routeSkip };
      if (seen.has(decision.url)) return { accepted: false, href, reason: 'duplicate' };
      if (seen.size >= config.maxPages) return { accepted: false, href, reason: 'url-limit' };
      if (!(await policyFor(decision.url)).allows(decision.url)) {
        return { accepted: false as const, href, reason: 'robots-disallowed' as const };
      }
      const parsed = new URL(decision.url);
      if (parsed.search !== '') {
        const key = `${parsed.origin}${parsed.pathname}`;
        const variants = queryVariants.get(key) ?? new Set<string>();
        if (!variants.has(parsed.search) && variants.size >= 3) {
          return { accepted: false, href, reason: 'query-variant-limit' };
        }
        variants.add(parsed.search);
        queryVariants.set(key, variants);
      }
      seen.add(decision.url);
      return decision;
    };

    const enqueueConfiguredUrl = async (
      href: string,
      sourceUrl: string,
      discoveredOn: string | null,
      detail: string,
    ): Promise<void> => {
      const decision = await considerLink(href, sourceUrl);
      if (decision.accepted) {
        queue.push({ url: decision.url, depth: 0 });
        discoveredPages += 1;
        return;
      }
      let skippedUrl = href;
      try {
        skippedUrl = canonicalizeUrl(href, { baseUrl: sourceUrl });
      } catch {
        // Preserve the original value as skip evidence when it cannot be normalized.
      }
      skippedUrls.push({
        url: skippedUrl,
        discoveredOn,
        reason: mapSkipReason(decision.reason),
        detail,
      });
    };

    await enqueueConfiguredUrl(normalizedUrl, normalizedUrl, null, 'Configured starting URL.');
    for (const seed of config.seedUrls) {
      await enqueueConfiguredUrl(seed, normalizedUrl, null, 'Configured explicit seed.');
    }

    if (config.discoverSitemap) {
      const robotsPolicy = await policyFor(normalizedUrl);
      const pendingSitemaps = [
        ...(robotsPolicy.sitemaps.length > 0
          ? robotsPolicy.sitemaps
          : [new URL('/sitemap.xml', normalizedUrl).href]),
      ];
      const seenSitemaps = new Set<string>();
      while (
        pendingSitemaps.length > 0 &&
        seenSitemaps.size < MAX_SITEMAP_DOCUMENTS &&
        seen.size < config.maxPages
      ) {
        throwIfAborted(options.signal);
        const sitemapUrl = pendingSitemaps.shift();
        if (sitemapUrl === undefined || seenSitemaps.has(sitemapUrl)) continue;
        seenSitemaps.add(sitemapUrl);
        try {
          const fetched = await fetchCrawlControlText({
            url: sitemapUrl,
            maxBytes: MAX_SITEMAP_BYTES,
            allowPrivateHosts,
            timeoutMs: config.pageTimeoutMs,
            connectionFactory: openNetworkConnection,
            userAgent: config.userAgent,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          });
          if (fetched.status < 200 || fetched.status >= 300) {
            await log('warn', 'A sitemap returned a non-success status.', 'discovering-routes', {
              url: fetched.finalUrl,
              status: fetched.status,
            });
            continue;
          }
          const sitemap = parseSitemapXml(fetched.text, fetched.finalUrl);
          if (sitemap.kind === 'index') {
            for (const nested of sitemap.urls) {
              if (!seenSitemaps.has(nested)) pendingSitemaps.push(nested);
            }
          } else {
            for (const candidate of sitemap.urls) {
              await enqueueConfiguredUrl(
                candidate,
                normalizedUrl,
                fetched.finalUrl,
                'Discovered in sitemap.',
              );
              if (seen.size >= config.maxPages) break;
            }
          }
        } catch (error) {
          if (error instanceof SitepullError && error.code === 'CAPTURE_CANCELLED') throw error;
          await log('warn', 'A sitemap could not be loaded.', 'discovering-routes', {
            url: sitemapUrl,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    const recordResource = async (payload: CapturedResourcePayload): Promise<void> => {
      const stored = await resourceStore?.record(payload);
      const sourceMapUrl = stored?.sourceMapUrl ?? null;
      if (sourceMapUrl === null || explicitSourceMaps.has(sourceMapUrl)) return;
      explicitSourceMaps.add(sourceMapUrl);
      let response: Response | undefined;
      let finalUrl: string | undefined;
      let responseHeaders: Readonly<Record<string, string>> | undefined;
      let responseStatus: number | undefined;
      let contentType: string | null = null;
      try {
        const bodyResult = await resourceBudget.read({
          declaredBytes: null,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          read: async (maxBytes) => {
            const opened = await fetchValidatedResource(sourceMapUrl, {
              allowPrivateHosts,
              timeoutMs: config.pageTimeoutMs,
              ...(options.signal === undefined ? {} : { signal: options.signal }),
              ...(options.proxyPool === undefined
                ? {}
                : { connectionFactory: openNetworkConnection }),
              headersForUrl: (url) => {
                const sameOrigin = new URL(url).origin === new URL(payload.finalUrl).origin;
                return {
                  ...(sameOrigin && payload.requestCredentials?.cookie !== undefined
                    ? { cookie: payload.requestCredentials.cookie }
                    : {}),
                  ...(sameOrigin && payload.requestCredentials?.authorization !== undefined
                    ? { authorization: payload.requestCredentials.authorization }
                    : {}),
                  ...(config.userAgent === null ? {} : { 'user-agent': config.userAgent }),
                };
              },
            });
            response = opened.response;
            finalUrl = opened.finalUrl;
            responseHeaders = Object.fromEntries(response.headers.entries());
            responseStatus = response.status;
            contentType = response.headers.get('content-type')?.split(';')[0]?.trim() ?? null;
            const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
            if (Number.isSafeInteger(declared) && declared > maxBytes) {
              throw new SitepullError({
                code: 'RESOURCE_TOO_LARGE',
                message: `Source map response exceeds the ${maxBytes}-byte materialization limit.`,
                stage: 'capturing-assets',
                details: { url: finalUrl, declaredBytes: declared, maxBytes },
              });
            }
            return readBoundedResponseBody(response, maxBytes, options.signal);
          },
        });
        if (
          finalUrl === undefined ||
          responseHeaders === undefined ||
          responseStatus === undefined
        ) {
          throw new SitepullError({
            code: 'RESOURCE_TOO_LARGE',
            message: bodyResult.failureReason ?? 'The source map resource budget is exhausted.',
            stage: 'capturing-assets',
            details: { url: sourceMapUrl },
          });
        }
        await resourceStore?.record({
          originalUrl: sourceMapUrl,
          finalUrl,
          status: responseStatus,
          contentType,
          headers: responseHeaders,
          body: bodyResult.body,
          referencedByPage: payload.referencedByPage,
          ...(bodyResult.failureReason === undefined
            ? {}
            : { failureReason: bodyResult.failureReason }),
        });
      } catch (error) {
        if (error instanceof SitepullError && error.code === 'CAPTURE_CANCELLED') throw error;
        const failureReason = (error instanceof Error ? error.message : String(error)).slice(
          0,
          10_000,
        );
        await resourceStore?.record({
          originalUrl: sourceMapUrl,
          finalUrl: finalUrl ?? sourceMapUrl,
          status: responseStatus ?? 0,
          contentType,
          headers: responseHeaders ?? {},
          body: null,
          referencedByPage: payload.referencedByPage,
          failureReason: failureReason === '' ? 'The source map was unavailable.' : failureReason,
        });
        await log(
          'warn',
          'An explicitly referenced source map could not be captured.',
          'capturing-assets',
          {
            sourceMapUrl,
            error: failureReason,
          },
        );
      } finally {
        if (response !== undefined) await cancelResponseBody(response);
      }
    };

    let pacingTail = Promise.resolve();
    let nextNavigationAt = 0;
    const paceNavigation = async (): Promise<void> => {
      let release = (): void => undefined;
      const previous = pacingTail;
      pacingTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        const delay = Math.max(0, nextNavigationAt - Date.now());
        if (delay > 0) await abortableDelay(delay, options.signal);
        nextNavigationAt = Date.now() + config.requestDelayMs;
      } finally {
        release();
      }
    };

    emitProgress('rendering', 'started', 'Rendering the first route.', normalizedUrl);
    while (queue.length > 0) {
      throwIfAborted(options.signal);
      const batch = queue.splice(0, config.crawlConcurrency);
      const capturedBatch = await mapWithConcurrency(
        batch,
        config.crawlConcurrency,
        async (entry, index) => {
          const contextNetworkProxy = activeContextNetworkProxies[index];
          if (contextNetworkProxy === undefined) {
            throw new SitepullError({
              code: 'INTERNAL_ERROR',
              message: 'The isolated browser network proxy was unavailable.',
            });
          }
          const id = routeSlug(entry.url);
          const screenshotsRelative = `pages/${id}/screenshots`;
          const statesRelative = `pages/${id}/states`;
          const activeWriter = writer;
          if (activeWriter === undefined) {
            throw new SitepullError({
              code: 'INTERNAL_ERROR',
              message: 'Capture project writer was unavailable.',
            });
          }
          const screenshotsDirectory = await activeWriter.ensureDirectory(screenshotsRelative);
          const statesDirectory = await activeWriter.ensureDirectory(statesRelative);
          const result = await captureWithPageRetries(
            async (attempt) => {
              const attemptBudget = resourceBudget.createScope();
              const attemptStartedAt = Date.now();
              try {
                if (attempt > 1) {
                  await rm(screenshotsDirectory, { recursive: true, force: true });
                  await rm(statesDirectory, { recursive: true, force: true });
                  await activeWriter.ensureDirectory(screenshotsRelative);
                  await activeWriter.ensureDirectory(statesRelative);
                }
                const captured = await capturePage({
                  createContext: async () => {
                    const [context] = await createContexts({
                      browser: activeBrowser,
                      sourceUrl: normalizedUrl,
                      sameOriginOnly: config.sameOriginOnly,
                      includeSubdomains: config.includeSubdomains,
                      pageTimeoutMs: config.pageTimeoutMs,
                      proxyServers: [contextNetworkProxy.serverUrl],
                      userAgent: config.userAgent,
                      engine: config.engine,
                    });
                    if (context === undefined) {
                      throw new SitepullError({
                        code: 'INTERNAL_ERROR',
                        message: 'A fresh viewport browser context could not be created.',
                      });
                    }
                    return context;
                  },
                  url: entry.url,
                  route: routePath(entry.url),
                  viewports: config.viewports,
                  pageTimeoutMs: config.pageTimeoutMs,
                  readiness: config.readiness,
                  waitForSelector: config.waitForSelector,
                  scenario: config.scenario,
                  maxElements: config.maxElementsPerPage,
                  screenshotsDirectory,
                  screenshotRelativeDirectory: screenshotsRelative,
                  statesDirectory,
                  stateRelativeDirectory: statesRelative,
                  resourceBudget: attemptBudget,
                  beforeNavigate: paceNavigation,
                  ...(options.signal === undefined ? {} : { signal: options.signal }),
                });
                attemptBudget.commit();
                return captured;
              } catch (error) {
                attemptBudget.rollback();
                if (shouldUseCorrelatedUpstreamError(error)) {
                  throw contextNetworkProxy.upstreamErrorFor(entry.url, attemptStartedAt) ?? error;
                }
                throw error;
              }
            },
            {
              ...(options.signal === undefined ? {} : { signal: options.signal }),
              getHttpStatus: (data) => data.status,
              onRetry: async (attempt) => {
                const delay = attempt.retryDelayMs ?? 0;
                const retryStage = crawlStarted ? 'crawling-pages' : 'rendering';
                emitProgress(
                  retryStage,
                  'progress',
                  `Retrying ${entry.url} after attempt ${attempt.attempt} in ${delay} ms.`,
                  entry.url,
                );
                await log('warn', 'Page capture attempt will be retried.', retryStage, {
                  url: entry.url,
                  attempt: attempt.attempt,
                  httpStatus: attempt.httpStatus,
                  retryDelayMs: delay,
                  error: attempt.error ?? null,
                });
              },
            },
          );
          if (result.ok) {
            await Promise.all(
              result.value.resources.map(async (payload) => recordResource(payload)),
            );
          } else {
            await Promise.all([
              rm(screenshotsDirectory, { recursive: true, force: true }),
              rm(statesDirectory, { recursive: true, force: true }),
            ]);
          }
          return result.ok
            ? { queue: entry, ok: true as const, data: result.value, attempts: result.attempts }
            : { queue: entry, ok: false as const, error: result.error, attempts: result.attempts };
        },
      );

      for (const captured of capturedBatch) {
        throwIfAborted(options.signal);
        const id = routeSlug(captured.queue.url);
        const pageRoute = routePath(captured.queue.url);
        if (!captured.ok) {
          if (captured.error.code === 'CAPTURE_CANCELLED') throw captured.error;
          lastPageFailure = captured.error;
          await log('error', captured.error.message, 'crawling-pages', {
            url: captured.queue.url,
            attempts: captured.attempts.length,
            httpStatus: captured.attempts.at(-1)?.httpStatus ?? null,
            attemptEvidence: captured.attempts,
          });
          pageManifests.push(
            PageManifestSchema.parse({
              id,
              route: pageRoute,
              url: captured.queue.url,
              canonicalUrl: captured.queue.url,
              title: '',
              contentType: null,
              httpStatus: captured.attempts.at(-1)?.httpStatus ?? null,
              depth: captured.queue.depth,
              status: 'failed',
              capturedAt: new Date().toISOString(),
              files: null,
              screenshots: [],
              metrics: {
                visibleElements: 0,
                elementsTruncated: false,
                inaccessibleStylesheets: 0,
                discoveredLinks: 0,
                networkRequests: 0,
                capturedResources: 0,
                byteSize: 0,
                durationMs: captured.attempts.reduce(
                  (total, attempt) => total + attempt.durationMs + (attempt.retryDelayMs ?? 0),
                  0,
                ),
              },
              attempts: captured.attempts,
              errors: [serializeError(captured.error)],
            }),
          );
          completedPages += 1;
          continue;
        }

        if (!crawlStarted) {
          emitProgress(
            'rendering',
            'completed',
            'The first route rendered and stabilized.',
            captured.data.finalUrl,
          );
          emitProgress(
            'discovering-routes',
            'started',
            'Discovering links from rendered pages.',
            captured.data.finalUrl,
          );
          emitProgress(
            'crawling-pages',
            'started',
            'Crawling the bounded route queue.',
            captured.data.finalUrl,
          );
          crawlStarted = true;
        }

        for (const warning of captured.data.warnings) {
          await log('warn', warning.message, 'capturing-assets', {
            url: captured.data.finalUrl,
            code: warning.code,
            ...(warning.details === undefined ? {} : { details: warning.details }),
          });
        }

        const linkRecords: PageLink[] = [];
        const pageSkipped: SkippedUrl[] = [];
        for (const link of captured.data.links) {
          const resolvedUrl = httpUrlOrNull(link.resolvedUrl);
          if (link.href.startsWith('#')) {
            const skipped: SkippedUrl = {
              url: link.href,
              discoveredOn: captured.data.finalUrl,
              reason: 'fragment-only',
            };
            pageSkipped.push(skipped);
            linkRecords.push({
              href: link.href,
              text: link.text,
              resolvedUrl,
              canonicalUrl: null,
              disposition: 'skipped',
              skipReason: 'fragment-only',
            });
            continue;
          }
          if (captured.queue.depth >= config.maxDepth) {
            const preliminary = evaluateDiscoveredUrl(link.href, captured.data.finalUrl, {
              originUrl: normalizedUrl,
              includeSubdomains: config.includeSubdomains,
            });
            if (preliminary.accepted) {
              pageSkipped.push({
                url: preliminary.url,
                discoveredOn: captured.data.finalUrl,
                reason: 'depth-limit',
              });
              linkRecords.push({
                href: link.href,
                text: link.text,
                resolvedUrl,
                canonicalUrl: preliminary.url,
                disposition: 'skipped',
                skipReason: 'depth-limit',
              });
              continue;
            }
          }
          const decision = await considerLink(link.href, captured.data.finalUrl);
          if (decision.accepted) {
            queue.push({ url: decision.url, depth: captured.queue.depth + 1 });
            discoveredPages += 1;
            linkRecords.push({
              href: link.href,
              text: link.text,
              resolvedUrl,
              canonicalUrl: decision.url,
              disposition: 'enqueued',
            });
          } else if (decision.reason === 'duplicate') {
            linkRecords.push({
              href: link.href,
              text: link.text,
              resolvedUrl,
              canonicalUrl: resolvedUrl === null ? null : canonicalizeUrl(resolvedUrl),
              disposition: 'visited',
            });
          } else if (decision.reason === 'external-origin') {
            const skipped: SkippedUrl = {
              url: resolvedUrl ?? link.href,
              discoveredOn: captured.data.finalUrl,
              reason: 'external-origin',
            };
            pageSkipped.push(skipped);
            linkRecords.push({
              href: link.href,
              text: link.text,
              resolvedUrl,
              canonicalUrl: null,
              disposition: 'external',
            });
          } else {
            const reason = mapSkipReason(decision.reason);
            const skipped: SkippedUrl = {
              url: resolvedUrl ?? link.href,
              discoveredOn: captured.data.finalUrl,
              reason,
            };
            pageSkipped.push(skipped);
            linkRecords.push({
              href: link.href,
              text: link.text,
              resolvedUrl,
              canonicalUrl: null,
              disposition: 'skipped',
              skipReason: reason,
            });
          }
        }
        skippedUrls.push(...pageSkipped);

        const canonicalFinal = canonicalizeUrl(captured.data.finalUrl);
        const documentData = {
          ...captured.data.document,
          canonicalUrl: canonicalFinal,
          url: captured.data.finalUrl,
        };
        const elementsData = ElementsManifestSchema.parse({
          schemaVersion: 1,
          pageUrl: captured.data.finalUrl,
          capturedAt: new Date().toISOString(),
          viewport: captured.data.document.viewport,
          elementCount: captured.data.elements.length,
          truncated: captured.data.elementsTruncated,
          maxElements: config.maxElementsPerPage,
          elements: captured.data.elements,
        });
        const linksData = LinksManifestSchema.parse({
          schemaVersion: 1,
          pageUrl: captured.data.finalUrl,
          links: linkRecords,
          skipped: pageSkipped,
        });
        const networkEntries = captured.data.network
          .filter((entry) => httpUrlOrNull(entry.url) !== null)
          .map((entry) => ({
            ...entry,
            kind: /\.map(?:$|[?#])/iu.test(entry.url)
              ? ('source-map' as const)
              : INTERNAL_TO_CONTRACT_KIND[
                  classifyResource({ url: entry.url, contentType: entry.contentType })
                ],
          }));
        const networkData = NetworkManifestSchema.parse({
          schemaVersion: 1,
          pageUrl: captured.data.finalUrl,
          entries: networkEntries,
        });
        const scenarioStatesData = ScenarioStatesManifestSchema.parse({
          schemaVersion: 1,
          pageUrl: captured.data.finalUrl,
          baseStates: captured.data.baseStates,
          states: captured.data.scenarioStates,
        });
        const pageBase = `pages/${id}`;
        const files = {
          renderedHtml: `${pageBase}/rendered.html`,
          document: `${pageBase}/document.json`,
          elements: `${pageBase}/elements.json`,
          links: `${pageBase}/links.json`,
          network: `${pageBase}/network.json`,
          scenarioStates: `${pageBase}/states.json`,
        };
        await Promise.all([
          writer.writeText(files.renderedHtml, captured.data.renderedHtml),
          writer.writeJson(files.document, documentData),
          writer.writeJson(files.elements, elementsData),
          writer.writeJson(files.links, linksData),
          writer.writeJson(files.network, networkData),
          writer.writeJson(files.scenarioStates, scenarioStatesData),
        ]);
        const screenshotBytes = captured.data.screenshots.reduce(
          (sum, screenshot) =>
            sum + (screenshot.viewportByteSize ?? 0) + (screenshot.fullPageByteSize ?? 0),
          0,
        );
        const scenarioScreenshotBytes = captured.data.scenarioStates.reduce(
          (sum, state) => sum + state.screenshotByteSize,
          0,
        );
        const pageManifest = PageManifestSchema.parse({
          id,
          route: pageRoute,
          url: captured.data.finalUrl,
          canonicalUrl: canonicalFinal,
          title: captured.data.title,
          contentType: captured.data.contentType,
          httpStatus: captured.data.status,
          depth: captured.queue.depth,
          status: 'captured',
          capturedAt: new Date().toISOString(),
          files,
          screenshots: captured.data.screenshots,
          metrics: {
            visibleElements: captured.data.elements.length,
            elementsTruncated: captured.data.elementsTruncated,
            inaccessibleStylesheets: captured.data.inaccessibleStylesheets,
            discoveredLinks: linkRecords.length,
            networkRequests: networkEntries.length,
            capturedResources: captured.data.resources.filter((payload) => payload.body !== null)
              .length,
            byteSize:
              screenshotBytes +
              scenarioScreenshotBytes +
              Buffer.byteLength(captured.data.renderedHtml),
            durationMs: captured.attempts.reduce(
              (total, attempt) => total + attempt.durationMs + (attempt.retryDelayMs ?? 0),
              0,
            ),
          },
          attempts: captured.attempts,
          errors: captured.data.warnings.map(serializeError),
        });
        pageManifests.push(pageManifest);
        analyzablePages.push({
          route: pageRoute,
          elements: captured.data.elements,
          cssVariables: captured.data.cssVariables,
          breakpoints: captured.data.breakpoints,
        });
        elementCount += captured.data.elements.length;
        completedPages += 1;
        emitProgress(
          'crawling-pages',
          'progress',
          `Crawled ${completedPages} of ${discoveredPages} discovered pages.`,
          captured.data.finalUrl,
          { completed: completedPages, total: Math.max(completedPages, discoveredPages) },
        );
      }
    }

    if (analyzablePages.length === 0) {
      throw (
        lastPageFailure ??
        new SitepullError({
          code: 'CRAWL_FAILED',
          message:
            pageManifests.length === 0
              ? 'No pages were eligible for capture. Check the route filters, seeds, and robots.txt policy.'
              : 'No HTML page could be captured successfully.',
          stage: 'crawling-pages',
          retryable: true,
        })
      );
    }
    emitProgress(
      'discovering-routes',
      'completed',
      `Route discovery finished with ${discoveredPages} bounded page(s).`,
    );
    emitProgress('crawling-pages', 'completed', `Captured ${analyzablePages.length} page(s).`);

    emitProgress(
      'capturing-assets',
      'started',
      `Cataloging ${resourceStore.count} browser-delivered resource(s).`,
    );
    const resources = resourceStore.entries();
    emitProgress(
      'capturing-assets',
      'completed',
      `Cataloged ${resources.filter((resource) => resource.captured).length} captured resource(s).`,
    );

    emitProgress(
      'extracting-styles',
      'started',
      `Consolidating computed style evidence from ${elementCount} visible element(s).`,
    );
    emitProgress(
      'extracting-styles',
      'completed',
      `Extracted computed style evidence from ${elementCount} visible element(s).`,
    );
    emitProgress('analyzing-design-system', 'started', 'Analyzing computed design evidence.');
    const design = analyzeSiteDesign(analyzablePages);
    const designFiles = {
      designSystemMarkdown: 'design/design-system.md',
      colors: 'design/colors.json',
      typography: 'design/typography.json',
      spacing: 'design/spacing.json',
      radii: 'design/radii.json',
      shadows: 'design/shadows.json',
      breakpoints: 'design/breakpoints.json',
      cssVariables: 'design/css-variables.json',
      components: 'design/components.json',
    } as const;
    await Promise.all([
      writer.writeText(designFiles.designSystemMarkdown, designSystemMarkdown(design)),
      writer.writeJson(designFiles.colors, design.colors),
      writer.writeJson(designFiles.typography, design.typography),
      writer.writeJson(designFiles.spacing, design.spacing),
      writer.writeJson(designFiles.radii, design.radii),
      writer.writeJson(designFiles.shadows, design.shadows),
      writer.writeJson(designFiles.breakpoints, design.breakpoints),
      writer.writeJson(designFiles.cssVariables, design.cssVariables),
      writer.writeJson(designFiles.components, {
        schemaVersion: 1,
        generatedAt: design.generatedAt,
        candidates: design.components,
      }),
    ]);
    emitProgress(
      'analyzing-design-system',
      'completed',
      `Found ${design.components.length} component candidates.`,
    );

    const completedAt = new Date();
    const source = {
      inputUrl: canonicalizeUrl(input.url),
      normalizedUrl,
      origin: `${new URL(normalizedUrl).origin}/`,
      hostname: new URL(normalizedUrl).hostname,
    };
    const metadata = SitepullMetadataSchema.parse({
      schemaVersion: 2,
      generator: { name: 'Sitepull', version: SITEPULL_VERSION },
      captureId: writer.captureId,
      source,
      capturedAt: completedAt.toISOString(),
      config,
    });
    emitProgress('building-ai-pack', 'started', 'Generating AI-ready reference context.');
    await writer.writeText(
      'AI_CONTEXT.md',
      generateAiContext({
        sourceUrl: normalizedUrl,
        capturedAt: completedAt.toISOString(),
        config,
        pages: pageManifests,
        design,
        resources,
      }),
    );
    await writer.writeText('README.md', generatedCaptureReadme(normalizedUrl));
    await writer.writeJson('sitepull.json', metadata);
    await writer.writeJson(
      'assets/manifest.json',
      AssetManifestSchema.parse({
        schemaVersion: 1,
        generatedAt: completedAt.toISOString(),
        resources,
        totalResources: resources.length,
        capturedResources: resources.filter((resource) => resource.captured).length,
        uniqueAssets: resourceStore.uniqueAssetCount,
        totalBytes: resourceStore.totalUniqueBytes,
      }),
    );

    const artifacts = {
      readme: 'README.md',
      aiContext: 'AI_CONTEXT.md',
      sitepullMetadata: 'sitepull.json',
      manifest: 'manifest.json',
      pagesDirectory: 'pages',
      designDirectory: 'design',
      assetsDirectory: 'assets',
      rawDirectory: 'raw',
      logsDirectory: 'logs',
    };
    const baseSummary: CaptureResultSummary = {
      captureId: writer.captureId,
      status: 'completed',
      sourceUrl: source.inputUrl,
      normalizedUrl,
      hostname: source.hostname,
      outputDirectory: writer.plannedFinalPath,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: completedAt.getTime() - startedAt.getTime(),
      counts: {
        pages: analyzablePages.length,
        assets: resources.filter((resource) => resource.captured).length,
        components: design.components.length,
        elements: elementCount,
        bytes: resourceStore.totalUniqueBytes,
      },
      aiPack: null,
      fullCapture: null,
      error: null,
    };
    let manifest = CaptureManifestSchema.parse({
      schemaVersion: 2,
      generatorVersion: SITEPULL_VERSION,
      captureId: writer.captureId,
      status: 'completed',
      source,
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      config,
      pages: pageManifests,
      resources,
      skippedUrls,
      design,
      designFiles,
      artifacts,
      summary: baseSummary,
      errors: pageManifests.flatMap((page) => page.errors),
    });
    await writer.writeJson('manifest.json', manifest);
    const [aiPackEstimate, fullCaptureEstimate] = await Promise.all([
      selectExportFiles(writer.stagingRoot, 'ai-pack'),
      selectExportFiles(writer.stagingRoot, 'full-capture'),
    ]);
    const summary: CaptureResultSummary = {
      ...baseSummary,
      aiPack: {
        estimatedBytes: aiPackEstimate.estimatedCompressedBytes,
        archivePath: null,
        compressedBytes: null,
      },
      fullCapture: {
        estimatedBytes: fullCaptureEstimate.estimatedCompressedBytes,
        archivePath: null,
        compressedBytes: null,
      },
    };
    manifest = CaptureManifestSchema.parse({ ...manifest, summary });
    await writer.writeJson('manifest.json', manifest);
    emitProgress(
      'building-ai-pack',
      'completed',
      'AI reference context and export selection are ready.',
    );

    emitProgress('packaging', 'started', 'Finalizing the atomic capture project.');
    await logger.close();
    logger = undefined;
    await Promise.all(contexts.map((context) => context.close().catch(() => undefined)));
    contexts = [];
    await browser.close();
    browser = undefined;
    await closeNetworkPolicyProxies([
      ...(inferredNetworkProxy === undefined ? [] : [inferredNetworkProxy]),
      ...contextNetworkProxies,
    ]);
    inferredNetworkProxy = undefined;
    contextNetworkProxies = [];
    activeOutboundRouter.close();
    outboundRouter = undefined;
    const outputDirectory = await writer.finalize();
    emitProgress('packaging', 'completed', 'Capture project finalized.');
    emit({
      type: 'complete',
      captureId: writer.captureId,
      sequence: sequence++,
      timestamp: new Date().toISOString(),
      result: summary,
    });
    return { outputDirectory, summary, manifest };
  } catch (error) {
    const structured = asSitepullError(error, {
      code: 'INTERNAL_ERROR',
      stage: 'crawling-pages',
      retryable: false,
      message: error instanceof Error ? error.message : 'Sitepull failed unexpectedly.',
    });
    await log('error', structured.message, null, { code: structured.code }).catch(() => undefined);
    if (writer !== undefined) {
      emit({
        type: 'error',
        captureId: writer.captureId,
        sequence: sequence++,
        timestamp: new Date().toISOString(),
        error: serializeError(structured),
      });
    }
    await Promise.all(contexts.map((context) => context.close().catch(() => undefined)));
    await browser?.close().catch(() => undefined);
    await closeNetworkPolicyProxies([
      ...(inferredNetworkProxy === undefined ? [] : [inferredNetworkProxy]),
      ...contextNetworkProxies,
    ]).catch(() => undefined);
    outboundRouter?.close();
    await logger?.close().catch(() => undefined);
    if (writer !== undefined) {
      if (structured.code === 'CAPTURE_CANCELLED')
        await writer.cleanupCancelled().catch(() => undefined);
      else await writer.preserveFailed().catch(() => undefined);
    }
    throw structured;
  }
}
