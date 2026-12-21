// Shared message-queue state helpers and badge labels (pure TS, no Node-only imports).
import type {QueuedMessage,Session} from './types'

export const MAX_QUEUED_MESSAGES=50
export const DELIVERED_BADGE='Delivered to running agent'
export const QUEUED_BADGE='Queued'
export const QUEUED_PAUSED_BADGE='Queued (paused)'

export function enqueueMessage(
 s:Pick<Session,'queue'>,
 item:QueuedMessage,
 maxItems=MAX_QUEUED_MESSAGES,
):{ok:true;item:QueuedMessage}|{ok:false;error:string}{
 const list=s.queue?s.queue:[]
 if(list.length>=maxItems){
  return {ok:false,error:`Queue full (maximum ${maxItems} messages). Wait or remove a queued message first.`}
 }
 const copy:QueuedMessage={
  ...item,
  ...(item.images?.length?{images:[...item.images]}:{}),
 }
 s.queue=[...list,copy]
 return {ok:true,item:copy}
}

export function removeQueuedMessage(
 s:Pick<Session,'queue'>,
 messageId:string,
):boolean{
 const list=s.queue
 if(!list||list.length===0)return false
 const next=list.filter(item=>item.id!==messageId)
 if(next.length===list.length)return false
 s.queue=next.length>0?next:undefined
 return true
}

export function drainQueuedMessages(s:Pick<Session,'queue'>):QueuedMessage[]{
 const list=s.queue
 if(!list||list.length===0){
  s.queue=undefined
  return []
 }
 s.queue=undefined
 return [...list]
}

export function shiftQueuedMessage(s:Pick<Session,'queue'>):QueuedMessage|undefined{
 const list=s.queue
 if(!list||list.length===0){
  s.queue=undefined
  return undefined
 }
 const [first,...rest]=list
 s.queue=rest.length>0?rest:undefined
 return first
}

export function restoreQueuedMessages(
 s:Pick<Session,'queue'>,
 items:readonly QueuedMessage[],
):void{
 if(items.length===0)return
 const existing=s.queue||[]
 s.queue=[...items,...existing]
}
