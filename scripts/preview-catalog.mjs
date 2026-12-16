import {chatContract} from '../adapters/chatgpt-contract.ts';
import {draftPolicy} from '../adapters/chatgpt.ts';

export const previewGroups=['https://chatgpt.com/','https://gemini.google.com/app'].map((url,i)=>{
  const policy={...draftPolicy,url,id:i?'gemini-preview':'chat-preview',revision:'1',
    storage:i?'localStorage':'indexedDB',reviewed:'2026-12-17',evidence:'benchmarks/ego-llm-v1.52.md'};
  const contract=i?{...chatContract,storage:'localStorage',completion:'return',
    nativeDelayMs:300,allowedDelaysMs:[600,900],minimumWriteBytes:4096}:chatContract;
  return {browser:'chrome',origin:new URL(url).origin,items:[{policy,contract,
    factory:i?'createLiveGemini':'createLiveChat',runtime:i?'adapters/live-gemini.ts':'adapters/live-chat.ts'}]};
});