/** Win32 interprets these names as devices even when they have an extension. */
export function isWindowsDeviceName(component: string): boolean {
  const stem = component.split('.', 1)[0]!.replace(/ +$/, '');
  return /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/iu.test(stem);
}

/** A single file or directory name that can be created without Win32 aliasing it. */
export function isWindowsPathComponent(component: string): boolean {
  return !!component && !/[<>:"/\\|?*\u0000-\u001f]/u.test(component) &&
    !/[ .]$/u.test(component) && !isWindowsDeviceName(component);
}

/** Normalize the two extended-length spellings of regular DOS and UNC paths. */
export function stripWindowsPathPrefix(path: string): string {
  if (/^\\\\\?\\[a-z]:\\/i.test(path)) return path.slice(4);
  if (/^\\\\\?\\UNC\\/i.test(path)) return '\\\\' + path.slice(8);
  return path;
}
