/**
 * ReelNode - protocolPromptCompiler.js
 * Deep-reference P0: compile protocol-neutral cuts to H3 Ref2VA / Seedance / Flow.
 * Rules: frame prompts may name characters; video body must use generic identity
 * (no character names outside dialogue), Seedance body carries no timecodes/ids,
 * always append no-subtitle constraint, twin-ban when >=2 people on screen.
 */
function clean(v){return typeof v==='string'?v.trim():v==null?'':String(v).trim();}
function namesOf(cut,opts){return [...(opts.characterNames||[]),...(cut.characters||[]).map(c=>typeof c==='string'?c:c?.name)].map(clean).filter(Boolean);}
export function stripCharacterNames(text='',names=[]){
  let out=clean(text);
  for(const n of names) out=out.split(n).join('the character');
  return out.replace(/@\S+/g,'the character');
}
export function validateVideoBodyNoNames(text='',names=[]){
  const outside=clean(text).replace(/<d>[\s\S]*?<\/d>/g,'').replace(/\{[^}]*\}/g,'');
  const hits=names.filter(n=>n&&outside.includes(n));
  return {ok:hits.length===0,hits};
}
export function compileH3Ref2VA(cut={},opts={}){
  const names=namesOf(cut,opts);
  const dialogue=clean(cut.dialogue);
  const body=stripCharacterNames(cut.action||cut.visual||'',names);
  const refs=Array.isArray(opts.referenceImages)?opts.referenceImages:[];
  if(refs.length>9) throw new Error(`H3 Ref2VA reference images ${refs.length} exceeds cap 9`);
  const subjects=names.length?names.map((n,i)=>`<Subject ${i+1}> generic identity reference, appears in [Shot 1]`).join('\n'):'<Subject 1> generic identity reference, appears in [Shot 1]';
  const dlg=dialogue?` <d>[Chinese] ${dialogue.replace(/^[^：:]+[：:]/,'').replace(/[“”「」]/g,'')} </d>`:'';
  const twin=(cut.characters?.length||0)>=2?' No identical twins: every person must differ in face, outfit and accessories.':'';
  const prompt=[
    'subject_definitions:',subjects,
    'summary:','[reference generation] A single continuous shot.',
    'retention_analysis:','fully_preserved: identity, outfit, scene anchors.',
    'detailed_description:',`[Shot 1] ${body}${dlg}${twin} No subtitles, no on-screen text.`,
    'overall_soundscape:',clean(cut.sfx)||'Natural ambient sound.',
    'non_diegetic_music:',clean(cut.bgm)||'N/A',
  ].join('\n');
  return {protocol:'h3-ref2va',prompt,validation:validateVideoBodyNoNames(prompt,names)};
}
export function compileSeedance(cut={},opts={}){
  const names=namesOf(cut,opts);
  let body=stripCharacterNames(cut.action||cut.visual||'',names)
    .replace(/\d+\s*[-~]\s*\d+\s*秒/g,'').replace(/【镜头\d+】/g,'')
    .replace(/@\S+/g,'').replace(/[{}<>（）]/g,'');
  const dialogue=clean(cut.dialogue).replace(/^[^：:]+[：:]/,'').replace(/[“”「」]/g,'');
  const twin=(cut.characters?.length||0)>=2?'，视频全程禁止出现外形、着装、配饰完全一致的人物':'';
  const prompt=`【镜头1】${body}${dialogue?` {${dialogue}}`:''} <${clean(cut.sfx)||'环境音'}> （${clean(cut.bgm)||'无配乐'}）【约束】保持无字幕，避免生成任何文字或字幕${twin}`;
  return {protocol:'seedance',prompt,validation:validateVideoBodyNoNames(prompt,names)};
}
export function compileFlow(cut={},opts={}){
  const dialogue=clean(cut.dialogue);
  const twin=(cut.characters?.length||0)>=2?' 禁止双胞胎：同框人物外形着装必须不同。':'';
  return {protocol:'flow',prompt:`${clean(cut.action||cut.visual)}${dialogue?` 对白：${dialogue}`:''} 无字幕无水印。${twin}`.trim(),
    validation:{ok:true,hits:[]}};
}
export function compileVideoPrompt(cut={},opts={}){
  const p=clean(opts.protocol||opts.targetEngine||'flow').toLowerCase();
  if(p.includes('h3')) return compileH3Ref2VA(cut,opts);
  if(p.includes('seedance')) return compileSeedance(cut,opts);
  return compileFlow(cut,opts);
}
export function validateVoiceReferences(text='',boundCharacters=[]){
  const bound=new Set(boundCharacters.map(c=>clean(typeof c==='string'?c:c?.name||c?.characterId)));
  const refs=[...clean(text).matchAll(/#([^\s#，。；、]+)/g)].map(m=>m[1]).filter(r=>!/^\d+$/.test(r));
  const missing=refs.filter(r=>!bound.has(r));
  return {ok:missing.length===0,refs,missing};
}
export const FRAME_CONSTRAINT='No text, no watermark, no borders — a single clean full-bleed frame.';
/** Pure anti-split/collage negative prompt (layout only — zero NSFW/safety terms mixed in). */
export const ANTI_SPLIT_NEGATIVE_PROMPT='split panels, side-by-side layout, collage, diptych, triptych, grid layout, multiple panels, comparison view, composite image, two images in one frame';
