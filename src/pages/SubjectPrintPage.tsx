import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, ChevronRight, FileText, Printer } from 'lucide-react'
import { useVault } from '../context/vaultStore'
import {
  fetchNoteContent,
  formatCourseSemesterLabel,
  isReferencesFolderName,
  isSurvivalGuideSubject,
} from '../services/vaultService'
import type { LoadedNote, VaultNoteItem } from '../types/vault'

const MarkdownRenderer = lazy(() =>
  import('../components/MarkdownRenderer').then((mod) => ({
    default: mod.MarkdownRenderer,
  })),
)

const DEFAULT_DOCUMENT_TITLE = 'Apunts Interactiva — Arxiu Editorial · UAB'
const FETCH_CONCURRENCY = 6

export function SubjectPrintPage() {
  const { subjectSlug } = useParams<{ subjectSlug: string }>()
  const { catalog, loading: catalogLoading } = useVault()

  const [excludedSubfolders, setExcludedSubfolders] = useState<string[]>([])
  const [includeDrafts, setIncludeDrafts] = useState(false)
  const [includeToc, setIncludeToc] = useState(true)
  const [pageBreakPerNote, setPageBreakPerNote] = useState(true)
  const [compactMode, setCompactMode] = useState(false)

  const [loadedMap, setLoadedMap] = useState<Record<string, LoadedNote>>({})
  const [errorMap, setErrorMap] = useState<Record<string, string>>({})
  const requestedPathsRef = useRef<Set<string>>(new Set())
  const completedPathsRef = useRef<Set<string>>(new Set())

  const subject = useMemo(() => {
    if (!catalog || !subjectSlug) return null
    return catalog.subjects.find((s) => s.slug === subjectSlug) ?? null
  }, [catalog, subjectSlug])

  const markdownNotes = useMemo(() => {
    if (!subject) return []
    return subject.allNotes.filter((n) => n.extension === 'md')
  }, [subject])

  const pdfCount = useMemo(() => {
    if (!subject) return 0
    return subject.allNotes.filter((n) => n.extension === 'pdf').length
  }, [subject])

  const subfolderStats = useMemo(() => {
    const map = new Map<string, number>()
    for (const note of markdownNotes) {
      if (note.folderSegments.length > 0) {
        const top = note.folderSegments[0]
        map.set(top, (map.get(top) ?? 0) + 1)
      }
    }
    return Array.from(map.entries()).map(([name, count]) => ({ name, count }))
  }, [markdownNotes])

  const selectedNotes = useMemo(() => {
    const excludedSet = new Set(excludedSubfolders)
    return markdownNotes.filter((note) => {
      if (!includeDrafts && note.isDraft) return false
      if (note.folderSegments.length > 0 && excludedSet.has(note.folderSegments[0])) {
        return false
      }
      return true
    })
  }, [excludedSubfolders, includeDrafts, markdownNotes])

  // Títol del document per suggerir un nom de fitxer PDF net en desar
  useEffect(() => {
    if (subject) {
      document.title = `${subject.name} — Temari complet · Apunts Interactiva`
    } else {
      document.title = DEFAULT_DOCUMENT_TITLE
    }
    return () => {
      document.title = DEFAULT_DOCUMENT_TITLE
    }
  }, [subject])

  // Carrega tots els apunts seleccionats amb concurrència limitada sense duplicar peticions
  useEffect(() => {
    if (!catalog || selectedNotes.length === 0) return

    const requestedPaths = requestedPathsRef.current
    const completedPaths = completedPathsRef.current

    const pending: VaultNoteItem[] = selectedNotes.filter((n) => !requestedPaths.has(n.path))
    if (pending.length === 0) return

    for (const note of pending) {
      requestedPaths.add(note.path)
    }

    let cancelled = false
    let cursor = 0

    const worker = async () => {
      while (!cancelled && cursor < pending.length) {
        const idx = cursor
        cursor += 1
        const note = pending[idx]
        try {
          const loaded = await fetchNoteContent(note, catalog)
          completedPaths.add(note.path)
          if (!cancelled) {
            setLoadedMap((prev) => (prev[note.path] ? prev : { ...prev, [note.path]: loaded }))
          }
        } catch (err) {
          requestedPaths.delete(note.path)
          if (!cancelled) {
            const msg =
              err instanceof Error ? err.message : 'No s’ha pogut carregar aquest apunt.'
            setErrorMap((prev) => ({ ...prev, [note.path]: msg }))
          }
        }
      }
    }

    const workers = Array.from(
      { length: Math.min(FETCH_CONCURRENCY, pending.length) },
      () => worker(),
    )
    void Promise.all(workers)

    return () => {
      cancelled = true
      for (const note of pending) {
        if (!completedPaths.has(note.path)) {
          requestedPaths.delete(note.path)
        }
      }
    }
  }, [catalog, selectedNotes])

  const toggleSubfolder = (folderName: string) => {
    setExcludedSubfolders((prev) =>
      prev.includes(folderName)
        ? prev.filter((name) => name !== folderName)
        : [...prev, folderName],
    )
  }

  if (catalogLoading && !catalog) {
    return (
      <div className="container section-block">
        <div className="skeleton-box" style={{ height: '140px', marginBottom: '1.5rem' }} />
        <div className="skeleton-box" style={{ height: '420px' }} />
      </div>
    )
  }

  if (!subject) {
    return (
      <div className="container section-block">
        <div className="editorial-card" style={{ textAlign: 'center', padding: '3.5rem 1.5rem' }}>
          <h1 className="section-title">Assignatura no trobada</h1>
          <p style={{ color: 'var(--text-secondary)', marginTop: '0.75rem' }}>
            No s’ha pogut generar la vista d’impressió perquè aquesta carpeta no existeix al repositori.
          </p>
          <Link to="/" className="btn-primary" style={{ marginTop: '1.25rem' }}>
            Tornar a l’inici
          </Link>
        </div>
      </div>
    )
  }

  const isGuide = isSurvivalGuideSubject(subject)
  const resolvedCount = selectedNotes.filter(
    (n) => Boolean(loadedMap[n.path]) || Boolean(errorMap[n.path]),
  ).length
  const totalSelected = selectedNotes.length
  const isPreparing = totalSelected > 0 && resolvedCount < totalSelected
  const progressPct = totalSelected > 0 ? Math.round((resolvedCount / totalSelected) * 100) : 100
  const totalWords = selectedNotes.reduce(
    (acc, n) => acc + (loadedMap[n.path]?.wordCount ?? 0),
    0,
  )
  const formattedDate = new Date().toLocaleDateString('ca-ES', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  return (
    <div className="container">
      <nav className="breadcrumbs no-print" aria-label="Fil d’Ariadna">
        <Link to="/">Inici</Link>
        <ChevronRight size={13} />
        <Link to={`/assignatura/${subject.slug}`}>{subject.name}</Link>
        <ChevronRight size={13} />
        <span style={{ color: 'var(--text-ink)' }}>Imprimir / PDF</span>
      </nav>

      <section className="print-controls-card no-print" aria-label="Opcions d’impressió i PDF">
        <div className="print-controls-top">
          <div>
            <div className="section-eyebrow">Edició imprimible · PDF complet</div>
            <h1 className="print-controls-title">{subject.name}</h1>
            <p className="print-controls-subtitle">
              Previsualització en paper blanc amb fórmules KaTeX, callouts, taules i diagrames
              Mermaid vectorials llestos per imprimir o desar en un sol PDF.
            </p>
          </div>

          <div className="print-controls-actions">
            <Link to={`/assignatura/${subject.slug}`} className="btn-secondary">
              <ArrowLeft size={15} />
              Tornar
            </Link>
            <button
              type="button"
              className="btn-primary"
              disabled={isPreparing || totalSelected === 0}
              onClick={() => window.print()}
            >
              <Printer size={16} />
              {isPreparing
                ? `Preparant (${resolvedCount}/${totalSelected})...`
                : `Imprimir / Guardar PDF (${totalSelected})`}
            </button>
          </div>
        </div>

        <div className="print-options-grid">
          <label className="print-option-toggle">
            <input
              type="checkbox"
              checked={includeToc}
              onChange={(e) => setIncludeToc(e.target.checked)}
            />
            <span>Índex inicial del temari</span>
          </label>

          <label className="print-option-toggle">
            <input
              type="checkbox"
              checked={pageBreakPerNote}
              onChange={(e) => setPageBreakPerNote(e.target.checked)}
            />
            <span>Salt de pàgina per tema</span>
          </label>

          <label className="print-option-toggle">
            <input
              type="checkbox"
              checked={compactMode}
              onChange={(e) => setCompactMode(e.target.checked)}
            />
            <span>Format compacte (menys fulls)</span>
          </label>

          {subject.draftNotes > 0 && (
            <label className="print-option-toggle">
              <input
                type="checkbox"
                checked={includeDrafts}
                onChange={(e) => setIncludeDrafts(e.target.checked)}
              />
              <span>Incloure esborranys</span>
              <span className="print-option-count">({subject.draftNotes})</span>
            </label>
          )}

          {subfolderStats.map((sub) => {
            const checked = !excludedSubfolders.includes(sub.name)
            return (
              <label key={sub.name} className="print-option-toggle">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSubfolder(sub.name)}
                />
                <span>Carpeta «{sub.name}»</span>
                <span className="print-option-count">({sub.count})</span>
              </label>
            )
          })}
        </div>

        {isPreparing && (
          <div className="print-progress-wrap" role="status" aria-live="polite">
            <div className="print-progress-text">
              <span>Carregant els apunts del temari...</span>
              <span>
                {resolvedCount}/{totalSelected} ({progressPct}%)
              </span>
            </div>
            <div className="print-progress-track">
              <div className="print-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
        )}

        <p className="print-hint-note">
          Al diàleg del navegador, tria <strong>Desa com a PDF</strong> (o la teva impressora) i
          mantén activada l’opció <strong>Gràfics de fons</strong> perquè es vegin els requadres de
          callouts i ressaltats.
          {pdfCount > 0 && (
            <>
              {' '}
              Aquesta assignatura conté {pdfCount}{' '}
              {pdfCount === 1 ? 'fitxer PDF adjunt' : 'fitxers PDF adjunts'} que cal obrir o
              descarregar per separat.
            </>
          )}
        </p>
      </section>

      {totalSelected === 0 ? (
        <div className="editorial-card no-print" style={{ textAlign: 'center', padding: '2.5rem 1.5rem' }}>
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            No hi ha cap apunt Markdown seleccionat amb els filtres actuals.
          </p>
        </div>
      ) : (
        <div
          className={`print-dossier ${pageBreakPerNote ? 'with-page-breaks' : ''} ${compactMode ? 'is-compact' : ''}`}
        >
          <header className="print-dossier-cover">
            <div className="print-dossier-kicker">
              UAB · Grau en Comunicació Interactiva
              {formatCourseSemesterLabel(subject.meta)
                ? ` · ${formatCourseSemesterLabel(subject.meta)}`
                : ''}
            </div>
            <h1 className="print-dossier-title">{subject.name}</h1>
            {subject.meta?.descripcio && (
              <p className="print-dossier-desc">{subject.meta.descripcio}</p>
            )}
            <div className="print-dossier-meta">
              <span>
                {totalSelected}{' '}
                {isGuide
                  ? totalSelected === 1
                    ? 'guia'
                    : 'guies'
                  : totalSelected === 1
                    ? 'tema inclòs'
                    : 'temes inclosos'}
              </span>
              {totalWords > 0 && <span>{totalWords.toLocaleString('ca-ES')} paraules</span>}
              <span>Generat el {formattedDate}</span>
            </div>
          </header>

          {includeToc && selectedNotes.length > 1 && (
            <nav className="print-dossier-toc" aria-label="Índex del temari imprès">
              <h2 className="print-dossier-toc-title">Índex del dossier</h2>
              <ol className="print-dossier-toc-list">
                {selectedNotes.map((note) => (
                  <li key={note.path}>
                    <span>{note.title}</span>
                    {note.folderSegments.length > 0 && (
                      <span className="print-dossier-toc-folder">
                        ({note.folderSegments.join(' / ')})
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            </nav>
          )}

          {selectedNotes.map((note, idx) => {
            const loaded = loadedMap[note.path]
            const err = errorMap[note.path]
            const currentTopFolder = note.folderSegments[0] ?? ''
            const prevTopFolder = idx > 0 ? (selectedNotes[idx - 1].folderSegments[0] ?? '') : ''
            const startsNewSubfolder = Boolean(currentTopFolder) && currentTopFolder !== prevTopFolder

            return (
              <section key={note.path} className="print-note-section">
                {startsNewSubfolder && (
                  <div className="print-folder-banner">
                    <span className="print-folder-banner-kicker">
                      {isReferencesFolderName(currentTopFolder) ? 'Annex' : 'Bloc / Carpeta'}
                    </span>
                    <span className="print-folder-banner-title">{currentTopFolder}</span>
                  </div>
                )}

                <header className="print-note-header">
                  <div className="print-note-kicker">
                    {String(idx + 1).padStart(2, '0')} · {subject.name}
                    {note.folderSegments.length > 0
                      ? ` · ${note.folderSegments.join(' / ')}`
                      : ''}
                  </div>
                  <h2 className="print-note-title">{note.title}</h2>
                </header>

                {err ? (
                  <div className="notice-banner" role="alert">
                    <FileText size={16} style={{ flexShrink: 0 }} />
                    <span>No s’ha pogut carregar «{note.title}»: {err}</span>
                  </div>
                ) : loaded ? (
                  <Suspense
                    fallback={
                      <div className="skeleton-box no-print" style={{ height: '160px' }} />
                    }
                  >
                    <MarkdownRenderer
                      markdown={loaded.processedMarkdown}
                      headings={loaded.headings}
                      forceTheme="light"
                      expandAllCallouts
                      idPrefix={`p${idx + 1}`}
                    />
                  </Suspense>
                ) : (
                  <div className="no-print" style={{ display: 'grid', gap: '0.7rem' }}>
                    <div className="skeleton-box" style={{ height: '20px', width: '55%' }} />
                    <div className="skeleton-box" style={{ height: '16px', width: '92%' }} />
                    <div className="skeleton-box" style={{ height: '16px', width: '84%' }} />
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
