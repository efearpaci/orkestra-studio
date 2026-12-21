// Shared secret redaction helper used across runner, managers, snapshots, history, engine, and Git flows.

const PLACEHOLDER='[redacted]'
const SECRET_NAMES_CI='(?:api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|token|password|passwd|pwd|credential|authorization)'
const UPPER_NAMES_CS='(?:[A-Z0-9_]*_)?(?:API_KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD)'
const SKIP_VAL_RE=/^(?:(?:(?:Bearer|Basic)[ \t]+)?\[redacted\]$|true$|false$|null$|undefined$|process\.|import\.|\$)/i

const PEM_RE=/-----BEGIN (?:[A-Z0-9 ]{1,40} )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]{1,40} )?PRIVATE KEY(?: BLOCK)?-----|$)/g
const URL_CRED_RE=/(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:?#@]{0,128}:)(?!\[redacted\]@)[^/\s?#@]{1,256}(@)/gi
const JWT_RE=/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}={0,2}(?![A-Za-z0-9_-])/g
const TOKEN_RE=/\b(?:sk-(?:ant-[A-Za-z0-9_-]{8,}|[A-Za-z0-9_-]{15,})|AIza[0-9A-Za-z_-]{15,}|gh[pousr]_[A-Za-z0-9_]{15,}|github_pat_[A-Za-z0-9_]{15,}|glpat-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|hf_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{16,})\b/g
const AUTH_HEADER_RE=/(\bAuthorization["']?[ \t]*[:=][ \t]*["']?(?:Bearer|Basic)[ \t]+)(?!\[redacted\])[A-Za-z0-9._~+/=-]{4,}/gi
const BEARER_RE=/(\bBearer[ \t]+)(?!\[redacted\])[A-Za-z0-9._~+/=-]{8,}/gi
const BASIC_TOKEN_RE=/(\bBasic[ \t]+)(?!\[(?:redacted|REDACTED)\])(?=[A-Za-z0-9._~+/=-]*[0-9+/=]|[A-Za-z0-9._~+/=-]*[A-Z][A-Za-z0-9._~+/=-]*[A-Z])[A-Za-z0-9._~+/=-]{8,}/g
const QUOTED_KV_CI_RE=new RegExp(`(\\b${SECRET_NAMES_CI}["']?[ \\t]*[:=][ \\t]*)(["'])([^"'\\r\\n]+)\\2`,'gi')
const QUOTED_KV_CS_RE=new RegExp(`(\\b${UPPER_NAMES_CS}["']?[ \\t]*[:=][ \\t]*)(["'])([^"'\\r\\n]+)\\2`,'g')
const UNQUOTED_KV_CI_RE=new RegExp(`(\\b${SECRET_NAMES_CI}["']?[ \\t]*[:=][ \\t]*)(?!(?:Bearer|Basic)[ \\t]+\\[redacted\\])([^\\s"',;}{]{4,})`,'gi')
const UNQUOTED_KV_CS_RE=new RegExp(`(\\b${UPPER_NAMES_CS}[ \\t]*=[ \\t]*)([^\\s"',;}{]{4,})`,'g')

const replaceQuoted=(full:string,prefix:string,quote:string,val:string)=>
 SKIP_VAL_RE.test(val)?full:`${prefix}${quote}${PLACEHOLDER}${quote}`
const replaceUnquoted=(full:string,prefix:string,val:string)=>
 SKIP_VAL_RE.test(val)?full:`${prefix}${PLACEHOLDER}`

export function redactSecrets(text:string):string{
 if(!text)return text
 return text
  .replace(PEM_RE,PLACEHOLDER)
  .replace(URL_CRED_RE,`$1${PLACEHOLDER}$2`)
  .replace(JWT_RE,PLACEHOLDER)
  .replace(TOKEN_RE,PLACEHOLDER)
  .replace(AUTH_HEADER_RE,`$1${PLACEHOLDER}`)
  .replace(BEARER_RE,`$1${PLACEHOLDER}`)
  .replace(BASIC_TOKEN_RE,`$1${PLACEHOLDER}`)
  .replace(QUOTED_KV_CI_RE,replaceQuoted)
  .replace(QUOTED_KV_CS_RE,replaceQuoted)
  .replace(UNQUOTED_KV_CI_RE,replaceUnquoted)
  .replace(UNQUOTED_KV_CS_RE,replaceUnquoted)
}
