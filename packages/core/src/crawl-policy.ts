export type RoutePolicySkipReason = 'include-filter' | 'exclude-filter';

function globExpression(glob: string): RegExp {
  let source = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === '*') {
      if (glob[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
      continue;
    }
    if (character === '?') {
      source += '[^/]';
      continue;
    }
    source += character?.replace(/[|\\{}()[\]^$+?.]/gu, '\\$&') ?? '';
  }
  return new RegExp(`${source}$`, 'u');
}

export function matchesRouteGlob(route: string, glob: string): boolean {
  return globExpression(glob).test(route);
}

export function routePolicySkipReason(
  url: string,
  includeRouteGlobs: readonly string[],
  excludeRouteGlobs: readonly string[],
): RoutePolicySkipReason | null {
  const route = new URL(url).pathname;
  if (excludeRouteGlobs.some((glob) => matchesRouteGlob(route, glob))) {
    return 'exclude-filter';
  }
  if (
    includeRouteGlobs.length > 0 &&
    !includeRouteGlobs.some((glob) => matchesRouteGlob(route, glob))
  ) {
    return 'include-filter';
  }
  return null;
}

interface RobotsRule {
  readonly allow: boolean;
  readonly pattern: string;
}

interface RobotsGroup {
  readonly agents: string[];
  readonly rules: RobotsRule[];
}

export interface RobotsPolicy {
  readonly sitemaps: readonly string[];
  allows(url: string): boolean;
}

/** Match literal segments in order without backtracking over remote wildcard patterns. */
function robotsMatcher(pattern: string): (target: string) => boolean {
  const anchored = pattern.endsWith('$');
  const raw = anchored ? pattern.slice(0, -1) : pattern;
  const [prefix = '', ...parts] = raw.split('*');
  if (parts.length === 0)
    return (target) => (anchored ? target === prefix : target.startsWith(prefix));
  const suffix = anchored ? (parts.pop() ?? '') : '';
  return (target) => {
    if (!target.startsWith(prefix) || !target.endsWith(suffix)) return false;
    const end = target.length - suffix.length;
    let cursor = prefix.length;
    for (const part of parts) {
      if (part === '') continue;
      const index = target.indexOf(part, cursor);
      if (index < 0) return false;
      cursor = index + part.length;
    }
    return cursor <= end;
  };
}

/** Parses the deterministic subset of RFC 9309 needed for Sitepull route admission. */
export function parseRobotsTxt(text: string, originUrl: string): RobotsPolicy {
  const groups: RobotsGroup[] = [];
  let agents: string[] = [];
  let rules: RobotsRule[] = [];
  const sitemaps = new Set<string>();
  const flush = (): void => {
    if (agents.length > 0) groups.push({ agents, rules });
    agents = [];
    rules = [];
  };

  for (const rawLine of text.split(/\r?\n/gu)) {
    const line = rawLine.replace(/#.*$/u, '').trim();
    if (line === '') continue;
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (field === 'user-agent') {
      if (rules.length > 0) flush();
      if (value !== '') agents.push(value.toLowerCase());
      continue;
    }
    if (field === 'sitemap') {
      try {
        const sitemap = new URL(value, originUrl);
        if (sitemap.protocol === 'http:' || sitemap.protocol === 'https:') {
          sitemaps.add(sitemap.href);
        }
      } catch {
        // Invalid sitemap directives are ignored as ordinary robots metadata.
      }
      continue;
    }
    if ((field === 'allow' || field === 'disallow') && agents.length > 0) {
      if (value === '') continue;
      rules.push({ allow: field === 'allow', pattern: value });
    }
  }
  flush();

  const exact = groups.filter((group) => group.agents.includes('sitepull'));
  const selected = exact.length > 0 ? exact : groups.filter((group) => group.agents.includes('*'));
  const selectedRules = selected
    .flatMap((group) => group.rules)
    .map((rule) => ({ ...rule, matches: robotsMatcher(rule.pattern) }));
  return {
    sitemaps: [...sitemaps].sort(),
    allows: (url) => {
      const parsed = new URL(url);
      const target = `${parsed.pathname}${parsed.search}`;
      let winner: RobotsRule | undefined;
      for (const rule of selectedRules) {
        if (!rule.matches(target)) continue;
        if (
          winner === undefined ||
          rule.pattern.length > winner.pattern.length ||
          (rule.pattern.length === winner.pattern.length && rule.allow && !winner.allow)
        ) {
          winner = rule;
        }
      }
      return winner?.allow ?? true;
    },
  };
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&amp;/gu, '&');
}

export interface ParsedSitemap {
  readonly kind: 'urlset' | 'index';
  readonly urls: readonly string[];
}

export function parseSitemapXml(xml: string, sitemapUrl: string, maxUrls = 10_000): ParsedSitemap {
  const kind = /<\s*sitemapindex(?:\s|>)/iu.test(xml) ? 'index' : 'urlset';
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(/<\s*loc\s*>([\s\S]*?)<\s*\/\s*loc\s*>/giu)) {
    if (urls.length >= maxUrls) break;
    const raw = decodeXmlText(match[1] ?? '').trim();
    try {
      const parsed = new URL(raw, sitemapUrl);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.username === '' &&
        parsed.password === '' &&
        !seen.has(parsed.href)
      ) {
        seen.add(parsed.href);
        urls.push(parsed.href);
      }
    } catch {
      // Invalid entries are ignored; the surrounding sitemap remains useful.
    }
  }
  return { kind, urls };
}
