import test from 'node:test'
import assert from 'node:assert/strict'
import {renderToStaticMarkup} from 'react-dom/server'
import {Markdown} from './Markdown'

test('assistant Markdown renders formatting, lists, code, tables and safe links',()=>{
 const md=[
  '**Done** with `1b272f5`.',
  '',
  '- one',
  '- two',
  '',
  '```bash',
  'npm test',
  '```',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  'See [docs](https://example.com) and [Chat.tsx](lib/Chat.tsx:42). <script>alert(1)</script>',
 ].join('\n')
 const html=renderToStaticMarkup(<Markdown text={md}/>)
 assert.match(html,/<strong>Done<\/strong>/)
 assert.match(html,/<code>1b272f5<\/code>/)
 assert.match(html,/<ul>[\s\S]*<li>one<\/li>/)
 assert.match(html,/<pre class="chat-code"><code class="language-bash">npm test/)
 assert.match(html,/<table>/)
 assert.match(html,/href="https:\/\/example.com" target="_blank" rel="noopener noreferrer"/)
 assert.match(html,/<span class="md-file" title="lib\/Chat.tsx:42">Chat.tsx<\/span>/)
 assert.equal(html.includes('<script>'),false)
})
