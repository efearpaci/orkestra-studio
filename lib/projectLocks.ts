// Pure per-project exclusive lock for in-flight Git operations (commit/push).
export type ProjectLocks={
 acquire:(projectId:string)=>(()=>void)|null
 isHeld:(projectId:string)=>boolean
}

export function createProjectLocks():ProjectLocks{
 const held=new Set<string>()
 return {
  acquire(projectId:string){
   if(held.has(projectId))return null
   held.add(projectId)
   let released=false
   return ()=>{
    if(released)return
    released=true
    held.delete(projectId)
   }
  },
  isHeld(projectId:string){
   return held.has(projectId)
  },
 }
}
