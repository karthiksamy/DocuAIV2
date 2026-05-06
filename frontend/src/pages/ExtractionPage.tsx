import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import {
  FileText, Plus, Trash2, Download, CheckSquare, Settings2, Loader2, X, AlertCircle
} from 'lucide-react'
import { api } from '../services/api'
import toast from 'react-hot-toast'

interface Document {
  id: number
  filename: string
  original_filename: string
  file_type: string
}

interface ExtractField {
  name: string
  description: string
}

export default function ExtractionPage() {
  const [selectedDocs, setSelectedDocs] = useState<number[]>([])
  const [fields, setFields] = useState<ExtractField[]>([
    { name: 'InvoiceNumber', description: 'The invoice or receipt number' },
    { name: 'TotalAmount', description: 'The total monetary amount on the document' },
    { name: 'Date', description: 'The date the document was issued' },
  ])
  const [newFieldName, setNewFieldName] = useState('')
  const [newFieldDesc, setNewFieldDesc] = useState('')

  const { data: documents = [], isLoading } = useQuery(
    'documents',
    () => api.get('/documents/').then(r => r.data)
  )

  const extractMutation = useMutation({
    mutationFn: async () => {
      const response = await api.post('/extraction/extract', {
        document_ids: selectedDocs,
        fields: fields,
        format: 'csv'
      }, { responseType: 'blob' })
      
      const url = window.URL.createObjectURL(new Blob([response.data]))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', 'extracted_data.csv')
      document.body.appendChild(link)
      link.click()
      link.parentNode?.removeChild(link)
    },
    onSuccess: () => {
      toast.success('Extraction complete! Download started.')
    },
    onError: (error: any) => {
      toast.error('Extraction failed: ' + (error.response?.data?.detail || error.message))
    }
  })

  const toggleDoc = (id: number) => {
    setSelectedDocs(prev => prev.includes(id) ? prev.filter(d => d !== id) : [...prev, id])
  }

  const addField = () => {
    if (!newFieldName.trim() || !newFieldDesc.trim()) return
    setFields(prev => [...prev, { name: newFieldName.trim(), description: newFieldDesc.trim() }])
    setNewFieldName('')
    setNewFieldDesc('')
  }

  const removeField = (name: string) => {
    setFields(prev => prev.filter(f => f.name !== name))
  }

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6 animate-fade-in">
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold" style={{ fontFamily: 'Syne, sans-serif', color: 'var(--text-primary)' }}>
            Structured Data Extraction
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            Select documents and define fields to extract. The AI will parse them and generate a CSV.
          </p>
        </div>
        <button 
          onClick={() => extractMutation.mutate()} 
          disabled={extractMutation.isLoading || selectedDocs.length === 0 || fields.length === 0}
          className="btn-primary flex items-center gap-2 text-sm"
        >
          {extractMutation.isLoading ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
          {extractMutation.isLoading ? 'Extracting...' : 'Extract to CSV'}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Step 1: Select Documents */}
        <div className="rounded-xl elevated p-5 space-y-4">
          <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <FileText size={18} style={{ color: 'var(--accent)' }} />
            <h2 className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>Step 1: Select Documents</h2>
          </div>
          
          <div className="max-h-80 overflow-y-auto space-y-2 pr-2">
            {isLoading ? (
              <p className="text-xs text-center" style={{ color: 'var(--text-muted)' }}>Loading documents...</p>
            ) : documents.length === 0 ? (
              <p className="text-xs text-center" style={{ color: 'var(--text-muted)' }}>No documents found.</p>
            ) : (
              documents.map((doc: Document) => (
                <label key={doc.id} className="flex items-start gap-3 p-2.5 rounded-lg cursor-pointer hover:bg-white/[0.02] border border-transparent hover:border-[var(--border-subtle)] transition-all">
                  <input 
                    type="checkbox" 
                    checked={selectedDocs.includes(doc.id)}
                    onChange={() => toggleDoc(doc.id)}
                    className="mt-0.5 rounded w-3.5 h-3.5"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>{doc.original_filename}</p>
                    <p className="text-xs uppercase" style={{ color: 'var(--text-muted)' }}>{doc.file_type}</p>
                  </div>
                </label>
              ))
            )}
          </div>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{selectedDocs.length} documents selected</p>
        </div>

        {/* Step 2: Define Schema */}
        <div className="rounded-xl elevated p-5 space-y-4">
          <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <Settings2 size={18} style={{ color: 'var(--accent)' }} />
            <h2 className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>Step 2: Define Output Schema</h2>
          </div>
          
          <div className="space-y-3">
            {fields.map(field => (
              <div key={field.name} className="flex items-start justify-between p-3 rounded-lg border bg-white/[0.01]" style={{ borderColor: 'var(--border-subtle)' }}>
                <div>
                  <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{field.name}</p>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{field.description}</p>
                </div>
                <button onClick={() => removeField(field.name)} className="p-1 hover:text-red-400 hover:bg-red-400/10 rounded" style={{ color: 'var(--text-muted)' }}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <p className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>Add New Field</p>
            <div className="space-y-2">
              <input 
                placeholder="Field Name (e.g. VendorName)" 
                className="input-field text-sm" 
                value={newFieldName} onChange={e => setNewFieldName(e.target.value)} 
              />
              <input 
                placeholder="Description (e.g. The name of the billing company)" 
                className="input-field text-sm" 
                value={newFieldDesc} onChange={e => setNewFieldDesc(e.target.value)} 
                onKeyDown={e => e.key === 'Enter' && addField()}
              />
              <button onClick={addField} disabled={!newFieldName || !newFieldDesc} className="btn-ghost w-full flex justify-center items-center gap-2 text-sm mt-1">
                <Plus size={14} /> Add Field
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
