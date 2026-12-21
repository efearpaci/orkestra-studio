'use client'
import {useEffect,useId,useState} from 'react'
import {
 buildCustomModelOption,
 effortOptionsForModel,
 modelSourceBadge,
 offlineManagers,
 recallEffortForModel,
 validateCustomModelId,
} from './models'
import type {Manager,ManagerModel,ModelEffortMemory,Provider} from './types'

export const CUSTOM_MODEL_VALUE='__custom__'

export type ModelPickerValue={
 provider:Provider
 model:string
 effort:string
 customModel?:boolean
}

export type ModelPickerProps={
 managers:readonly Manager[]
 value:ModelPickerValue
 onChange:(next:ModelPickerValue,memoryPatch?:ModelEffortMemory)=>void
 effortMemory?:ModelEffortMemory
 lockProvider?:boolean
 providerReadOnlyLabel?:string
 disabled?:boolean
 compact?:boolean
 idPrefix?:string
 testIdPrefix?:string
 providerLabel?:string
 modelLabel?:string
 effortLabel?:string
 showDiscoveryNote?:boolean
 allowUnavailableProvider?:boolean
}

export type ModelPickerCustomState={
 active:boolean
 draft:string
 provider:Provider
 model:string
 customModel:boolean
}

export function resolveModelPickerCustomState(
 prev:ModelPickerCustomState,
 value:Pick<ModelPickerValue,'provider'|'model'|'customModel'>,
 isListed:boolean,
):{propsChanged:boolean;active:boolean;draft:string}{
 const propCustom=Boolean(value.customModel)
 const propsChanged=prev.provider!==value.provider
  ||prev.model!==value.model
  ||prev.customModel!==propCustom
 if(!propsChanged){
  return {propsChanged:false,active:prev.active,draft:prev.draft}
 }
 const active=Boolean(propCustom&&!isListed)
 return {
  propsChanged:true,
  active,
  draft:active?value.model:'',
 }
}

function getEffectiveManagers(managers:readonly Manager[]):Manager[]{
 if(managers&&managers.length>0)return [...managers]
 return offlineManagers({})
}

function optionSourceSuffix(m:ManagerModel):string{
 if(m.source==='discovered')return ' (confirmed)'
 if(m.source==='custom')return ' (custom)'
 return ' (fallback)'
}

