import {parseDocument, DomUtils, ElementType} from 'htmlparser2';
import {parseSync, Visitor} from 'rolldown/utils';

// Build and audit use the same explicit ordered list. Keep dynamic lookups by id.
export function labels(html) {
  const document = parseDocument(html);
  const template = DomUtils.getElementById('labels',document.children);
  if (template?.name !== 'template') throw Error('Missing label template');
  const seen = new Map();
  const keys = template.children.filter(node=>node.type==='tag').map(node=>{
    const {id,'data-ko':ko,'data-en':en}=node.attribs;
    if (!id?.startsWith('text-') || !ko || en == null) throw Error('Invalid label '+id);
    const pair = JSON.stringify([ko,en]);
    if (seen.has(pair)) throw Error('Duplicate translations '+seen.get(pair)+' and '+id);
    seen.set(pair,id);
    return id.slice(5);
  });
  if (!keys.length || new Set(keys).size !== keys.length) throw Error('Invalid label list');
  const ids=[];
  function visit(parent){
    for(const node of parent.children) {
      if(!ElementType.isTag(node))continue;
      if(node.attribs.id)ids.push(node.attribs.id);
      if(node.name!=='template')visit(node);
    }
  }
  visit(document);
  if(new Set(ids).size!==ids.length)throw Error('Duplicate element id');
  return {keys,ids};
}

export function compileLabels(code,{keys,ids}) {
  const {program,errors} = parseSync('source.ts',code);
  if (errors.length) throw errors[0];
  const edits=[];
  new Visitor({
    CallExpression(node) {
      const arg=node.arguments[0];
      if(node.callee.type!=='Identifier'||arg?.type!=='Literal'||typeof arg.value!=='string')return;
      const name=node.callee.name;
      if(!['id','input','setText','labelText'].includes(name))return;
      const index=(name==='labelText'?keys:ids).indexOf(arg.value);
      if(index<0)throw Error('Unknown label '+arg.value);
      edits.push([arg.start,arg.end,index]);
    },
  }).visit(program);
  for(const [start,end,index] of edits.sort((a,b)=>b[0]-a[0]))code=code.slice(0,start)+index+code.slice(end);
  return code;
}
