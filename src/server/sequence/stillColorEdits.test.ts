import {expect,it} from 'vitest';
import {DEFAULT_COLOR_GRADE} from '../../core/colorGrade';
import {stillColorGrade} from '../../core/sequence/renderExtras';
import {applySequenceCommand} from '../../core/sequence/commands';
import {applyNativeAgentEdit} from '../../core/sequence/nativeAgentCommands';
import {parseSequence,serializeSequence} from '../../core/sequence/validate';
import {editorChangeSetSchema} from '../../shared/editorCommands';
import {buildImageDocument} from './createDocuments';
import {editRequest} from './editRequest';

it('applies the same still curves and LUT through the inspector HTTP command and the CLI/AI change set, then reopens the document',()=>{
  const doc=buildImageDocument('画像',[{asset:{id:'art',kind:'image',name:'art.png',file:'art.png',fingerprint:'art',streams:[]},name:'art'}],undefined);
  doc.assets.push({id:'cube',kind:'lut',name:'input.cube',file:'input.cube',fingerprint:'cube',streams:[]});
  const clip=doc.clips[0]!, curves={luma:[{x:0,y:8},{x:40,y:62},{x:100,y:98}],blue:[{x:0,y:2},{x:100,y:90}]};
  const lut={assetId:'cube',intensity:.375};
  const visual={...clip.visual!,colorGrade:{...DEFAULT_COLOR_GRADE,curves},lut};
  const body={sessionId:'s',executionId:'e',expectedRevision:0,command:{type:'update-clip',clipId:clip.id,patch:{visual}}};
  const {command}=editRequest(body);
  if(command.type!=='update-clip')throw Error('expected update-clip');
  const fromUi=applySequenceCommand(doc,command);
  const changeSet=editorChangeSetSchema.parse({schemaVersion:1,projectId:'p',operationId:'op',baseRevision:'0',changes:[],
    sequence:{documentId:doc.id,commands:[{type:'update-clip-visual',clipId:clip.id,patch:{colorGrade:{curves},lut}}]}});
  expect(applyNativeAgentEdit(doc,changeSet.sequence).clips).toEqual(fromUi.clips);
  expect(parseSequence(serializeSequence(fromUi)).clips[0]?.visual).toEqual(visual);
});

it('preserves red after a second single-channel green edit', () => {
  const doc = buildImageDocument('画像', [{asset:{id:'art',kind:'image',name:'art.png',file:'art.png',fingerprint:'art',streams:[]},name:'art'}], undefined);
  const red = [{x:0,y:10},{x:100,y:80}], green = [{x:0,y:20},{x:100,y:90}];
  const commands = [{red}, {green}].map(curves => ({type:'update-clip-visual',clipId:doc.clips[0]!.id,patch:{colorGrade:{curves}}}));
  const changes = editorChangeSetSchema.parse({schemaVersion:1,projectId:'p',operationId:'op',baseRevision:'0',changes:[],
    sequence:{documentId:doc.id,commands}});
  const result = applyNativeAgentEdit(doc, changes.sequence);
  expect(parseSequence(serializeSequence(result)).clips[0]!.visual?.colorGrade?.curves).toEqual({red,green});
});

it('clears all curve channels on an explicit empty patch while retaining brightness', () => {
  const doc = buildImageDocument('画像', [{asset:{id:'art',kind:'image',name:'art.png',file:'art.png',fingerprint:'art',streams:[]},name:'art'}], undefined);
  const clipId = doc.clips[0]!.id, points = [{x:0,y:5},{x:100,y:90}];
  const commands = [{brightness:-20,curves:{luma:points, red:points, green:points, blue:points}}, {curves:{}}]
    .map(colorGrade => ({type:'update-clip-visual',clipId,patch:{colorGrade}}));
  const changes = editorChangeSetSchema.parse({schemaVersion:1,projectId:'p',operationId:'op',baseRevision:'0',changes:[],
    sequence:{documentId:doc.id,commands}});
  const result = applyNativeAgentEdit(doc, changes.sequence);
  expect(parseSequence(serializeSequence(result)).clips[0]!.visual?.colorGrade).toEqual({...DEFAULT_COLOR_GRADE,brightness:-20,curves:{}});
});

it('consolidates an older image paste when changing brightness through the CLI',()=>{
  const doc=buildImageDocument('画像',[{asset:{id:'art',kind:'image',name:'art.png',file:'art.png',fingerprint:'art',streams:[]},name:'art'}],undefined);
  const clip=doc.clips[0]!,curves={red:[{x:0,y:0},{x:100,y:70}]};
  clip.visual={...clip.visual!,colorGrade:{...DEFAULT_COLOR_GRADE,brightness:5,curves},
    look:{grade:{brightness:10,contrast:15,saturation:8,temperature:0},edge:{width:2,color:'#ffffff'}}};
  const input={documentId:doc.id,commands:[{type:'update-clip-visual',clipId:clip.id,patch:{colorGrade:{brightness:35}}}]};
  const changed=parseSequence(serializeSequence(applyNativeAgentEdit(doc,input))).clips[0]!.visual!;
  expect(stillColorGrade(changed)).toMatchObject({brightness:35,contrast:15,saturation:8,curves});
  expect(changed.look).toEqual({edge:{width:2,color:'#ffffff'}});
});
