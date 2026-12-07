import type {
  CaptureManifest,
  ComponentCandidate,
  ElementRecord,
  ResourceManifestEntry,
} from '@sitepull/contracts';

export interface ElementOverlayBounds {
  readonly leftPercent: number;
  readonly topPercent: number;
  readonly widthPercent: number;
  readonly heightPercent: number;
}

export interface ElementTokenRelationship {
  readonly category: 'Color' | 'Typography' | 'Spacing' | 'Radius' | 'Shadow' | 'Border';
  readonly label: string;
  readonly value: string;
  readonly property: string;
}

export interface ElementEvidenceRelationships {
  readonly tokens: readonly ElementTokenRelationship[];
  readonly components: readonly ComponentCandidate[];
  readonly assets: readonly ResourceManifestEntry[];
}

function normalizedCss(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function elementArea(element: ElementRecord): number {
  return element.bounds.width * element.bounds.height;
}

function domDepth(element: ElementRecord): number {
  return element.domPath.split('>').length;
}

export function findElementAtPoint(
  elements: readonly ElementRecord[],
  x: number,
  y: number,
): ElementRecord | null {
  const matches = elements.filter((element) => {
    const { bounds } = element;
    return (
      x >= bounds.x &&
      y >= bounds.y &&
      x <= bounds.x + bounds.width &&
      y <= bounds.y + bounds.height
    );
  });
  matches.sort(
    (left, right) => elementArea(left) - elementArea(right) || domDepth(right) - domDepth(left),
  );
  return matches[0] ?? null;
}

export function overlayBoundsForElement(
  element: ElementRecord,
  imageWidth: number,
  imageHeight: number,
): ElementOverlayBounds | null {
  if (imageWidth <= 0 || imageHeight <= 0) return null;
  const left = Math.max(0, Math.min(imageWidth, element.bounds.x));
  const top = Math.max(0, Math.min(imageHeight, element.bounds.y));
  const right = Math.max(left, Math.min(imageWidth, element.bounds.x + element.bounds.width));
  const bottom = Math.max(top, Math.min(imageHeight, element.bounds.y + element.bounds.height));
  if (right <= left || bottom <= top) return null;
  return {
    leftPercent: (left / imageWidth) * 100,
    topPercent: (top / imageHeight) * 100,
    widthPercent: ((right - left) / imageWidth) * 100,
    heightPercent: ((bottom - top) / imageHeight) * 100,
  };
}

export function filterElementEvidence(
  elements: readonly ElementRecord[],
  query: string,
  limit = 250,
): ElementRecord[] {
  const needle = query.trim().toLowerCase();
  const matches =
    needle === ''
      ? elements
      : elements.filter((element) =>
          [
            element.tag,
            element.role ?? '',
            element.id ?? '',
            element.text ?? '',
            element.domPath,
            element.classes.join(' '),
            Object.entries(element.attributes ?? {})
              .map(([name, value]) => `${name} ${value}`)
              .join(' '),
          ]
            .join(' ')
            .toLowerCase()
            .includes(needle),
        );
  return matches.slice(0, Math.max(1, limit));
}

function cssLengthValues(value: string): Set<string> {
  return new Set(
    value
      .match(/-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vh|vw|vmin|vmax|ch|ex)/giu)
      ?.map(normalizedCss) ?? [],
  );
}

