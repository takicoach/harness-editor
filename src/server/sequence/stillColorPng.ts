// iCCP chunk containing Little CMS's standard matrix/TRC sRGB profile.
// Generated with cmsCreate_sRGBProfile. The profile's cprt tag permits free use.
const SRGB_CHUNK = Buffer.from('AAABb2lDQ1BzUkdCAAB4nHWROUsDURSFvyRqxERSaOFWpIgiaEAUxFJjkSaIRAWjNslkE7IMMwkSbAUbi4CFaONW+A+0FWwVBEERRKwt3RoJ432JkCDxDW/ux3nvXO6cAXsoo2XNlmnI5gpGOBjwLkdWvM5XXPTSxgj9Uc3UZ+bnQ/y7vu6xqXrnV73+v9d0ueIJUwNbu/CkphsFYZmG0EZBV7wj3K2lo3HhI+FRQwYUvlZ6rMYvilM1/lBsLIZnwa56elMNHGtgLW1khYeFfdlMUfudR32JO5FbWpDaJ3sAkzBBAniJUWSdDAX8UnOSWXPfWNU3R148mrx1ShjiSJEW76ioRemakJoUPSFPhpLK/W+eZnJivNbdHYDWZ8t6HwTnLlTKlvV9bFmVE3A8wWWu7s9LTlOfopfrmu8QPFtwflXXYntwsQ09j3rUiFYlh2x7MglvZ9AZga5b6FitZfV7zukDLG7KL7qB/QMYkvuetR8tJmgeMlimDw==', 'base64');

/** Keep the original pixel data and replace any conflicting PNG colour declaration. */
function colorChunks(png: Buffer, tagged: boolean): Buffer {
  const chunks = [png.subarray(0, 8)];
  for (let offset = 8; offset < png.length;) {
    const end = offset + png.readUInt32BE(offset) + 12;
    if (end > png.length) throw new Error('PNG の色の情報を保存できません');
    const name = png.toString('ascii', offset + 4, offset + 8);
    if (!['iCCP', 'sRGB', 'gAMA', 'cHRM', 'cICP'].includes(name)) chunks.push(png.subarray(offset, end));
    if (tagged && name === 'IHDR') chunks.push(SRGB_CHUNK);
    offset = end;
  }
  return Buffer.concat(chunks);
}

export const tagSrgbPng = (png: Buffer) => colorChunks(png, true);
export const untagPng = (png: Buffer) => colorChunks(png, false);
