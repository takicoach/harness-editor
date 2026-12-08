/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeSequenceMarkers } from './NativeSequenceMarkers';

afterEach(cleanup);
const props = { notes: [], endFrame: 300, frame: 0, at: 0, fps: 30, canAddAtFrame: true, blocked: false,
  onAdd: vi.fn(async () => true), onUpdate: vi.fn(async () => true), onRemove: vi.fn(async () => true), onSeek: vi.fn(), onClose: vi.fn() };

it('編集指示の無い版（OSS）では「編集指示にも出ます」と書かない', () => {
  render(<NativeSequenceMarkers {...props} sharedWithNotes={false} />);
  expect(screen.queryByText(/編集指示/)).toBeNull();
});

it('編集指示のある版では、マーカーが仕上げの編集指示にも出ると添える', () => {
  render(<NativeSequenceMarkers {...props} sharedWithNotes />);
  expect(screen.getByText('仕上げタブの編集指示にも出ます')).toBeTruthy();
});
