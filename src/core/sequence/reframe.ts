import {DEFAULT_MAIN_LAYOUT} from '../mainLayout';
import {hasMotionEffect,resolveMotion} from '../motion';
import {DEFAULT_TEXT_APPEARANCE,type ClipVisual,type SequenceClip,type SequenceDocument} from './model';

export const REFRAME_FORMATS={'9:16':{width:1080,height:1920},'1:1':{width:1080,height:1080},'4:5':{width:1080,height:1350}} as const;
export type ReframeRatio=keyof typeof REFRAME_FORMATS;

const center=()=>({x:0,y:0});
const defaultVisual=():ClipVisual=>({layout:{...DEFAULT_MAIN_LAYOUT,position:center()},opacity:1,keyframes:[]});
const titleMargin=(length:number)=>Math.round(length*.055);

/** 動き方（プリセット・カスタム・キー）が、再生中に 100% より小さい拡大率を通るか（再生時と同じ解決で開始・終了・各キーを見る）。 */
function motionShrinks(visual:ClipVisual):boolean {
  const motion=visual.motion;
  if(!hasMotionEffect(motion))return false;
  const base={x:visual.layout.position.x,y:visual.layout.position.y,scale:visual.layout.scale,rotation:visual.layout.rotation,opacity:visual.opacity};
  if(motion.keys?.length)return motion.keys.some(key=>(key.scale??base.scale)<1);
  const {from,to}=resolveMotion(motion,base);
  return from.scale<1||to.scale<1;
}

/** id は文書の ID（英数字）、name は案件名（表示名。日本語可）。 */
export function reframeDocument(source:SequenceDocument,id:string,ratio:ReframeRatio,name:string=id):{document:SequenceDocument;warnings:string[]} {
  const document=structuredClone(source),resolution={...REFRAME_FORMATS[ratio]},warnings:string[]=[];
  const changeText=(clip:SequenceClip)=>{
    const content=clip.content;
    if(content.kind!=='title'&&content.kind!=='telop')return;
    const visual=clip.visual??=defaultVisual(), previous=visual.layout.position;
    const clamp=(y:number)=>Math.max(-.3,Math.min(.3,y));
    visual.layout.position={x:0,y:clamp(previous.y)};
    const widthRatio=Math.min(1,resolution.width/source.resolution.width);
    let size:number, custom=false;
    if(content.kind==='title'){
      size=Math.max(1,Math.round(content.style.fontSize*widthRatio));
      content.style={...content.style,left:titleMargin(resolution.width),top:titleMargin(resolution.height),fontSize:size};
    }else {
      if(content.data.position)content.data.position={x:0,y:clamp(content.data.position.y)};
      custom=content.textMode==='component'||(content.textMode===undefined&&!content.appearance);
      const appearance=content.appearance??DEFAULT_TEXT_APPEARANCE;
      size=Math.max(1,Math.round(appearance.fontSize*widthRatio));
      if(!custom)content.appearance={...appearance,fontSize:size,box:{anchor:appearance.box?.anchor??'bottom',width:.85}};
    }
    const lines=content.data.text.split('\n'), longest=lines.reduce((max,line)=>Math.max(max,Array.from(line).length),0);
    if(custom||longest*size>resolution.width*.85||lines.length*size*1.4>resolution.height*.7||
      Math.abs(previous.y)>.3||visual.layout.scale>1||visual.propertyKeyframes?.position?.length||visual.keyframes.some(key=>key.value.position))
      warnings.push(`「${clip.name}」は新しい画面からはみ出していないか確認してください。`);
  };
  for(const clip of document.clips){
    if(clip.content.kind==='video'||clip.content.kind==='image'){
      const visual=clip.visual??=defaultVisual();
      // 全画面を基準にすると、縮小した素材でも縦横比によって片側が画面からはみ出す。
      const scaleKeys=visual.propertyKeyframes?.scale??visual.keyframes;
      if(visual.layout.scale<1||scaleKeys.some(key=>key.value.scale!==undefined&&key.value.scale<1)||motionShrinks(visual)){
        if(visual.frameFill){
          delete visual.frameFill;
          warnings.push(`「${clip.name}」は小さい配置を保つため、画面いっぱいの切り出しを解除しました。`);
        }
        continue;
      }
      visual.frameFill=true;
      visual.layout.position=center();
      if(clip.content.kind==='image'&&clip.content.style&&clip.content.style!=='plain'){
        clip.content.style='plain';
        warnings.push(`「${clip.name}」の画像スタイルを全画面向けに変更しました。`);
      }
    }else changeText(clip);
  }
  return {document:{...document,id,name,revision:0,resolution,sequenceFormatFixed:true},warnings};
}
