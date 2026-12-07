import type { CaptureManifest, PageManifest } from '@sitepull/contracts';

export type ImplementationHandoffMode = 'build' | 'compare';

export interface HandoffEvidenceSelection {
  readonly screenshots: boolean;
  readonly elements: boolean;
  readonly designSystem: boolean;
  readonly components: boolean;
  readonly assets: boolean;
  readonly network: boolean;
}

export interface ImplementationHandoffInput {
  readonly manifest: CaptureManifest;
  readonly mode: ImplementationHandoffMode;
  readonly selectedPageIds: readonly string[];
  readonly framework: string;
  readonly target: string;
  readonly evidence: HandoffEvidenceSelection;
  readonly acceptanceCriteria: readonly string[];
  readonly additionalCriteria: string;
  readonly notes: string;
}

export const DEFAULT_HANDOFF_EVIDENCE: HandoffEvidenceSelection = {
  screenshots: true,
  elements: true,
  designSystem: true,
  components: true,
  assets: true,
  network: false,
};

export const HANDOFF_ACCEPTANCE_CRITERIA = [
  'Match the selected reference screenshots at every captured viewport.',
  'Preserve responsive layout changes, content hierarchy, and interaction states.',
  'Reuse captured design tokens, typography, spacing, assets, and component patterns.',
  'Meet keyboard, focus, semantic HTML, contrast, reduced-motion, and 44px target expectations.',
  'Add automated checks for the implemented routes and their critical interactions.',
  'Report any reference evidence that cannot be reproduced instead of silently approximating it.',
] as const;

export const MAX_IMPLEMENTATION_HANDOFF_LENGTH = 96_000;

function markdownValue(value: string): string {
  return value.trim().replaceAll('\n', ' ');
}

function pageEvidence(page: PageManifest, evidence: HandoffEvidenceSelection): string[] {
  const lines: string[] = [];
  if (page.files !== null) {
    lines.push(`  - Rendered HTML: \`${page.files.renderedHtml}\``);
    if (evidence.elements)
      lines.push(`  - Elements and computed styles: \`${page.files.elements}\``);
    if (evidence.network) lines.push(`  - Network evidence: \`${page.files.network}\``);
  }
  if (evidence.screenshots) {
    for (const screenshot of page.screenshots) {
      lines.push(
        `  - ${screenshot.viewport.name} viewport (${screenshot.viewport.width}x${screenshot.viewport.height}): \`${screenshot.viewportPath}\``,
      );
      lines.push(`  - ${screenshot.viewport.name} full page: \`${screenshot.fullPagePath}\``);
    }
  }
  return lines;
}

function selectedPages(input: ImplementationHandoffInput): PageManifest[] {
  const ids = new Set(input.selectedPageIds);
  return input.manifest.pages.filter((page) => ids.has(page.id));
}

/** Builds a deterministic, portable brief that another coding agent can execute. */
export function buildImplementationHandoff(input: ImplementationHandoffInput): string {
  const pages = selectedPages(input);
  if (pages.length === 0) throw new Error('Select at least one captured route.');

  const { manifest, evidence } = input;
  const task =
    input.mode === 'build'
      ? `Build the selected routes from the Sitepull reference in ${markdownValue(input.framework)}.`
      : `Compare the existing implementation with the selected Sitepull reference and fix verified differences in ${markdownValue(input.framework)}.`;
  const lines = [
    '# Sitepull implementation handoff',
    '',
    '## Objective',
    '',
    task,
    '',
    `- Mode: ${input.mode === 'build' ? 'Build from capture' : 'Compare with implementation'}`,
    `- Source: ${manifest.source.normalizedUrl}`,
    `- Capture ID: \`${manifest.captureId}\``,
    `- Capture root: \`${manifest.summary.outputDirectory}\``,
    `- Captured at: ${manifest.completedAt ?? manifest.startedAt}`,
    `- Framework target: ${markdownValue(input.framework)}`,
  ];

  if (input.target.trim() !== '') {
    lines.push(`- Implementation target: \`${markdownValue(input.target)}\``);
  }

  lines.push('', '## Selected routes', '');
  for (const page of pages) {
    lines.push(
      `### ${page.route}`,
      '',
      `- Reference URL: ${page.url}`,
      `- Page ID: \`${page.id}\``,
    );
    lines.push(...pageEvidence(page, evidence), '');
  }

  lines.push('## Shared evidence', '');
  if (evidence.designSystem) {
    lines.push(`- Design system: \`${manifest.designFiles.designSystemMarkdown}\``);
    lines.push(
      `- Tokens: \`${manifest.designFiles.colors}\`, \`${manifest.designFiles.typography}\`, \`${manifest.designFiles.spacing}\`, \`${manifest.designFiles.radii}\`, \`${manifest.designFiles.shadows}\`, \`${manifest.designFiles.breakpoints}\`, and \`${manifest.designFiles.cssVariables}\``,
    );
  }
  if (evidence.components)
    lines.push(`- Component candidates: \`${manifest.designFiles.components}\``);
  if (evidence.assets) {
    lines.push(
      `- Captured assets: \`${manifest.artifacts.assetsDirectory}\` (${manifest.summary.counts.assets} manifest entries)`,
    );
  }
  if (!Object.values(evidence).some(Boolean))
    lines.push('- No optional evidence bundles selected.');

  lines.push('', '## Acceptance criteria', '');
  for (const criterion of input.acceptanceCriteria) lines.push(`- ${markdownValue(criterion)}`);
  for (const criterion of input.additionalCriteria.split('\n')) {
    const normalized = criterion.trim().replace(/^[-*]\s*/u, '');
    if (normalized !== '') lines.push(`- ${normalized}`);
  }

  if (input.notes.trim() !== '') {
    lines.push('', '## Implementation notes', '', input.notes.trim());
  }

  lines.push(
    '',
    '## Working rules',
    '',
    '- Treat the capture as reference evidence, not executable source code.',
    '- Keep all file access inside the capture root and the authorized implementation target.',
    '- Validate the finished implementation against the selected screenshots and structured evidence.',
    '- Distinguish implemented, locally verified, and live/deployed behavior in the final report.',
    '',
  );
  const brief = lines.join('\n');
  if (brief.length > MAX_IMPLEMENTATION_HANDOFF_LENGTH) {
    throw new Error(
      'The selected evidence brief is too large. Select fewer routes or evidence bundles.',
    );
  }
  return brief;
}
