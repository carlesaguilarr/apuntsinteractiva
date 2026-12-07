import { strToU8, zip, type AsyncZippable } from 'fflate'
import type { VaultCatalog, VaultFolderNode, VaultNoteItem, VaultSubject } from '../types/vault'
import {
  formatCourseSemesterLabel,
  slugify,
  stripFrontmatter,
  stripObsidianComments,
} from './vaultService'

export interface ExportProgress {
  completed: number
  total: number
  phase: 'downloading' | 'packaging'
}

export interface SubjectExportOptions {
  includeDrafts: boolean
  includePdfs: boolean
}

export interface SubjectExportResult {
  fileName: string
  exportedCount: number
  failedFiles: string[]
}

const MAX_CONCURRENT_FETCHES = 6

function sanitizeFileSegment(value: string): string {
  const withoutControl = Array.from(value, (ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('')
  const cleaned = withoutControl
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  return cleaned || 'document'
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function buildFetchUrl(note: VaultNoteItem, catalog?: VaultCatalog | null): string {
  if (catalog?.commitSha) {
    return note.rawUrl
  }
  const params = new URLSearchParams({ sha: note.id })
  return `${note.rawUrl}?${params.toString()}`
}

/**
 * Recorre l'arbre de carpetes en ordre de lectura natural (notes de la carpeta i subcarpetes).
 */
export function flattenSubjectNotesInOrder(subject: VaultSubject): VaultNoteItem[] {
  const ordered: VaultNoteItem[] = []

  const visit = (folder: VaultFolderNode) => {
    for (const note of folder.notes) {
      ordered.push(note)
    }
    for (const sub of folder.subfolders) {
      visit(sub)
    }
  }

  visit(subject.rootFolder)
  return ordered
}

export function selectNotesForExport(
  subject: VaultSubject,
  options: SubjectExportOptions,
): VaultNoteItem[] {
  return flattenSubjectNotesInOrder(subject).filter((note) => {
    if (!options.includeDrafts && note.isDraft) return false
    if (!options.includePdfs && note.extension === 'pdf') return false
    return note.extension === 'md' || note.extension === 'pdf'
  })
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++
      results[current] = await worker(items[current], current)
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker())
  await Promise.all(workers)
  return results
}

function createZipAsync(entries: AsyncZippable): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    zip(entries, { level: 6 }, (err, data) => {
      if (err) {
        reject(err)
      } else {
        resolve(data)
      }
    })
  })
}

