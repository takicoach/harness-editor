import {expect,it} from 'vitest';
import type {SequenceAsset} from '../../core/sequence/model';
import {fixture} from '../../core/sequence/fixtures';
import {rational} from '../../core/sequence/time';
import {filterMaterialRows,materialListRow,materialTimelineUses,moveMaterialColumn,MATERIAL_COLUMNS} from './materialList';

const movie:SequenceAsset={id:'movie',kind:'media',file:'movie.mp4',name:'撮影１０.mp4',fingerprint:'movie',streams:[
  {index:0,kind:'audio',codec:'aac',duration:rational(12)},
  {index:1,kind:'video',codec:'h264',duration:rational(10),width:1920,height:1080,rotation:90,frameRate:rational(30000,1001)},
]};
const image:SequenceAsset={id:'image',kind:'image',file:'poster.png',name:'ポスター',fingerprint:'image',streams:[]};
const audio:SequenceAsset={...movie,id:'audio',file:'voice.wav',name:'撮影２.wav',streams:movie.streams.slice(0,1)};

it('shows the video stream metadata, image dimensions, and use counts without inventing absent values',()=>{
  expect(materialListRow(movie,2)).toMatchObject({type:'video',duration:10,size:[1080,1920],fps:30000/1001,usage:2});
  expect(materialListRow(audio,0)).toMatchObject({type:'audio',duration:12,size:null,fps:null,usage:0});
  expect(materialListRow(image,1,[1600,900])).toMatchObject({type:'image',duration:null,size:[1600,900],fps:null,usage:1});
});

it('formats the second line from stored streams and the loaded image dimensions',()=>{
  const clip={...movie,streams:[movie.streams[0]!,{...movie.streams[1]!,codec:'hevc'}]};
  expect(materialListRow(clip,2).specification).toBe('1080 × 1920 HEVC');
  expect(materialListRow(movie,2).specification).toBe('1080 × 1920 H.264');
  for(const [channels,layout] of [[1,'モノラル'],[2,'ステレオ'],[6,'6 ch']] as const){
    const sound={...audio,streams:[{...audio.streams[0]!,sampleRate:44100,channels}]};
    expect(materialListRow(sound,0).specification).toBe(`44.1 kHz ${layout}`);
  }
  expect(materialListRow(audio,0).specification).toBe('—');
  expect(materialListRow(image,1).specification).toBe('—');
  expect(materialListRow(image,1,[1600,900]).specification).toBe('1600 × 900');
  expect(materialListRow({...image,kind:'lut'},0).specification).toBe('LUT');
});

it('combines normalized name and type filters, sorts numerically, and keeps unknown values last',()=>{
  const rows=[materialListRow(movie,2),materialListRow(image,0),materialListRow(audio,4)];
  const ids=(matches:typeof rows)=>matches.map(row=>row.asset.id);
  expect(ids(filterMaterialRows(rows,'撮影2','audio',null))).toEqual(['audio']);
  expect(ids(filterMaterialRows(rows,'','',{column:'duration',direction:'desc'}))).toEqual(['audio','movie','image']);
  expect(ids(filterMaterialRows(rows,'撮影','',{column:'name',direction:'asc'}))).toEqual(['audio','movie']);
});

it('moves columns without dropping any and leaves boundary moves alone',()=>{
  expect(moveMaterialColumn(MATERIAL_COLUMNS,'duration',-1)).toEqual(['duration','name','size','fps','type','usage']);
  expect(moveMaterialColumn(MATERIAL_COLUMNS,'name',-1)).toBe(MATERIAL_COLUMNS);
});

it('counts the placed video, audio and LUT uses without counting the source reference behind a caption',()=>{
  const doc=fixture();
  const video=doc.clips.find(clip=>clip.content.kind==='video')!;
  const audio=doc.clips.find(clip=>clip.content.kind==='audio')!;
  if(video.content.kind!=='video'||audio.content.kind!=='audio')throw new Error('Expected audiovisual fixture.');
  doc.clips=[{...video,visual:{...video.visual!,lut:{assetId:'color-lut',intensity:1}}},audio,
    {...doc.clips.find(clip=>clip.content.kind==='telop')!,anchor:{kind:'source',role:'speech',clipOccurrenceId:audio.id,
      sourceAssetId:audio.content.assetId,sourceStart:rational(0),sourceEnd:rational(1)}}];
  expect(materialTimelineUses(doc)).toEqual(new Map([[video.content.assetId,2],['color-lut',1]]));
});