function tokenRelationships(
  manifest: CaptureManifest,
  element: ElementRecord,
): ElementTokenRelationship[] {
  const relationships: ElementTokenRelationship[] = [];
  const seen = new Set<string>();
  const add = (relationship: ElementTokenRelationship): void => {
    const key = `${relationship.category}\u0000${relationship.value}\u0000${relationship.property}`;
    if (seen.has(key)) return;
    seen.add(key);
    relationships.push(relationship);
  };
  const styles = Object.entries(element.styles).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );

  for (const color of manifest.design.colors) {
    const values = new Set([color.normalizedValue, ...color.rawValues].map(normalizedCss));
    for (const [property, rawValue] of styles) {
      if (!values.has(normalizedCss(rawValue))) continue;
      add({
        category: 'Color',
        label: color.inferredRole?.replaceAll('-', ' ') ?? 'Observed color',
        value: color.normalizedValue,
        property,
      });
    }
  }

  for (const typography of manifest.design.typography) {
    if (
      normalizedCss(element.styles['font-family'] ?? '') === normalizedCss(typography.fontFamily) &&
      normalizedCss(element.styles['font-size'] ?? '') === normalizedCss(typography.fontSize) &&
      normalizedCss(element.styles['font-weight'] ?? '') === normalizedCss(typography.fontWeight) &&
      normalizedCss(element.styles['line-height'] ?? '') === normalizedCss(typography.lineHeight) &&
      normalizedCss(element.styles['letter-spacing'] ?? '') ===
        normalizedCss(typography.letterSpacing)
    ) {
      add({
        category: 'Typography',
        label: typography.inferredRole ?? 'Observed treatment',
        value: `${typography.fontSize} / ${typography.lineHeight} · ${typography.fontWeight}`,
        property: 'font',
      });
    }
  }

  const measurementGroups = [
    ['Spacing', manifest.design.spacing] as const,
    ['Radius', manifest.design.radii] as const,
  ];
  for (const [category, tokens] of measurementGroups) {
    for (const token of tokens) {
      for (const property of token.contexts) {
        const style = (element.styles as Readonly<Record<string, string | undefined>>)[property];
        if (style === undefined || !cssLengthValues(style).has(normalizedCss(token.value)))
          continue;
        add({ category, label: token.contexts.join(', '), value: token.value, property });
      }
    }
  }

  for (const shadow of manifest.design.shadows) {
    if (normalizedCss(element.styles['box-shadow'] ?? '') === normalizedCss(shadow.value)) {
      add({
        category: 'Shadow',
        label: 'Observed shadow',
        value: shadow.value,
        property: 'box-shadow',
      });
    }
  }
  for (const border of manifest.design.borders) {
    if (normalizedCss(element.styles.border ?? '') === normalizedCss(border.value)) {
      add({
        category: 'Border',
        label: 'Observed border',
        value: border.value,
        property: 'border',
      });
    }
  }
  return relationships;
}

function referencedUrls(element: ElementRecord, pageUrl: string): Set<string> {
  const urls = new Set<string>();
  const add = (value: string): void => {
    try {
      urls.add(new URL(value, pageUrl).href);
    } catch {
      // Captured attributes may be fragments or browser-specific values.
    }
  };
  const attributes = element.attributes ?? {};
  for (const name of ['src', 'href', 'poster', 'data-src', 'data-background']) {
    const value = attributes[name];
    if (value !== undefined && value.trim() !== '') add(value);
  }
  const srcset = attributes.srcset;
  if (srcset !== undefined) {
    for (const candidate of srcset.split(',')) {
      const url = candidate.trim().split(/\s+/u)[0];
      if (url) add(url);
    }
  }
  for (const value of Object.values(element.styles)) {
    if (value === undefined) continue;
    for (const match of value.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/giu)) {
      if (match[1] !== undefined) add(match[1]);
    }
  }
  return urls;
}

export function relationshipsForElement(
  manifest: CaptureManifest,
  route: string,
  pageUrl: string,
  element: ElementRecord,
  elementIndex?: number,
): ElementEvidenceRelationships {
  const urls = referencedUrls(element, pageUrl);
  return {
    tokens: tokenRelationships(manifest, element),
    components: manifest.design.components.filter((component) =>
      component.examples.some(
        (example) =>
          example.route === route &&
          (example.domPath === element.domPath || example.elementIndex === elementIndex),
      ),
    ),
    assets: manifest.resources.filter(
      (resource) => urls.has(resource.originalUrl) || urls.has(resource.finalUrl ?? ''),
    ),
  };
}

export function elementEvidenceLabel(element: ElementRecord): string {
  const identity = element.id
    ? `#${element.id}`
    : element.classes[0]
      ? `.${element.classes[0]}`
      : '';
  const description = element.text?.trim().replace(/\s+/gu, ' ').slice(0, 72);
  return `${element.tag}${identity}${description ? ` · ${description}` : ''}`;
}
