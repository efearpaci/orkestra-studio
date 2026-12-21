// Pure decision and rollback helpers for session send/queue delivery.
import {restoreQueuedMessages} from './messageQueue'
import type {TurnOutcome} from './manager'
import type {QueuedMessage,Session} from './types'

export type DeliveryAction='inject'|'queue'|'start'|'queue-and-flush'

export type DeliveryInput={
 busy:boolean
 hasQueue:boolean
 canInject:boolean
 modelOrEffortChanged:boolean
}

export function decideDelivery(input:DeliveryInput):DeliveryAction{
 if(input.busy){
  if(input.canInject&&!input.hasQueue&&!input.modelOrEffortChanged){
   return 'inject'
  }
  return 'queue'
 }
 if(input.hasQueue){
  return 'queue-and-flush'
 }
 return 'start'
}

export type PostEnqueueFlushInput={
 running:boolean
 flushing:boolean
 status:Session['status']
 lastOutcome?:TurnOutcome
 closing:boolean
}

export function shouldFlushAfterEnqueue(input:PostEnqueueFlushInput):boolean{
 if(input.closing||input.running||input.flushing)return false
 if(input.status!=='idle')return false
 return input.lastOutcome==='completed'
}

export type TurnSnapshot={
 model:string
 effort:string
 title:string
}

export function restoreAfterPreClaimFailure(
 s:Pick<Session,'queue'|'model'|'effort'|'title'|'error'>,
 item:QueuedMessage,
 prev:TurnSnapshot,
 err:unknown,
):void{
 s.model=prev.model
 s.effort=prev.effort
 s.title=prev.title
 restoreQueuedMessages(s,[item])
 s.error=err instanceof Error?err.message:String(err||'Could not start queued message.')
}
