import type { SequenceLabelColor } from './model';

export const CLIP_LABEL_COLORS = {
  slate: { label: '青みの灰', swatch: '#8397ac' },
  sky: { label: '水色', swatch: '#55a6de' },
  violet: { label: 'すみれ', swatch: '#9a80d6' },
  rose: { label: 'ローズ', swatch: '#d77c9e' },
  coral: { label: '珊瑚色', swatch: '#db8468' },
  amber: { label: '琥珀色', swatch: '#c59a45' },
  leaf: { label: '若草', swatch: '#82ab5b' },
  teal: { label: '青緑', swatch: '#48aaa2' },
} as const satisfies Record<SequenceLabelColor, { label: string; swatch: string }>;
