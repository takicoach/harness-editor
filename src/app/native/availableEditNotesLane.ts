import type { EditNotesLanePart } from './editNotesUi';

const parts = import.meta.glob<EditNotesLanePart>('./NativeEditNotesLane.tsx', { eager: true, import: 'default' });
export const availableEditNotesLane: EditNotesLanePart | undefined = Object.values(parts)[0];
