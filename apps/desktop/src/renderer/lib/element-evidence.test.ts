import type { CaptureManifest, ElementRecord } from '@sitepull/contracts';
import { describe, expect, it } from 'vitest';

import {
  filterElementEvidence,
  findElementAtPoint,
  overlayBoundsForElement,
  relationshipsForElement,
} from './element-evidence.js';

const body: ElementRecord = {
  tag: 'body',
  role: null,
  text: 'Buy now',
  id: null,
  classes: [],
  domPath: 'body',
  bounds: { x: 0, y: 0, width: 1_440, height: 1_000 },
  styles: { display: 'block' },
};

const button: ElementRecord = {
  tag: 'button',
  role: 'button',
  text: 'Buy now',
  id: 'purchase',
  classes: ['button', 'primary'],
  domPath: 'body > main > button#purchase',
  bounds: { x: 100, y: 200, width: 160, height: 48 },
  styles: {
    display: 'flex',
    color: 'rgb(255, 255, 255)',
    padding: '8px 16px',
    'border-radius': '8px',
    'font-family': 'Inter',
    'font-size': '16px',
    'font-weight': '600',
    'line-height': '24px',
    'letter-spacing': '0px',
    'background-image': 'url(/button-texture.png)',
  },
  attributes: { 'aria-label': 'Purchase', src: '/button-texture.png' },
};

describe('element evidence helpers', () => {
  it('chooses the smallest, deepest element under the pointer', () => {
    expect(findElementAtPoint([body, button], 120, 220)?.domPath).toBe(button.domPath);
    expect(findElementAtPoint([body, button], 1_500, 220)).toBeNull();
  });

  it('clamps bounds and converts them into image percentages', () => {
    expect(overlayBoundsForElement(button, 1_440, 1_000)).toEqual({
      leftPercent: (100 / 1_440) * 100,
      topPercent: 20,
      widthPercent: (160 / 1_440) * 100,
      heightPercent: 4.8,
    });
  });

  it('searches semantic evidence and links tokens, components, and assets', () => {
    const manifest = {
      design: {
        colors: [
          {
            normalizedValue: '#ffffff',
            rawValues: ['rgb(255, 255, 255)'],
            occurrences: 1,
            routes: ['/'],
            inferredRole: 'primary-text',
            confidence: 0.8,
          },
        ],
        typography: [
          {
            fontFamily: 'Inter',
            fontSize: '16px',
            fontWeight: '600',
            lineHeight: '24px',
            letterSpacing: '0px',
            occurrences: 1,
            routes: ['/'],
            inferredRole: 'body',
            confidence: 0.8,
          },
        ],
        spacing: [
          {
            value: '8px',
            pixels: 8,
            occurrences: 1,
            contexts: ['padding'],
            routes: ['/'],
          },
        ],
        radii: [
          {
            value: '8px',
            pixels: 8,
            occurrences: 1,
            contexts: ['border-radius'],
            routes: ['/'],
          },
        ],
        shadows: [],
        borders: [],
        components: [
          {
            suggestedName: 'Button',
            nameIsInferred: true,
            confidence: 0.8,
            occurrences: 2,
            routes: ['/'],
            signature: 'button-signature',
            styleSummary: { display: 'flex' },
            examples: [{ route: '/', domPath: button.domPath }],
          },
        ],
      },
      resources: [
        {
          originalUrl: 'https://example.com/button-texture.png',
          kind: 'image',
          contentType: 'image/png',
          httpStatus: 200,
          localPath: 'assets/images/button-texture.png',
          byteSize: 100,
          sha256: 'a'.repeat(64),
          referencedByPages: ['https://example.com/'],
          captured: true,
        },
      ],
    } as unknown as CaptureManifest;

    expect(filterElementEvidence([body, button], 'purchase')).toEqual([button]);
    const relationships = relationshipsForElement(manifest, '/', 'https://example.com/', button);
    expect(relationships.tokens.map((token) => token.category)).toEqual(
      expect.arrayContaining(['Color', 'Typography', 'Spacing', 'Radius']),
    );
    expect(relationships.components[0]?.suggestedName).toBe('Button');
    expect(relationships.assets[0]?.originalUrl).toBe('https://example.com/button-texture.png');
  });
});
