import type { ComponentType } from 'react';

export interface ProjectImportSectionProps {
  open: (id: string) => void;
  onCreated?: () => void;
  onOpenHelp?: () => void;
  /** 鋼のホーム（添削 F6）: 待っている間（idle・知らせ無し）は欄を畳んで出さない。入口はホームの「＋ 新しく作る」のメニュー。 */
  collapsed?: boolean;
  /** 増えるたびに「ファイルを選ぶ」から始める（「＋ 新しく作る」の「Track のファイルを読み込む」）。 */
  openRequest?: number;
}

const sections = import.meta.glob<ComponentType<ProjectImportSectionProps>>('./projectImport/ProjectImportSection.tsx', { eager: true, import: 'default' });
export const ProjectImportSection: ComponentType<ProjectImportSectionProps> | undefined = Object.values(sections)[0];
const projectFormats = import.meta.glob<() => boolean>('./projectImport/ProjectImportSection.tsx', { eager: true, import: 'projectImportPrprojInstalled' });
export const projectImportPrprojUiInstalled = Object.values(projectFormats)[0]?.() ?? false;
