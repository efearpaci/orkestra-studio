import { PGlite } from '@electric-sql/pglite'
import type { Run, Task, Project, Config, Session } from './types'
export type State={runs:Run[],tasks:Task[],projects:Project[],sessions:Session[],config:Config}
export async function connect(path:string){
 const db=new PGlite(path)
 await db.exec('CREATE TABLE IF NOT EXISTS objects(kind text, id text, body jsonb NOT NULL, PRIMARY KEY(kind,id))')
 async function save(kind:string,obj:{id:string}|Config){
  const id='id' in obj?obj.id:'settings'
  await db.query('INSERT INTO objects VALUES ($1,$2,$3::jsonb) ON CONFLICT(kind,id) DO UPDATE SET body=EXCLUDED.body',[kind,id,JSON.stringify(obj)])
 }
 async function remove(kind:string,id:string){await db.query('DELETE FROM objects WHERE kind=$1 AND id=$2',[kind,id])}
 const state:State={runs:[],projects:[],tasks:[],sessions:[],config:{effort:'medium',limit:3,budget:0}}
 for (const {kind,body} of (await db.query<{kind:string,body:any}>('SELECT kind,body FROM objects')).rows){
  if(kind==='config')state.config=body
  else if(kind==='runs'||kind==='tasks'||kind==='projects'||kind==='sessions')state[kind].push(body)
 }
 return {db,state,save,remove}
}
