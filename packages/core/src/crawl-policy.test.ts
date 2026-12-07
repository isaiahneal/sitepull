import { describe, expect, it } from 'vitest';

import {
  matchesRouteGlob,
  parseRobotsTxt,
  parseSitemapXml,
  routePolicySkipReason,
} from './crawl-policy.js';

describe('route crawl policy', () => {
  it('supports bounded route globs and gives exclusions precedence', () => {
    expect(matchesRouteGlob('/docs/guides/start', '/docs/**')).toBe(true);
    expect(matchesRouteGlob('/docs/index.html', '/docs/*.html')).toBe(true);
    expect(matchesRouteGlob('/docs/nested/index.html', '/docs/*.html')).toBe(false);
    expect(
      routePolicySkipReason(
        'https://example.com/docs/private/keys',
        ['/docs/**'],
        ['/docs/private/**'],
      ),
    ).toBe('exclude-filter');
    expect(routePolicySkipReason('https://example.com/blog', ['/docs/**'], [])).toBe(
      'include-filter',
    );
  });
});

describe('robots and sitemap parsing', () => {
  it('uses the Sitepull group, longest rule, and allow-on-tie semantics', () => {
    const policy = parseRobotsTxt(
      [
        'User-agent: *',
        'Disallow: /global',
        'User-agent: Sitepull',
        'Disallow: /private',
        'Allow: /private/public',
        'Sitemap: /sitemap.xml',
      ].join('\n'),
      'https://example.com/',
    );

    expect(policy.allows('https://example.com/global')).toBe(true);
    expect(policy.allows('https://example.com/private/account')).toBe(false);
    expect(policy.allows('https://example.com/private/public')).toBe(true);
    expect(policy.sitemaps).toEqual(['https://example.com/sitemap.xml']);
  });

  it('honors trailing anchors and ordered wildcard segments', () => {
    const policy = parseRobotsTxt(
      'User-agent: *\nDisallow: /a*b*c$\nDisallow: /exact$',
      'https://example.com',
    );
    expect(policy.allows('https://example.com/alpha/b/c')).toBe(false);
    expect(policy.allows('https://example.com/alpha/c/b')).toBe(true);
    expect(policy.allows('https://example.com/abc/more')).toBe(true);
    expect(policy.allows('https://example.com/exact')).toBe(false);
    expect(policy.allows('https://example.com/exactly')).toBe(true);
  });

  it('parses URL sets and sitemap indexes without accepting non-HTTP URLs', () => {
    expect(
      parseSitemapXml(
        '<urlset><url><loc>/a&amp;b</loc></url><url><loc>file:///tmp/no</loc></url></urlset>',
        'https://example.com/sitemap.xml',
      ),
    ).toEqual({ kind: 'urlset', urls: ['https://example.com/a&b'] });
    expect(
      parseSitemapXml(
        '<sitemapindex><sitemap><loc>nested.xml</loc></sitemap></sitemapindex>',
        'https://example.com/sitemap.xml',
      ),
    ).toEqual({ kind: 'index', urls: ['https://example.com/nested.xml'] });
  });
});
