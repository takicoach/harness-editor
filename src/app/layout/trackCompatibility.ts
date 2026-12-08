export interface ExchangeFormats {
  xml?: unknown;
  prproj?: unknown;
}

export interface TrackCompatibility {
  layout(value: unknown): 'track' | 'track-only' | undefined;
  keys(record: Record<string, unknown>): unknown;
  step(id: string): string;
  importFormats(record: Record<string, unknown>): ExchangeFormats | undefined;
  exportFormats(record: Record<string, unknown>): ExchangeFormats | undefined;
  importStepId: string;
  importSelector: string;
  importHelpTopic: string;
}

const parts = import.meta.glob<TrackCompatibility>('./trackCompatibility.paid.ts', { eager: true, import: 'default' });
export const trackCompatibility = Object.values(parts)[0];