export function ModelPicker({
 managers:rawManagers,
 value,
 onChange,
 effortMemory,
 lockProvider=false,
 providerReadOnlyLabel,
 disabled=false,
 compact=false,
 idPrefix,
 testIdPrefix,
 providerLabel='Provider',
 modelLabel='Model',
 effortLabel='Effort',
 showDiscoveryNote=true,
 allowUnavailableProvider=true,
}:ModelPickerProps){
 const autoId=useId()
 const prefix=idPrefix||autoId
 const providerId=`${prefix}-provider`
 const modelId=`${prefix}-model`
 const customInputId=`${prefix}-custom-model`
 const customErrId=`${prefix}-custom-err`
 const effortId=`${prefix}-effort`

 const managers=getEffectiveManagers(rawManagers)
 const mgr=managers.find(m=>m.provider===value.provider)
 const models=mgr?.models||[]
 const isListed=Boolean(value.model&&models.some(m=>m.id===value.model))
 const propCustom=Boolean(value.customModel)
 const [customState,setCustomState]=useState<ModelPickerCustomState>(()=>({
  active:Boolean(propCustom&&!isListed),
  draft:propCustom&&!isListed?value.model:'',
  provider:value.provider,
  model:value.model,
  customModel:propCustom,
 }))

 const derivedCustom=resolveModelPickerCustomState(customState,value,isListed)
 const showingCustom=derivedCustom.active
 const effectiveCustomDraft=derivedCustom.draft

 useEffect(()=>{
  if(derivedCustom.propsChanged){
   setCustomState({
    active:derivedCustom.active,
    draft:derivedCustom.draft,
    provider:value.provider,
    model:value.model,
    customModel:propCustom,
   })
  }
 },[derivedCustom.propsChanged,derivedCustom.active,derivedCustom.draft,value.provider,value.model,propCustom])

 const customValidation=showingCustom?validateCustomModelId(effectiveCustomDraft,value.provider):null
 const customError=showingCustom&&customValidation&&!customValidation.ok?customValidation.error:''

 const activeModelObj:ManagerModel|undefined=showingCustom
  ?(customValidation&&customValidation.ok?buildCustomModelOption(value.provider,customValidation.id):undefined)
  :(value.model?models.find(m=>m.id===value.model):undefined)
 const effortOpts=effortOptionsForModel(activeModelObj)
 const sourceKind=activeModelObj?.source||(showingCustom?'custom':'fallback')
 const discovery=mgr?.discovery
 const isUnlistedNonCustom=!showingCustom&&Boolean(value.model)&&!isListed
 const selectValue=showingCustom?CUSTOM_MODEL_VALUE:(value.model||'')
 const hasEffortValue=effortOpts.some(o=>o.value===value.effort)
 const renderedEffort=hasEffortValue?value.effort:(effortOpts[0]?.value??'')

 function handleProvider(nextProvider:Provider){
  const nextMgr=managers.find(m=>m.provider===nextProvider)
  const nextModel=nextMgr?.models[0]
  const nextModelId=nextModel?.id||''
  const nextEffort=recallEffortForModel(effortMemory,nextProvider,nextModelId,nextModel)
  setCustomState({
   active:false,
   draft:'',
   provider:nextProvider,
   model:nextModelId,
   customModel:false,
  })
  onChange({
   provider:nextProvider,
   model:nextModelId,
   effort:nextEffort,
   customModel:false,
  })
 }

 function handleModel(nextVal:string){
  if(nextVal===CUSTOM_MODEL_VALUE){
   setCustomState({
    active:true,
    draft:'',
    provider:value.provider,
    model:'',
    customModel:true,
   })
   onChange({provider:value.provider,model:'',effort:'',customModel:true})
   return
  }
  const nextObj=models.find(m=>m.id===nextVal)
  const nextCustom=nextObj?.source==='custom'
  const nextEffort=recallEffortForModel(effortMemory,value.provider,nextVal,nextObj,value.effort)
  setCustomState({
   active:false,
   draft:'',
   provider:value.provider,
   model:nextVal,
   customModel:nextCustom,
  })
  onChange({
   provider:value.provider,
   model:nextVal,
   effort:nextEffort,
   customModel:nextCustom,
  })
 }

 function handleCustomDraft(nextRaw:string){
  const check=validateCustomModelId(nextRaw,value.provider)
  const emittedModel=check.ok?check.id:nextRaw.trim()
  setCustomState({
   active:true,
   draft:nextRaw,
   provider:value.provider,
   model:emittedModel,
   customModel:true,
  })
  if(check.ok){
   const customObj=buildCustomModelOption(value.provider,check.id)
   const nextEffort=recallEffortForModel(effortMemory,value.provider,check.id,customObj,value.effort)
   onChange({
    provider:value.provider,
    model:check.id,
    effort:nextEffort,
    customModel:true,
   })
  }else{
   onChange({
    provider:value.provider,
    model:emittedModel,
    effort:value.effort,
    customModel:true,
   })
  }
 }

 function handleEffort(nextEffort:string){
  const targetModel=activeModelObj?.id||value.model
  const patch:ModelEffortMemory|undefined=targetModel?{[`${value.provider}:${targetModel}`]:nextEffort}:undefined
  onChange({
   provider:value.provider,
   model:targetModel,
   effort:nextEffort,
   customModel:showingCustom||activeModelObj?.source==='custom',
  },patch)
 }

 return <div className={'mp-root'+(compact?' mp-compact':'')}>
  {!lockProvider?<label className="mp-field" htmlFor={providerId}>
   <span className="mp-label">{providerLabel}</span>
   <select
    id={providerId}
    data-testid={testIdPrefix?`${testIdPrefix}-provider`:undefined}
    value={value.provider}
    disabled={disabled}
    onChange={e=>handleProvider(e.target.value as Provider)}
   >
    {!managers.some(m=>m.provider===value.provider)&&<option value={value.provider} disabled>
     {value.provider} (unavailable)
    </option>}
    {managers.map(m=><option
     key={m.provider}
     value={m.provider}
     disabled={!allowUnavailableProvider&&!m.available}
    >
     {m.label}{!m.available?' (unavailable)':''}
    </option>)}
   </select>
  </label>:<div className="mp-field">
   <span className="mp-label">{providerLabel}</span>
   <span className="composer-pop-readonly">{providerReadOnlyLabel||mgr?.label||value.provider}</span>
  </div>}

  <div className="mp-field">
   <div className="mp-label-row">
    <label className="mp-label" htmlFor={modelId}>{modelLabel}</label>
    <span
     className={'mp-badge mp-badge-'+sourceKind}
     title={activeModelObj?.note||undefined}
    >
     {modelSourceBadge(sourceKind)}
    </span>
   </div>
   <select
    id={modelId}
    data-testid={testIdPrefix?`${testIdPrefix}-model`:undefined}
    value={selectValue}
    disabled={disabled}
    onChange={e=>handleModel(e.target.value)}
   >
    {!selectValue&&<option value="" disabled>Select a model…</option>}
    {isUnlistedNonCustom&&<option value={value.model} disabled>
     {value.model} (unlisted)
    </option>}
    {models.map(m=><option key={m.id} value={m.id}>
     {m.label}{optionSourceSuffix(m)}
    </option>)}
    <option value={CUSTOM_MODEL_VALUE}>Custom model ID…</option>
   </select>
  </div>

  {showingCustom&&<label className="mp-field" htmlFor={customInputId}>
   <span className="mp-label">Custom model ID</span>
   <input
    id={customInputId}
    data-testid={testIdPrefix?`${testIdPrefix}-custom-model`:undefined}
    type="text"
    value={effectiveCustomDraft}
    disabled={disabled}
    placeholder={value.provider==='codex'?'e.g. gpt-6.3-astra':value.provider==='claude'?'e.g. claude-sonnet-5-5':'e.g. gemini-4-neon'}
    aria-invalid={customError?true:undefined}
    aria-describedby={customError?customErrId:undefined}
    onChange={e=>handleCustomDraft(e.target.value)}
   />
   {customError
    ?<span id={customErrId} className="mp-err" role="alert">{customError}</span>
    :<span className="mp-hint">Unconfirmed until run. No silent fallback if rejected by CLI.</span>}
  </label>}

  <label className="mp-field" htmlFor={effortId}>
   <span className="mp-label">{effortLabel}</span>
   <select
    id={effortId}
    data-testid={testIdPrefix?`${testIdPrefix}-effort`:undefined}
    value={hasEffortValue?value.effort:(value.effort||renderedEffort)}
    disabled={disabled||effortOpts.length<=1&&hasEffortValue}
    onChange={e=>handleEffort(e.target.value)}
   >
    {!hasEffortValue&&value.effort&&<option value={value.effort} disabled>
     {value.effort} (unsupported)
    </option>}
    {effortOpts.map(opt=><option key={opt.value||'__default__'} value={opt.value}>{opt.label}</option>)}
   </select>
   {activeModelObj&&!activeModelObj.effortsConfirmed&&activeModelObj.efforts.length>0&&<span className="mp-hint">
    Effort options are unconfirmed for this {sourceKind==='custom'?'custom':sourceKind==='discovered'?'discovered':'fallback'} model.
   </span>}
  </label>

  {showDiscoveryNote&&mgr&&(!mgr.available||discovery?.message||mgr.note)&&<p
   className={'mp-note'+(!mgr.available?' mp-note-warn':'')}
  >
   {!mgr.available
    ?(mgr.note||discovery?.message||'Provider unavailable.')
    :(discovery?.message||mgr.note)}
  </p>}
 </div>
}
