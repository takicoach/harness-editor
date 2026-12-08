import type { EditNotesWorkspacePart } from './editNotesUi';

// Import this bridge in the panel's original slot so its CSS keeps the same order.
const parts = import.meta.glob<EditNotesWorkspacePart>('./editNotesWorkspacePart.ts', { eager: true, import: 'default' });
export const availableEditNotesWorkspace: EditNotesWorkspacePart | undefined = Object.values(parts)[0];
