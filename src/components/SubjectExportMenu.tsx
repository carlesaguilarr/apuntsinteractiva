import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  FileText,
  FolderArchive,
  Loader2,
} from 'lucide-react'
import {
  exportSubjectAsUnifiedMarkdown,
  exportSubjectAsZip,
  selectNotesForExport,
  type ExportProgress,
} from '../services/exportService'
import type { VaultCatalog, VaultSubject } from '../types/vault'

interface SubjectExportMenuProps {
  subject: VaultSubject
  catalog: VaultCatalog | null
}

type ExportKind = 'zip' | 'merged'

export function SubjectExportMenu({ subject, catalog }: SubjectExportMenuProps) {
  const hasDrafts = subject.draftNotes > 0
  const allAreDrafts = subject.totalNotes > 0 && subject.draftNotes === subject.totalNotes
  const totalPdfs = useMemo(
    () => subject.allNotes.filter((n) => n.extension === 'pdf').length,
    [subject.allNotes],
  )

  const [open, setOpen] = useState(false)
  const [alignLeft, setAlignLeft] = useState(false)
  const [includeDrafts, setIncludeDrafts] = useState(allAreDrafts)
  const [includePdfs, setIncludePdfs] = useState(true)
  const [busyKind, setBusyKind] = useState<ExportKind | null>(null)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  const wrapRef = useRef<HTMLDivElement | null>(null)
  const successTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (successTimerRef.current) {
        window.clearTimeout(successTimerRef.current)
      }
    }
  }, [])

  // Tanca el menú en clicar fora o prémer Escape
  useEffect(() => {
    if (!open) return

    const handlePointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  const zipSelection = useMemo(
    () => selectNotesForExport(subject, { includeDrafts, includePdfs }),
    [subject, includeDrafts, includePdfs],
  )

  const mdSelection = useMemo(
    () => selectNotesForExport(subject, { includeDrafts, includePdfs: false }),
    [subject, includeDrafts],
  )

  const zipMdCount = zipSelection.filter((n) => n.extension === 'md').length
  const zipPdfCount = zipSelection.filter((n) => n.extension === 'pdf').length

  const zipCountLabel = useMemo(() => {
    const parts: string[] = []
    if (zipMdCount > 0) parts.push(`${zipMdCount} .md`)
    if (zipPdfCount > 0) parts.push(`${zipPdfCount} .pdf`)
    return parts.length > 0 ? parts.join(' · ') : '0 fitxers'
  }, [zipMdCount, zipPdfCount])

  const handleExport = async (kind: ExportKind) => {
    if (busyKind) return

    if (successTimerRef.current) {
      window.clearTimeout(successTimerRef.current)
      successTimerRef.current = null
    }

    setBusyKind(kind)
    setFeedback(null)
    setOpen(false)

    try {
      const result =
        kind === 'zip'
          ? await exportSubjectAsZip(
              subject,
              catalog,
              { includeDrafts, includePdfs },
              setProgress,
            )
          : await exportSubjectAsUnifiedMarkdown(
              subject,
              catalog,
              { includeDrafts },
              setProgress,
            )

      const partialNotice =
        result.failedFiles.length > 0
          ? ` (${result.failedFiles.length} sense connexió)`
          : ''

      setFeedback({
        type: 'success',
        message:
          kind === 'zip'
            ? `ZIP descarregat (${result.exportedCount} fitxers)${partialNotice}`
            : `Markdown unificat descarregat${partialNotice}`,
      })

      successTimerRef.current = window.setTimeout(() => {
        setFeedback((prev) => (prev?.type === 'success' ? null : prev))
      }, 4200)
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'No s’ha pogut generar el paquet d’apunts.',
      })
    } finally {
      setBusyKind(null)
      setProgress(null)
    }
  }

  const busyLabel = useMemo(() => {
    if (!busyKind) return null
    if (!progress) return 'Preparant…'
    if (progress.phase === 'packaging') {
      return busyKind === 'zip' ? 'Creant ZIP…' : 'Generant .md…'
    }
    return `Baixant ${progress.completed}/${progress.total}…`
  }, [busyKind, progress])

  if (subject.totalNotes === 0) return null

  return (
    <div className="export-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`btn-secondary export-menu-trigger${open ? ' is-open' : ''}${feedback?.type === 'success' ? ' is-success' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={Boolean(busyKind)}
        onClick={() => {
          setFeedback((prev) => (prev?.type === 'error' ? null : prev))
          setOpen((prev) => {
            const next = !prev
            if (next && wrapRef.current) {
              const rect = wrapRef.current.getBoundingClientRect()
              setAlignLeft(rect.right < 390)
            }
            return next
          })
        }}
      >
        {busyKind ? (
          <>
            <Loader2 size={15} className="spin" />
            <span>{busyLabel}</span>
          </>
        ) : feedback?.type === 'success' ? (
          <>
            <Check size={15} />
            <span>{feedback.message}</span>
          </>
        ) : (
          <>
            <FolderArchive size={15} />
            <span>Descarregar apunts</span>
            <ChevronDown size={14} className="export-menu-chevron" />
          </>
        )}
      </button>

      {open && (
        <div
          className={`export-menu-popover${alignLeft ? ' is-align-left' : ''}`}
          role="menu"
          aria-label={`Opcions d’exportació per a ${subject.name}`}
        >
          <div className="export-menu-header">
            <span className="export-menu-kicker">Paquet d’estudi · NotebookLM</span>
          </div>

          <div className="export-menu-actions">
            <button
              type="button"
              role="menuitem"
              className="export-menu-option"
              disabled={zipSelection.length === 0}
              onClick={() => void handleExport('zip')}
            >
              <span className="export-menu-option-icon" aria-hidden="true">
                <FolderArchive size={17} />
              </span>
              <span className="export-menu-option-body">
                <span className="export-menu-option-top">
                  <span className="export-menu-option-title">Paquet ZIP (.zip)</span>
                  <span className="export-menu-pill">{zipCountLabel}</span>
                </span>
                <span className="export-menu-option-desc">
                  Fitxers individuals en una sola carpeta, llestos per descomprimir i pujar com a
                  fonts.
                </span>
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              className="export-menu-option"
              disabled={mdSelection.length === 0}
              onClick={() => void handleExport('merged')}
            >
              <span className="export-menu-option-icon" aria-hidden="true">
                <FileText size={17} />
              </span>
              <span className="export-menu-option-body">
                <span className="export-menu-option-top">
                  <span className="export-menu-option-title">Tot en un sol fitxer (.md)</span>
                  <span className="export-menu-pill">
                    {mdSelection.length > 0 ? `${mdSelection.length} → 1 .md` : '0 .md'}
                  </span>
                </span>
                <span className="export-menu-option-desc">
                  Tota la teoria unificada en un únic Markdown net per pujar directament sense
                  descomprimir.
                </span>
              </span>
            </button>
          </div>

          {(hasDrafts || totalPdfs > 0) && (
            <div className="export-menu-toggles">
              {hasDrafts && (
                <label className="export-menu-checkbox">
                  <input
                    type="checkbox"
                    checked={includeDrafts}
                    onChange={(e) => setIncludeDrafts(e.target.checked)}
                  />
                  <span>Incloure esborranys ({subject.draftNotes})</span>
                </label>
              )}
              {totalPdfs > 0 && (
                <label className="export-menu-checkbox">
                  <input
                    type="checkbox"
                    checked={includePdfs}
                    onChange={(e) => setIncludePdfs(e.target.checked)}
                  />
                  <span>Incloure PDFs al ZIP ({totalPdfs})</span>
                </label>
              )}
            </div>
          )}

          <div className="export-menu-footnote">
            NotebookLM accepta <code>.md</code> i <code>.pdf</code> directament (descomprimeix el{' '}
            <code>.zip</code> abans de pujar-lo).
          </div>
        </div>
      )}

      {feedback?.type === 'error' && (
        <div className="export-menu-error" role="alert">
          <AlertCircle size={13} />
          <span>{feedback.message}</span>
        </div>
      )}
    </div>
  )
}
