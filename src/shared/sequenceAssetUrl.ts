/** Use the same endpoint for source assets in the editor and the render page. */
export function sequenceAssetUrl(projectId: string, assetId: string, component = false): string {
  return `/api/sequence/${component ? 'component' : 'asset'}?${new URLSearchParams({ id: projectId, asset: assetId })}`;
}
