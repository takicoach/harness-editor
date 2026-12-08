import {randomUUID} from 'node:crypto';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {reframeDocument,type ReframeRatio} from '../../core/sequence/reframe';
import type {SequenceAsset,SequenceDocument} from '../../core/sequence/model';
import {HttpError} from '../http';
import {precheckProjectName} from '../projectCreationChecks';
import {openSequenceAsset} from './assets';
import {createInOwnedDirectory} from './create';
import {isSequenceReferenceFile,registerSequenceReference} from './references';

async function copyAsset(source:string,destination:string,asset:SequenceAsset,signal:AbortSignal) {
  const reference=isSequenceReferenceFile(asset.file);
  const managed=/^\.harness\/(assets|components)\/[a-f0-9]{64}\.[a-z0-9]+$/.test(asset.file);
  // 案件の中の旧形式の素材（public/ の下など、.harness の外）も写す。場所が案件の中の通常のファイルであること・保存時の中身と同じことは
  // openSequenceAsset が確かめる。.harness の中は、素材と部品の決まった場所だけ（複製先の管理ファイルの場所へ書かない）。
  const legacy=!reference&&!managed&&!/^\.harness(\/|$)/i.test(asset.file);
  if(!reference&&!managed&&!legacy)throw new HttpError(422,`「${asset.name}」の保存形式では複製できません。`);
  try {
    const lease=await openSequenceAsset(source,asset,signal,{unresponsiveMs:15_000});
    try{
      if(reference){
        const saved=await registerSequenceReference(destination,lease.path,basename(asset.file),signal,asset.fingerprint);
        if(saved.file!==asset.file)throw new Error('参照先が一致しません');
      }else{
        const target=join(destination,asset.file);
        await mkdir(dirname(target),{recursive:true});
        const file=await open(target,'wx',0o600);
        try{
          await pipeline(lease.handle.createReadStream({start:0,autoClose:false}),file.createWriteStream({flush:true}),{signal});
        }finally{await file.close();}
        if(asset.file.startsWith('.harness/assets/')){
          const {materialFolderId:_folder,...registration}=asset;
          await writeFile(target+'.json',JSON.stringify({format:'harness-asset',version:1,asset:registration})+'\n',{mode:0o600,flag:'wx',flush:true});
        }
      }
      await lease.verify();
    }finally{await lease.close();}
  }catch(error){
    if(signal.aborted)throw error;
    throw new HttpError(422,`素材「${asset.name}」を複製できません。素材の接続と保存先を確認してください。`);
  }
}

export async function createReframedProject(root:string,source:string,document:SequenceDocument,name:string,ratio:ReframeRatio,signal:AbortSignal) {
  let warnings:string[]=[];
  const result=await createInOwnedDirectory(root,name,precheckProjectName,signal,async(directory,id)=>{
    // 案件名（フォルダ名）は日本語を含むので、文書の ID は通常の新規作成と同じく別に作る。
    const copy=reframeDocument(document,randomUUID(),ratio,id);
    warnings=copy.warnings;
    const copied=new Set<string>();
    for(const asset of document.assets){
      if(copied.has(asset.file))continue;
      signal.throwIfAborted();
      await copyAsset(source,directory,asset,signal);
      copied.add(asset.file);
    }
    return copy.document;
  });
  return {...result,warnings};
}
