/** @vitest-environment jsdom */
import {afterEach,expect,it,vi} from 'vitest';
import {NativePreviewBridge} from './previewBridge';
import type {PreviewHitSnapshot} from './hitMeasurement';

afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();});
it('passes the draw serial through, adds the iframe viewport, and returns null after dispose',()=>{
  const mount=document.createElement('div');document.body.append(mount);
  const bridge=new NativePreviewBridge(mount,'project'),frame=mount.querySelector('iframe')!,view=frame.contentWindow!;
  const snapshot:PreviewHitSnapshot={documentId:'doc',revision:2,frame:9,drawSerial:5,resolution:{width:640,height:360},items:[]};
  const received:unknown[]=[];
  view.harnessNativeMeasureHits=request=>{received.push(request);return snapshot;};view.harnessNativeDrawSerial=()=>5;
  vi.spyOn(frame,'getBoundingClientRect').mockReturnValue({left:10,top:20,width:320,height:180} as DOMRect);
  expect(bridge.drawSerial()).toBe(5);
  expect(bridge.measureHits({documentId:'doc',revision:2,frame:9,drawSerial:5})).toEqual({...snapshot,viewport:{left:10,top:20,width:320,height:180}});
  expect(received).toEqual([{documentId:'doc',revision:2,frame:9,drawSerial:5}]);
  view.harnessNativeMeasureHits=()=>null;expect(bridge.measureHits({documentId:'doc',revision:2,frame:9,drawSerial:5})).toBeNull();
  bridge.dispose();expect(bridge.drawSerial()).toBeNull();expect(bridge.measureHits({documentId:'doc',revision:2,frame:9,drawSerial:5})).toBeNull();
});
