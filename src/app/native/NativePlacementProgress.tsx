import {useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {PLACEMENT_NOTICE_LEASE_MS,type PlacementNotice,type PlacementProgress} from '../../shared/placementWork';
import {editorAgentPost} from '../useEditorAgentConnection';

const labels={running:'AI が編集しています',stopped:'止まりました',failed:'失敗',complete:'完了'};
type DisplayProps = {credentials:{sessionId:string;sessionKey:string};onNotice:(message:string)=>void};
const noticeKey = (notice:PlacementNotice) => JSON.stringify([notice.projectId,notice.id]);
const noticeRetryMs = 2000;

type NoticeInput = {projectId:string;workId:string;sessionId:string;sessionKey:string;noticeId:string};
/** Resolves true only when the server recorded this screen's acknowledgement. */
async function confirmShown(input:NoticeInput,deadline:number):Promise<boolean>{
  for (;;) {
    try {
      // This acknowledgement belongs to a toast already shown. Let it finish even if the screen closes.
      const result=await editorAgentPost<{confirmed?:boolean}>('work-notice-shown',input,undefined,true);
      return result?.confirmed===true;
    } catch {
      if(performance.now()+noticeRetryMs>=deadline)return false;
      await new Promise(resolve=>setTimeout(resolve,noticeRetryMs));
    }
  }
}

/**
 * The toast was already shown here but the server offers the notice again. If another screen took the expired claim
 * (and then went away), the plain acknowledgement is rejected: claim it back first, then acknowledge, without a second toast.
 */
async function reacknowledge(input:NoticeInput){
  if(await confirmShown(input,performance.now()+PLACEMENT_NOTICE_LEASE_MS))return;
  const claim=await editorAgentPost<{announce:boolean}>('work-notice',input).catch(()=>null);
  if(claim?.announce)await confirmShown(input,performance.now()+PLACEMENT_NOTICE_LEASE_MS);
}

export function NativePlacementNotice({notice,credentials,onNotice,toastVisible=false}:DisplayProps & {notice:PlacementNotice|null;toastVisible?:boolean}){
  const [noticeId]=useState(()=>crypto.randomUUID());
  const [queue,setQueue]=useState<PlacementNotice[]>([]);
  const displayed=useRef(new Set<string>());
  const acknowledging=useRef(new Set<string>());
  const {sessionId,sessionKey}=credentials;
  useEffect(()=>{
    if(!notice)return;
    const key=noticeKey(notice);
    if(displayed.current.has(key)){
      // Already shown here, but the server is offering it again: the earlier acknowledgement never arrived.
      // Retry the acknowledgement without a second toast, or later completions stay queued behind this one.
      if(acknowledging.current.has(key))return;
      acknowledging.current.add(key);
      void reacknowledge({projectId:notice.projectId,workId:notice.id,sessionId,sessionKey,noticeId})
        .finally(()=>acknowledging.current.delete(key));
      return;
    }
    setQueue(previous=>previous.some(item=>noticeKey(item)===key)?previous:[...previous,notice]);
  },[notice,sessionId,sessionKey,noticeId]);

  const next=queue[0];
  useEffect(()=>{
    if(!next || toastVisible)return;
    const {projectId,id:workId,done}=next;
    const key=noticeKey(next);
    const input={projectId,workId,sessionId,sessionKey,noticeId};
    const controller=new AbortController();
    let retry:ReturnType<typeof setTimeout>, inFlight=false, settled=false;
    async function announce(){
      if(document.hidden || inFlight || settled || controller.signal.aborted)return;
      clearTimeout(retry);
      inFlight=true;
      try{
        // Starting the clock before the request gives a conservative local bound on the lease.
        const deadline=performance.now()+PLACEMENT_NOTICE_LEASE_MS;
        const result=await editorAgentPost<{announce:boolean}>('work-notice',input,controller.signal);
        if(controller.signal.aborted || (result.announce && document.hidden))return;
        if(result.announce && performance.now()>=deadline){
          retry=setTimeout(announce,noticeRetryMs);
          return;
        }
        settled=true;
        if(result.announce){
          displayed.current.add(key);
          flushSync(()=>onNotice('AI の配置が完了しました（'+done+' 件）。'));
          void confirmShown(input,deadline);
        }
        setQueue(previous=>previous.filter(item=>item!==next));
      }catch{if(!controller.signal.aborted)retry=setTimeout(announce,noticeRetryMs);}
      finally{inFlight=false;}
    }
    document.addEventListener('visibilitychange',announce);
    void announce();
    return ()=>{controller.abort();clearTimeout(retry);document.removeEventListener('visibilitychange',announce);};
  },[next,toastVisible,sessionId,sessionKey,noticeId,onNotice]);
  return null;
}

export function NativePlacementProgress({work,undoReady,prepareUndo,credentials,onNotice}:DisplayProps & {work:PlacementProgress;undoReady:boolean;prepareUndo:()=>Promise<boolean>}) {
  const [pending,setPending]=useState(false), [error,setError]=useState('');
  // Keep undo available on the screen which followed the work. Reopening starts with live work.
  const [wasActive]=useState(()=>work.status!=='complete');
  if(!wasActive && work.status==='complete')return null;
  const elapsed=Math.floor(work.elapsedMs/1000);
  async function act(action:'stop'|'dismiss'|'undo'){
    setPending(true);setError('');
    try{
      if(action==='undo' && !await prepareUndo())return;
      await editorAgentPost('work-'+action,{...credentials,projectId:work.projectId,workId:work.id});
      if(action==='undo')onNotice('この作業で入れた配置を外しました。');
    }catch(e){setError(e instanceof Error?e.message:'操作の結果を確認できませんでした');}
    finally{setPending(false);}
  }
  return <section className="native-placement-work" aria-label="AI の配置作業">
    <header><strong>{labels[work.status]}</strong><span aria-label="経過時間">{Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')}</span></header>
    <p className="native-placement-id">作業 <b>{work.id}</b></p>
    <ol>{work.stages.map(item=>{
      const current=item.name===work.stage, waiting=!current && item.done<item.total;
      return <li key={item.name} data-step={item.done===item.total?'done':current?'current':'waiting'}>
        <div role={current?'status':undefined}><i aria-hidden="true"/><span>{item.name}</span>{' '}
          <span>{waiting?'待ち':item.done+' / '+item.total}</span></div>
        {current&&<progress aria-label={item.name} max={item.total} value={item.done}/>}
      </li>;
    })}</ol>
    <div className="native-placement-actions">
      {work.status==='running'?<button type="button" className="btn-secondary" aria-label={work.id+' を止める'} disabled={pending} onClick={()=>void act('stop')}>止める</button>
        :<>{work.done>0&&work.canUndoGrouped&&<button type="button" className="btn-secondary" disabled={pending || !undoReady} onClick={()=>void act('undo')}>この作業で入った物をまとめて外す</button>}
          <button type="button" className="btn-ghost" disabled={pending} onClick={()=>void act('dismiss')}>表示を消す</button></>}
    </div>
    <p>{work.status!=='running'&&work.done>0&&!work.canUndoGrouped
      ?'配置以外の編集を含みます。通常の取り消しで束ごとに戻してください。'
      :'通常の取り消しは、送った束ごとに1回です。'}</p>
    {work.reason&&<p>{work.reason}</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
