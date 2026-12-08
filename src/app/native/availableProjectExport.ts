import type { ComponentType, Dispatch, SetStateAction } from 'react';
import type { SequenceDocument } from '../../core/sequence/model';

interface ProjectFold {
  bodyId: string; expanded: boolean; busy: boolean;
  setExpanded: Dispatch<SetStateAction<boolean>>; setBusy: Dispatch<SetStateAction<boolean>>;
}
interface ProjectExportUi {
  NativeProjectExportControl: ComponentType<{ projectId: string; sequence?: SequenceDocument; disabled: boolean; save(): Promise<boolean>;
    fold: ProjectFold; claimPaidOffer?(): boolean }>;
  ProjectExportToggle: ComponentType<{ fold: ProjectFold }>;
  useProjectFold(): ProjectFold;
  projectExportPrprojInstalled(): boolean;
}
const parts = import.meta.glob<ProjectExportUi>('./projectExportControl.paid.ts', { eager: true });
export const projectExportUi: ProjectExportUi | undefined = Object.values(parts)[0];
