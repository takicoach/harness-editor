import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { ownershipCut, ownershipMoved } from './rippleOwnershipV2.fixture';
import { serializeSequence } from './validate';
import { parseSequence as oldParse, serializeSequence as oldSerialize } from './__fixtures__/ownership-v1-reader/reader.mjs';

const folder = new URL('./__fixtures__/ownership-v1-documents/', import.meta.url);
const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
it('pins legitimate BASE production completion1/scope1 outputs and frozen-reader provenance', async () => {
  const readerHash = hash(await readFile(new URL('./__fixtures__/ownership-v1-reader/reader.mjs', import.meta.url)));
  expect(readerHash).toBe('d7bc572f61847f82eb6dca8276c5454b35af41520d52bb3d19846406f50a0365');
  if (process.env.CAPTURE_OWNERSHIP_V1 === '1') {
    await mkdir(folder, { recursive: true });
    const documents: Record<string, { sha256: string; construction: string }> = {};
    for (const [name, doc, construction] of [
      ['cut', ownershipCut(), 'ownershipCut(): ownershipInput register/upgrade/upgrade-operations; scopedCut(30,60,[bgm])'],
      ['moved-right', ownershipMoved('right'), 'ownershipMoved(right): ownershipCut(); move right audio +30, linked:false'],
      ['moved-whole', ownershipMoved('whole'), 'ownershipMoved(whole): ownershipCut(); move both audio +30, linked:false'],
    ] as const) {
      const bytes = serializeSequence(doc);
      expect(doc.rippleCompletion?.version).toBe(1);
      expect(oldSerialize(oldParse(bytes))).toBe(bytes);
      await writeFile(new URL(`${name}.json`, folder), bytes, { flag: 'wx' });
      documents[`${name}.json`] = { sha256: hash(bytes), construction };
    }
    await writeFile(new URL('provenance.json', folder), JSON.stringify({ baseline: '4b623a4bff249f4f6b3f9589423e5c8c55641dc8', readerHash, documents }, null, 2) + '\n', { flag: 'wx' });
  }
  const provenance = JSON.parse(await readFile(new URL('provenance.json', folder), 'utf8'));
  expect(provenance.baseline).toBe('4b623a4bff249f4f6b3f9589423e5c8c55641dc8');
  expect(provenance.readerHash).toBe(readerHash);
  for (const [name, value] of Object.entries(provenance.documents) as [string, { sha256: string }][]) {
    const bytes = await readFile(new URL(name, folder), 'utf8');
    expect(hash(bytes)).toBe(value.sha256);
    expect(oldSerialize(oldParse(bytes))).toBe(bytes);
  }
});
