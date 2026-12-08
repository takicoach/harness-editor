const formats = import.meta.glob<boolean>('./projectExportFormat.paid.ts', { eager: true, import: 'default' });
export const projectExportPrprojInstalled = () => formats['./projectExportFormat.paid.ts'] === true;
