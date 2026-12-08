import type { ClipContent } from './model';

export function neutralAdjustmentLayer(): Extract<ClipContent, { kind: 'shape' }> {
  return { kind: 'shape', data: { kind: 'rect', x1: 0, y1: 0, x2: 1, y2: 1, color: '#000000', thickness: 'thin', opacity: 0 },
    adjustment: { brightness: 100, saturation: 100, blur: 0 } };
}