function buildUniqueFlatEntryName(
  note: VaultNoteItem,
  index: number,
  total: number,
  usedNames: Set<string>,
): string {
  const padWidth = total >= 100 ? 3 : 2
  const prefix = total > 1 ? `${String(index + 1).padStart(padWidth, '0')} - ` : ''
  const folderPrefix =
    note.folderSegments.length > 0
      ? `${note.folderSegments.map(sanitizeFileSegment).join(' - ')} - `
      : ''
  const titlePart = sanitizeFileSegment(note.title)
  const ext = note.extension || 'md'

  const baseName = `${prefix}${folderPrefix}${titlePart}`
  let candidate = `${baseName}.${ext}`
  let suffix = 2

  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${baseName} (${suffix}).${ext}`
    suffix += 1
  }

  usedNames.add(candidate.toLowerCase())
  return candidate
}

function cleanObsidianSyntaxForStudy(rawMarkdown: string): string {
  const withoutMeta = stripObsidianComments(stripFrontmatter(rawMarkdown)).trim()
  const lines = withoutMeta.split(/\r?\n/)
  let inCodeFence = false

  return lines
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inCodeFence = !inCodeFence
        return line
      }
      if (inCodeFence) return line

      return line
        // Embeds ![[fitxer.png|peu]] -> etiqueta llegible
        .replace(/!\[\[([^\]]+)\]\]/g, (_, inner: string) => {
          const parts = inner
            .split('|')
            .map((p) => p.trim())
            .filter(Boolean)
          const label = parts[1] && !/^\d+(?:x\d+)?$/i.test(parts[1]) ? parts[1] : parts[0]
          return label ? `[Recurs: ${label}]` : ''
        })
        // Wikilinks [[Desti|Alies]] o [[Desti#Seccio]] -> text net
        .replace(/\[\[([^\]]+)\]\]/g, (_, inner: string) => {
          const pipeIdx = inner.indexOf('|')
          if (pipeIdx !== -1) {
            return inner.slice(pipeIdx + 1).trim()
          }
          const hashIdx = inner.indexOf('#')
          if (hashIdx !== -1) {
            const target = inner.slice(0, hashIdx).trim()
            const section = inner.slice(hashIdx + 1).replace(/^\^/, '').trim()
            return target ? `${target} (${section})` : section
          }
          return inner.trim()
        })
        // Ressaltat d'Obsidian ==text== -> **text**
        .replace(/==([^=\n]+)==/g, '**$1**')
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function exportSubjectAsZip(
  subject: VaultSubject,
  catalog: VaultCatalog | null,
  options: SubjectExportOptions,
  onProgress?: (progress: ExportProgress) => void,
): Promise<SubjectExportResult> {
  const notes = selectNotesForExport(subject, options)
  if (notes.length === 0) {
    throw new Error('No hi ha fitxers disponibles per exportar amb aquesta selecció.')
  }

  let completed = 0
  onProgress?.({ completed: 0, total: notes.length, phase: 'downloading' })

  const downloaded = await runWithConcurrency(notes, MAX_CONCURRENT_FETCHES, async (note) => {
    try {
      const res = await fetch(buildFetchUrl(note, catalog))
      if (!res.ok) {
        return { note, data: null as Uint8Array | null, ok: false }
      }
      const buffer = await res.arrayBuffer()
      return { note, data: new Uint8Array(buffer), ok: true }
    } catch {
      return { note, data: null as Uint8Array | null, ok: false }
    } finally {
      completed += 1
      onProgress?.({ completed, total: notes.length, phase: 'downloading' })
    }
  })

  const entries: AsyncZippable = {}
  const usedNames = new Set<string>()
  const failedFiles: string[] = []
  let exportedCount = 0

  downloaded.forEach((item, index) => {
    if (!item.ok || !item.data) {
      failedFiles.push(item.note.name)
      return
    }

    const entryName = buildUniqueFlatEntryName(item.note, index, notes.length, usedNames)
    // Els PDFs ja estan comprimits; nivell 0 accelera molt l'empaquetat
    entries[entryName] = item.note.extension === 'pdf' ? [item.data, { level: 0 }] : item.data
    exportedCount += 1
  })

  if (exportedCount === 0) {
    throw new Error('No s’ha pogut descarregar cap fitxer del repositori. Torna-ho a provar.')
  }

  onProgress?.({ completed: notes.length, total: notes.length, phase: 'packaging' })
  const zipBytes = await createZipAsync(entries)
  const zipBuffer = new Uint8Array(zipBytes).buffer
  const fileName = `${slugify(subject.name) || 'apunts'}-apunts.zip`

  triggerBrowserDownload(new Blob([zipBuffer], { type: 'application/zip' }), fileName)

  return {
    fileName,
    exportedCount,
    failedFiles,
  }
}

export async function exportSubjectAsUnifiedMarkdown(
  subject: VaultSubject,
  catalog: VaultCatalog | null,
  options: Pick<SubjectExportOptions, 'includeDrafts'>,
  onProgress?: (progress: ExportProgress) => void,
): Promise<SubjectExportResult> {
  const mdNotes = selectNotesForExport(subject, {
    includeDrafts: options.includeDrafts,
    includePdfs: false,
  })

  if (mdNotes.length === 0) {
    throw new Error('Aquesta assignatura no té apunts Markdown disponibles per unificar.')
  }

  const pdfNotes = flattenSubjectNotesInOrder(subject).filter(
    (n) => n.extension === 'pdf' && (options.includeDrafts || !n.isDraft),
  )

  let completed = 0
  onProgress?.({ completed: 0, total: mdNotes.length, phase: 'downloading' })

  const downloaded = await runWithConcurrency(mdNotes, MAX_CONCURRENT_FETCHES, async (note) => {
    try {
      const res = await fetch(buildFetchUrl(note, catalog))
      if (!res.ok) {
        return { note, text: null as string | null, ok: false }
      }
      const text = await res.text()
      return { note, text, ok: true }
    } catch {
      return { note, text: null as string | null, ok: false }
    } finally {
      completed += 1
      onProgress?.({ completed, total: mdNotes.length, phase: 'downloading' })
    }
  })

  onProgress?.({ completed: mdNotes.length, total: mdNotes.length, phase: 'packaging' })

  const sections: string[] = []
  const failedFiles: string[] = []
  const tocLines: string[] = []
  let exportedCount = 0

  const headerLines = [`# ${subject.name}`]
  const courseSem = formatCourseSemesterLabel(subject.meta)
  if (courseSem) {
    headerLines.push(`> ${courseSem} · Apunts Interactiva (UAB)`)
  } else {
    headerLines.push('> Apunts Interactiva · Universitat Autònoma de Barcelona')
  }
  if (subject.meta?.descripcio) {
    headerLines.push('', subject.meta.descripcio)
  }

  downloaded.forEach((item) => {
    if (!item.ok || item.text === null) {
      failedFiles.push(item.note.name)
      return
    }

    exportedCount += 1
    const folderLabel =
      item.note.folderSegments.length > 0 ? `${item.note.folderSegments.join(' / ')} — ` : ''
    const sectionTitle = `${folderLabel}${item.note.title}`
    tocLines.push(`${exportedCount}. ${sectionTitle}`)

    const cleanedBody = cleanObsidianSyntaxForStudy(item.text)
    sections.push(
      `---\n\n## ${exportedCount}. ${sectionTitle}\n\n${cleanedBody || '*(Document sense text)*'}`,
    )
  })

  if (exportedCount === 0) {
    throw new Error('No s’ha pogut descarregar cap apunt per generar el document unificat.')
  }

  const parts: string[] = [
    headerLines.join('\n'),
    `## Índex de continguts (${exportedCount} ${exportedCount === 1 ? 'apunt' : 'apunts'})\n\n${tocLines.join('\n')}`,
    ...sections,
  ]

  if (pdfNotes.length > 0) {
    const pdfList = pdfNotes.map((p) => `- ${p.title} (\`${p.name}\`)`).join('\n')
    parts.push(
      `---\n\n## Materials PDF complementaris\n\nAquests fitxers PDF formen part de l’assignatura i es poden descarregar dins del paquet ZIP:\n\n${pdfList}`,
    )
  }

  const unifiedMarkdown = `${parts.join('\n\n')}\n`
  const fileName = `${slugify(subject.name) || 'apunts'}-tot.md`

  const bytes = new Uint8Array(strToU8(unifiedMarkdown)).buffer
  triggerBrowserDownload(new Blob([bytes], { type: 'text/markdown;charset=utf-8' }), fileName)

  return {
    fileName,
    exportedCount,
    failedFiles,
  }
}

export async function exportSingleNote(
  note: VaultNoteItem,
  catalog: VaultCatalog | null,
  cachedRawMarkdown?: string,
): Promise<void> {
  const safeName = `${sanitizeFileSegment(note.title)}.${note.extension || 'md'}`

  if (note.extension === 'md' && typeof cachedRawMarkdown === 'string') {
    const bytes = new Uint8Array(strToU8(cachedRawMarkdown)).buffer
    triggerBrowserDownload(new Blob([bytes], { type: 'text/markdown;charset=utf-8' }), safeName)
    return
  }

  const res = await fetch(buildFetchUrl(note, catalog))
  if (!res.ok) {
    throw new Error(`No s’ha pogut descarregar el fitxer (${res.status}).`)
  }

  const blob = await res.blob()
  const mime =
    note.extension === 'pdf'
      ? 'application/pdf'
      : 'text/markdown;charset=utf-8'
  triggerBrowserDownload(new Blob([blob], { type: mime }), safeName)
}
