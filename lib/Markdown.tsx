'use client'
import {memo} from 'react'
import ReactMarkdown,{type Components} from 'react-markdown'
import remarkGfm from 'remark-gfm'

const external=(href?:string)=>!!href&&/^(https?:|mailto:)/i.test(href)

// Raw HTML in replies is never rendered (react-markdown escapes it by default).
const components:Components={
 a({href,children}){
  // Web links open in a new tab; local file links (e.g. lib/Chat.tsx:42) have nowhere to go in the browser, so show them as text.
  if(external(href))return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
  return <span className="md-file" title={href}>{children}</span>
 },
 pre({children}){return <pre className="chat-code">{children}</pre>},
 table({children}){return <div className="md-table-wrap"><table>{children}</table></div>},
}

export const Markdown=memo(function Markdown({text}:{text:string}){
 return <div className="chat-md"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown></div>
})
