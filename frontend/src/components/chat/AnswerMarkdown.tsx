import { createContext, useContext, type ComponentPropsWithoutRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

interface CitationState {
  sources: any[]
  active: number | null
  onClick: (idx: number) => void
}

const CitationContext = createContext<CitationState>({ sources: [], active: null, onClick: () => {} })

const CODE_OR_CITATION = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)|\[(\d+)\](?![([])/g
const FENCED_TABLE = /```(?:markdown|md)?[ \t]*\n(\s*\|[^\n]*\|[ \t]*\n\s*\|[ \t:|-]+\|[ \t]*\n(?:\s*\|[^\n]*\|[ \t]*\n)*)\s*```/g

/** Turns [1] into a link that is drawn as a badge, so a citation inside a table cell keeps the table whole. */
function prepare(content: string, sourceCount: number) {
  return content
    .replace(FENCED_TABLE, '\n$1\n')   // some models put tables in a code block
    .replace(CODE_OR_CITATION, (match, code, num) =>
      !code && +num >= 1 && +num <= sourceCount ? `[${num}](#cite-${num})` : match)
}

/** Models write <br> for a line break inside a table cell; raw HTML is otherwise shown as text. */
function remarkLineBreaks() {
  const visit = (node: any) => {
    if (node.type === 'html' && /^<br\s*\/?>$/i.test(node.value.trim())) {
      node.type = 'break'
      delete node.value
    }
    node.children?.forEach(visit)
  }
  return visit
}

function Table({ node: _node, ...props }: ComponentPropsWithoutRef<'table'> & { node?: unknown }) {
  return <div className="table-scroll" tabIndex={0}><table {...props} /></div>
}

function Anchor({ node: _node, href, children, ...props }: ComponentPropsWithoutRef<'a'> & { node?: unknown }) {
  const { sources, active, onClick } = useContext(CitationContext)
  const match = href?.match(/^#cite-(\d+)$/)
  if (!match) return <a href={href} target="_blank" rel="noreferrer" {...props}>{children}</a>
  const idx = +match[1] - 1
  const isActive = active === idx
  return (
    <button
      onClick={() => onClick(idx)}
      className="inline-flex items-center justify-center text-[10px] font-bold rounded-full mx-0.5 transition-all"
      style={{
        minWidth: '16px', height: '16px', padding: '0 3px',
        background: isActive ? 'var(--accent)' : 'var(--accent-glow)',
        color: isActive ? 'white' : 'var(--accent)',
        border: '1px solid var(--accent)',
        verticalAlign: 'super',
      }}
      title={sources[idx]?.filename || `Source ${idx + 1}`}
    >
      {idx + 1}
    </button>
  )
}

const plugins = [remarkGfm, remarkLineBreaks]
const components = { table: Table, a: Anchor }

export default function AnswerMarkdown({ content, sources, active, onClick }: CitationState & { content: string }) {
  return (
    <CitationContext.Provider value={{ sources, active, onClick }}>
      <ReactMarkdown remarkPlugins={plugins} components={components}>
        {prepare(content, sources.length)}
      </ReactMarkdown>
    </CitationContext.Provider>
  )
}
