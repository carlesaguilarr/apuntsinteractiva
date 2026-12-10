import type {
  GitHubTreeNode,
  LoadedNote,
  MarkdownHeading,
  SubjectMetadata,
  VaultCatalog,
  VaultFolderNode,
  VaultNoteItem,
  VaultSubject,
} from '../types/vault'

export const VAULT_OWNER = 'carlesaguilarr'
export const VAULT_REPO = 'Vault'
export const VAULT_BRANCH = 'main'

const TREE_CACHE_KEY = 'apunts_vault_tree_v3'
const LEGACY_TREE_CACHE_KEY = 'apunts_vault_tree_v2'
const NOTE_CACHE_PREFIX = 'apunts_vault_note_v1_'
const CACHE_TTL_MS = 15 * 60 * 1000 // 15 minuts

function safeStorageGet(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function safeStorageRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key)
  } catch {
    // ignora errors d'accés a l'emmagatzematge
  }
}

export function clearNoteContentCache(): void {
  try {
    const keysToDelete: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)
      if (key && key.startsWith(NOTE_CACHE_PREFIX)) {
        keysToDelete.push(key)
      }
    }
    for (const key of keysToDelete) {
      sessionStorage.removeItem(key)
    }
  } catch {
    // ignora errors d'accés a sessionStorage
  }
}

function safeStorageSet(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value)
  } catch {
    // Si la quota és plena (p. ex. molts apunts en caché), alliberem la caché d'apunts i reintentem un cop
    if (storage === sessionStorage) {
      clearNoteContentCache()
      try {
        storage.setItem(key, value)
      } catch {
        // continua sense persistir en caché abans que descartar dades noves
      }
    }
  }
}

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']

const ASSET_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'pdf',
  'mp4',
  'webm',
  'mp3',
  'wav',
])

export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
}

export function encodeGitHubPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export function getRawFileUrl(path: string, ref = VAULT_BRANCH): string {
  return `https://raw.githubusercontent.com/${VAULT_OWNER}/${VAULT_REPO}/${ref}/${encodeGitHubPath(path)}`
}

export function getGitHubBlobUrl(path: string): string {
  return `https://github.com/${VAULT_OWNER}/${VAULT_REPO}/blob/${VAULT_BRANCH}/${encodeGitHubPath(path)}`
}

function shouldIgnorePath(path: string): boolean {
  const parts = path.split('/')
  return parts.some((part) => part.startsWith('.') || part.startsWith('_'))
}

function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  if (idx === -1) return ''
  return filename.slice(idx + 1).toLowerCase()
}

function stripExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  if (idx === -1) return filename
  return filename.slice(0, idx)
}

function isDraftNote(filename: string): boolean {
  const lower = filename.toLowerCase()
  return lower.includes('placeholder') || lower.includes('falta rehacer') || lower.includes('esborrany')
}

function sortNodesNaturally<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, 'ca', { numeric: true, sensitivity: 'base' }),
  )
}

export function isReferencesFolderName(folderName: string): boolean {
  const normalized = normalizeMetaKey(folderName)
  return (
    normalized === 'referencias' ||
    normalized === 'referencies' ||
    normalized === 'referencia'
  )
}

function sortSubfoldersNaturally(subfolders: VaultFolderNode[]): VaultFolderNode[] {
  return [...subfolders].sort((a, b) => {
    const aIsRef = isReferencesFolderName(a.name) ? 1 : 0
    const bIsRef = isReferencesFolderName(b.name) ? 1 : 0
    if (aIsRef !== bIsRef) return aIsRef - bIsRef
    return a.name.localeCompare(b.name, 'ca', { numeric: true, sensitivity: 'base' })
  })
}

export function flattenFolderNotes(folder: VaultFolderNode): VaultNoteItem[] {
  const ordered: VaultNoteItem[] = []

  const visit = (node: VaultFolderNode) => {
    for (const note of node.notes) {
      ordered.push(note)
    }
    for (const sub of node.subfolders) {
      visit(sub)
    }
  }

  visit(folder)
  return ordered
}

function buildFolderTree(
  subjectName: string,
  subjectPath: string,
  notes: VaultNoteItem[],
): VaultFolderNode {
  const root: VaultFolderNode = {
    name: subjectName,
    path: subjectPath,
    slug: slugify(subjectPath),
    notes: [],
    subfolders: [],
    totalNotes: 0,
  }

  for (const note of notes) {
    // folderSegments are segments strictly between subject root and file name
    let current = root
    let currentPath = subjectPath

    for (const seg of note.folderSegments) {
      currentPath = `${currentPath}/${seg}`
      let next = current.subfolders.find((f) => f.name === seg)
      if (!next) {
        next = {
          name: seg,
          path: currentPath,
          slug: slugify(currentPath),
          notes: [],
          subfolders: [],
          totalNotes: 0,
        }
        current.subfolders.push(next)
      }
      current = next
    }
    current.notes.push(note)
  }

  const finalize = (folder: VaultFolderNode): number => {
    folder.notes = sortNodesNaturally(folder.notes)
    folder.subfolders = sortSubfoldersNaturally(folder.subfolders)
    let count = folder.notes.length
    for (const sub of folder.subfolders) {
      count += finalize(sub)
    }
    folder.totalNotes = count
    return count
  }

  finalize(root)
  return root
}

const SURVIVAL_GUIDE_SECTION_LABEL = 'Guies de supervivència'
const SURVIVAL_GUIDE_SECTION_RANK = 5

const SURVIVAL_GUIDE_KEYS = new Set([
  'guia',
  'guies',
  'guias',
  'supervivencia',
  'guia supervivencia',
  'guies supervivencia',
  'guias supervivencia',
  'guia de supervivencia',
  'guies de supervivencia',
  'guias de supervivencia',
])

export function normalizeMetaKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isSurvivalGuideKey(value?: string): boolean {
  if (!value?.trim()) return false
  const normalized = normalizeMetaKey(value)
  return SURVIVAL_GUIDE_KEYS.has(normalized) || normalized.includes('supervivencia')
}

export function isSurvivalGuideTag(tag?: string): boolean {
  return isSurvivalGuideKey(tag)
}

export function isSurvivalGuideMeta(meta?: SubjectMetadata): boolean {
  if (!meta) return false
  if (isSurvivalGuideKey(meta.curs)) return true
  return meta.tags.some((tag) => isSurvivalGuideTag(tag))
}

export function isSurvivalGuideSubject(subject?: VaultSubject | null): boolean {
  return isSurvivalGuideMeta(subject?.meta)
}

export function normalizeTagKey(tag: string): string {
  if (isSurvivalGuideTag(tag)) return 'guies-supervivencia'
  return normalizeMetaKey(tag).replace(/\s+/g, '-')
}

const COURSE_LABELS: Record<string, { label: string; rank: number }> = {
  primer: { label: 'Primer curs', rank: 1 },
  '1': { label: 'Primer curs', rank: 1 },
  '1r': { label: 'Primer curs', rank: 1 },
  '1r curs': { label: 'Primer curs', rank: 1 },
  'primer curs': { label: 'Primer curs', rank: 1 },
  segon: { label: 'Segon curs', rank: 2 },
  '2': { label: 'Segon curs', rank: 2 },
  '2n': { label: 'Segon curs', rank: 2 },
  '2n curs': { label: 'Segon curs', rank: 2 },
  'segon curs': { label: 'Segon curs', rank: 2 },
  tercer: { label: 'Tercer curs', rank: 3 },
  '3': { label: 'Tercer curs', rank: 3 },
  '3r': { label: 'Tercer curs', rank: 3 },
  '3r curs': { label: 'Tercer curs', rank: 3 },
  'tercer curs': { label: 'Tercer curs', rank: 3 },
  quart: { label: 'Quart curs', rank: 4 },
  '4': { label: 'Quart curs', rank: 4 },
  '4t': { label: 'Quart curs', rank: 4 },
  '4t curs': { label: 'Quart curs', rank: 4 },
  'quart curs': { label: 'Quart curs', rank: 4 },
  guia: { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  guies: { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  guias: { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  supervivencia: { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  'guia supervivencia': { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  'guies supervivencia': { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  'guias supervivencia': { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  'guia de supervivencia': { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  'guies de supervivencia': { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
  'guias de supervivencia': { label: SURVIVAL_GUIDE_SECTION_LABEL, rank: SURVIVAL_GUIDE_SECTION_RANK },
}

const SEMESTER_LABELS: Record<string, { label: string; rank: number }> = {
  primer: { label: 'Primer semestre', rank: 1 },
  '1': { label: 'Primer semestre', rank: 1 },
  '1r': { label: 'Primer semestre', rank: 1 },
  '1r semestre': { label: 'Primer semestre', rank: 1 },
  'primer semestre': { label: 'Primer semestre', rank: 1 },
  segon: { label: 'Segon semestre', rank: 2 },
  '2': { label: 'Segon semestre', rank: 2 },
  '2n': { label: 'Segon semestre', rank: 2 },
  '2n semestre': { label: 'Segon semestre', rank: 2 },
  'segon semestre': { label: 'Segon semestre', rank: 2 },
  anual: { label: 'Anual', rank: 3 },
}

const TAG_LABELS: Record<string, string> = {
  obligatoria: 'Obligatòria',
  optativa: 'Optativa',
  basica: 'Formació bàsica',
  troncal: 'Troncal',
  practiques: 'Pràctiques',
  tfg: 'TFG',
  guia: SURVIVAL_GUIDE_SECTION_LABEL,
  guies: SURVIVAL_GUIDE_SECTION_LABEL,
  guias: SURVIVAL_GUIDE_SECTION_LABEL,
  supervivencia: SURVIVAL_GUIDE_SECTION_LABEL,
  'guia supervivencia': SURVIVAL_GUIDE_SECTION_LABEL,
  'guies supervivencia': SURVIVAL_GUIDE_SECTION_LABEL,
  'guias supervivencia': SURVIVAL_GUIDE_SECTION_LABEL,
  'guia de supervivencia': SURVIVAL_GUIDE_SECTION_LABEL,
  'guies de supervivencia': SURVIVAL_GUIDE_SECTION_LABEL,
  'guias de supervivencia': SURVIVAL_GUIDE_SECTION_LABEL,
}

function capitalizeWord(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}

export function formatCourseLabel(curs?: string): string | null {
  if (!curs?.trim()) return null
  const key = normalizeMetaKey(curs)
  if (isSurvivalGuideKey(key)) return SURVIVAL_GUIDE_SECTION_LABEL
  return COURSE_LABELS[key]?.label ?? capitalizeWord(curs)
}

export function formatSemesterLabel(semestre?: string): string | null {
  if (!semestre?.trim()) return null
  const key = normalizeMetaKey(semestre)
  return SEMESTER_LABELS[key]?.label ?? capitalizeWord(semestre)
}

export function formatCourseSemesterLabel(meta?: SubjectMetadata): string | null {
  if (isSurvivalGuideMeta(meta)) {
    const sem = formatSemesterLabel(meta?.semestre)
    if (sem && normalizeMetaKey(sem) !== 'general') {
      return `${SURVIVAL_GUIDE_SECTION_LABEL} · ${sem}`
    }
    return SURVIVAL_GUIDE_SECTION_LABEL
  }
  const curs = formatCourseLabel(meta?.curs)
  const semestre = formatSemesterLabel(meta?.semestre)
  if (curs && semestre) return `${curs} · ${semestre}`
  return curs || semestre || null
}

export function formatTagLabel(tag: string): string {
  const key = normalizeMetaKey(tag)
  if (isSurvivalGuideKey(key)) return SURVIVAL_GUIDE_SECTION_LABEL
  return TAG_LABELS[key] ?? capitalizeWord(tag.replace(/[-_]+/g, ' '))
}

function getCourseRank(curs?: string): number {
  if (!curs?.trim()) return 99
  const key = normalizeMetaKey(curs)
  if (isSurvivalGuideKey(key)) return SURVIVAL_GUIDE_SECTION_RANK
  return COURSE_LABELS[key]?.rank ?? 50
}

function getEffectiveCourseRank(meta?: SubjectMetadata): number {
  if (isSurvivalGuideMeta(meta)) return SURVIVAL_GUIDE_SECTION_RANK
  return getCourseRank(meta?.curs)
}

function getSemesterRank(semestre?: string): number {
  if (!semestre?.trim()) return 99
  return SEMESTER_LABELS[normalizeMetaKey(semestre)]?.rank ?? 50
}

export interface SemesterGroup {
  label: string
  rank: number
  subjects: VaultSubject[]
}

export interface CourseGroup {
  label: string
  rank: number
  isGuideGroup: boolean
  semesters: SemesterGroup[]
}

export function groupSubjectsByCurriculum(subjects: VaultSubject[]): CourseGroup[] {
  const courseMap = new Map<
    string,
    { rank: number; isGuideGroup: boolean; semMap: Map<string, SemesterGroup> }
  >()

  for (const subject of subjects) {
    const isGuide = isSurvivalGuideSubject(subject)
    const courseLabel = isGuide
      ? SURVIVAL_GUIDE_SECTION_LABEL
      : (formatCourseLabel(subject.meta?.curs) ?? 'Altres assignatures')
    const courseRank = isGuide
      ? SURVIVAL_GUIDE_SECTION_RANK
      : getCourseRank(subject.meta?.curs)
    const semLabel = formatSemesterLabel(subject.meta?.semestre) ?? 'General'
    const semRank = getSemesterRank(subject.meta?.semestre)

    let courseEntry = courseMap.get(courseLabel)
    if (!courseEntry) {
      courseEntry = { rank: courseRank, isGuideGroup: isGuide, semMap: new Map() }
      courseMap.set(courseLabel, courseEntry)
    }

    let semEntry = courseEntry.semMap.get(semLabel)
    if (!semEntry) {
      semEntry = { label: semLabel, rank: semRank, subjects: [] }
      courseEntry.semMap.set(semLabel, semEntry)
    }

    semEntry.subjects.push(subject)
  }

  return Array.from(courseMap.entries())
    .map(([label, data]) => ({
      label,
      rank: data.rank,
      isGuideGroup: data.isGuideGroup,
      semesters: Array.from(data.semMap.values()).sort((a, b) => a.rank - b.rank),
    }))
    .sort((a, b) => a.rank - b.rank)
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

export function parseSubjectMeta(markdown: string): SubjectMetadata {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return { tags: [] }

  const lines = match[1].split(/\r?\n/)
  const meta: SubjectMetadata = { tags: [] }
  let currentArrayKey: string | null = null

  for (const rawLine of lines) {
    const listMatch = rawLine.match(/^\s*-\s+(.+)$/)
    if (listMatch && currentArrayKey === 'tags') {
      const tag = unquoteYaml(listMatch[1])
      if (tag) meta.tags.push(tag)
      continue
    }

    const kvMatch = rawLine.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/)
    if (!kvMatch) {
      currentArrayKey = null
      continue
    }

    const key = kvMatch[1].trim().toLowerCase()
    const rawVal = kvMatch[2].trim()

    if (key === 'tags') {
      if (!rawVal) {
        currentArrayKey = 'tags'
      } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        currentArrayKey = null
        const items = rawVal
          .slice(1, -1)
          .split(',')
          .map((s) => unquoteYaml(s))
          .filter(Boolean)
        meta.tags.push(...items)
      } else {
        currentArrayKey = null
        const single = unquoteYaml(rawVal)
        if (single) meta.tags.push(single)
      }
      continue
    }

    currentArrayKey = null
    const val = unquoteYaml(rawVal)
    if (!val) continue

    if (key === 'curs') meta.curs = val
    else if (key === 'semestre') meta.semestre = val
    else if (key === 'descripcio' || key === 'descripció') meta.descripcio = val
    else if (key === 'ordre') {
      const parsed = Number(val)
      if (!Number.isNaN(parsed)) meta.ordre = parsed
    }
  }

  return meta
}

async function fetchSubjectsMetadata(
  tree: GitHubTreeNode[],
  commitSha?: string,
  forceRefresh = false,
): Promise<Record<string, SubjectMetadata>> {
  const metaNodes = tree.filter((node) => {
    if (node.type !== 'blob') return false
    const parts = node.path.split('/')
    return (
      parts.length === 2 &&
      !parts[0].startsWith('.') &&
      !parts[0].startsWith('_') &&
      parts[1].toLowerCase() === '_meta.md'
    )
  })

  if (metaNodes.length === 0) return {}

  const ref = commitSha || VAULT_BRANCH
  const cacheBust = forceRefresh && !commitSha ? `?t=${Date.now()}` : ''

  const entries = await Promise.all(
    metaNodes.map(async (node) => {
      const subjectName = node.path.split('/')[0]
      try {
        const res = await fetch(`${getRawFileUrl(node.path, ref)}${cacheBust}`, {
          cache: forceRefresh ? 'no-store' : 'default',
        })
        if (!res.ok) return null
        const text = await res.text()
        return [subjectName, parseSubjectMeta(text)] as const
      } catch {
        return null
      }
    }),
  )

  const result: Record<string, SubjectMetadata> = {}
  for (const entry of entries) {
    if (entry) {
      result[entry[0]] = entry[1]
    }
  }
  return result
}

export function buildCatalogFromTree(
  tree: GitHubTreeNode[],
  fetchedAt: string,
  fromCache: boolean,
  rateLimited = false,
  metaBySubject: Record<string, SubjectMetadata> = {},
  commitSha?: string,
): VaultCatalog {
  const allNotes: VaultNoteItem[] = []
  const allAssets: VaultNoteItem[] = []
  let readmeNote: VaultNoteItem | null = null
  const rawRef = commitSha || VAULT_BRANCH

  const subjectMap = new Map<string, VaultNoteItem[]>()

  for (const node of tree) {
    if (node.type !== 'blob') continue
    if (shouldIgnorePath(node.path)) continue

    const segments = node.path.split('/')
    const fileName = segments[segments.length - 1]
    const ext = getExtension(fileName)

    const isMarkdown = ext === 'md'
    const isAsset = ASSET_EXTENSIONS.has(ext)
    if (!isMarkdown && !isAsset) continue

    const isRootFile = segments.length === 1
    const subjectName = isRootFile ? 'General' : segments[0]
    const subjectSlug = slugify(subjectName)
    const folderSegments = isRootFile ? [] : segments.slice(1, -1)

    const item: VaultNoteItem = {
      id: node.sha || node.path,
      path: node.path,
      slug: encodeURIComponent(node.path),
      name: fileName,
      title: stripExtension(fileName),
      extension: ext,
      subjectName,
      subjectSlug,
      folderSegments,
      isDraft: isDraftNote(fileName),
      isAsset,
      rawUrl: getRawFileUrl(node.path, rawRef),
      githubUrl: getGitHubBlobUrl(node.path),
    }

    if (isRootFile && fileName.toLowerCase() === 'readme.md') {
      readmeNote = item
      continue
    }

    if (isAsset) {
      allAssets.push(item)
      // Si és un PDF dins una assignatura, també el mostrem com a material consultable
      if (ext !== 'pdf' || isRootFile) {
        continue
      }
    }

    allNotes.push(item)
    const existing = subjectMap.get(subjectName) ?? []
    existing.push(item)
    subjectMap.set(subjectName, existing)
  }

  const sortedSubjectNames = Array.from(subjectMap.keys()).sort((a, b) => {
    const metaA = metaBySubject[a]
    const metaB = metaBySubject[b]
    const courseDiff = getEffectiveCourseRank(metaA) - getEffectiveCourseRank(metaB)
    if (courseDiff !== 0) return courseDiff
    const semDiff = getSemesterRank(metaA?.semestre) - getSemesterRank(metaB?.semestre)
    if (semDiff !== 0) return semDiff
    const orderDiff = (metaA?.ordre ?? 999) - (metaB?.ordre ?? 999)
    if (orderDiff !== 0) return orderDiff
    return a.localeCompare(b, 'ca', { numeric: true, sensitivity: 'base' })
  })

  let academicIndex = 0
  let guideIndex = 0
  const subjects: VaultSubject[] = sortedSubjectNames.map((name) => {
    const rawNotes = subjectMap.get(name) ?? []
    const rootFolder = buildFolderTree(name, name, rawNotes)
    const notes = flattenFolderNotes(rootFolder)
    const meta = metaBySubject[name]
    const isGuide = isSurvivalGuideMeta(meta)
    const romanNumeral = isGuide
      ? String(++guideIndex).padStart(2, '0')
      : (ROMAN_NUMERALS[academicIndex++] ?? String(academicIndex))

    return {
      name,
      slug: slugify(name),
      romanNumeral,
      path: name,
      totalNotes: notes.length,
      draftNotes: notes.filter((n) => n.isDraft).length,
      rootFolder,
      allNotes: notes,
      meta,
    }
  })

  return {
    subjects,
    allNotes: sortNodesNaturally(allNotes),
    allAssets,
    readmeNote,
    fetchedAt,
    commitSha,
    fromCache,
    rateLimited,
  }
}

interface CachedTreePayload {
  tree: GitHubTreeNode[]
  metaBySubject: Record<string, SubjectMetadata>
  commitSha?: string
  fetchedAt: string
  timestamp: number
}

class VaultFetchError extends Error {
  rateLimited: boolean

  constructor(message: string, rateLimited = false) {
    super(message)
    this.name = 'VaultFetchError'
    this.rateLimited = rateLimited
  }
}

async function fetchLiveVaultTree(forceRefresh: boolean): Promise<{
  tree: GitHubTreeNode[]
  commitSha?: string
}> {
  const bust = Date.now()

  // 1. Intentem primer l'endpoint propi de Vercel (/api/vault), que usa GITHUB_TOKEN i evita límits/caché CDN
  try {
    const apiRes = await fetch(`/api/vault?t=${bust}${forceRefresh ? '&refresh=1' : ''}`, {
      cache: 'no-store',
    })
    const contentType = apiRes.headers.get('content-type') ?? ''
    if (apiRes.ok && contentType.includes('application/json')) {
      const apiData = (await apiRes.json()) as {
        tree?: GitHubTreeNode[]
        commitSha?: string | null
      }
      if (Array.isArray(apiData.tree)) {
        return {
          tree: apiData.tree,
          commitSha: apiData.commitSha || undefined,
        }
      }
    }
  } catch {
    // En desenvolupament local sense funcions de Vercel o error transitori, passem a GitHub directe
  }

  // 2. Fallback directe a l'API de GitHub: resolem primer el SHA de l'últim commit per evitar caché obsoleta
  let commitSha: string | undefined
  let treeRef = VAULT_BRANCH

  const commitUrl = `https://api.github.com/repos/${VAULT_OWNER}/${VAULT_REPO}/commits/${VAULT_BRANCH}${
    forceRefresh ? `?_=${bust}` : ''
  }`

  const commitRes = await fetch(commitUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
    },
    cache: forceRefresh ? 'no-store' : 'default',
  })

  if (commitRes.status === 403 || commitRes.status === 429) {
    throw new VaultFetchError(
      'S’ha assolit temporalment el límit de consultes de GitHub. Torna-ho a provar d’aquí uns minuts.',
      true,
    )
  }

  if (commitRes.ok) {
    const commitData = (await commitRes.json()) as {
      sha?: string
      commit?: { tree?: { sha?: string } }
    }
    commitSha = commitData.sha || undefined
    treeRef = commitData.commit?.tree?.sha || commitSha || VAULT_BRANCH
  }

  const treeUrl =
    treeRef === VAULT_BRANCH && forceRefresh
      ? `https://api.github.com/repos/${VAULT_OWNER}/${VAULT_REPO}/git/trees/${VAULT_BRANCH}?recursive=1&_=${bust}`
      : `https://api.github.com/repos/${VAULT_OWNER}/${VAULT_REPO}/git/trees/${encodeURIComponent(treeRef)}?recursive=1`

  const treeRes = await fetch(treeUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
    },
    cache: forceRefresh ? 'no-store' : 'default',
  })

  if (!treeRes.ok) {
    const rateLimited = treeRes.status === 403 || treeRes.status === 429
    throw new VaultFetchError(
      rateLimited
        ? 'S’ha assolit temporalment el límit de consultes de GitHub.'
        : `No s’ha pogut connectar amb el repositori (Error ${treeRes.status}).`,
      rateLimited,
    )
  }

  const treeData = (await treeRes.json()) as { tree?: GitHubTreeNode[] }
  return {
    tree: treeData.tree ?? [],
    commitSha,
  }
}

export async function fetchVaultCatalog(forceRefresh = false): Promise<VaultCatalog> {
  const cachedRaw =
    safeStorageGet(sessionStorage, TREE_CACHE_KEY) ||
    safeStorageGet(localStorage, TREE_CACHE_KEY)
  let cached: CachedTreePayload | null = null

  if (cachedRaw) {
    try {
      cached = JSON.parse(cachedRaw) as CachedTreePayload
    } catch {
      cached = null
    }
  }

  if (!forceRefresh && cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return buildCatalogFromTree(
      cached.tree,
      cached.fetchedAt,
      true,
      false,
      cached.metaBySubject ?? {},
      cached.commitSha,
    )
  }

  try {
    const { tree, commitSha } = await fetchLiveVaultTree(forceRefresh)
    const metaBySubject = await fetchSubjectsMetadata(tree, commitSha, forceRefresh)
    const nowIso = new Date().toISOString()
    const payload: CachedTreePayload = {
      tree,
      metaBySubject,
      commitSha,
      fetchedAt: nowIso,
      timestamp: Date.now(),
    }

    if (forceRefresh) {
      clearNoteContentCache()
    }

    const serialized = JSON.stringify(payload)
    safeStorageSet(sessionStorage, TREE_CACHE_KEY, serialized)
    safeStorageSet(localStorage, TREE_CACHE_KEY, serialized)
    safeStorageRemove(sessionStorage, LEGACY_TREE_CACHE_KEY)
    safeStorageRemove(localStorage, LEGACY_TREE_CACHE_KEY)

    return buildCatalogFromTree(tree, nowIso, false, false, metaBySubject, commitSha)
  } catch (err) {
    // En una actualització manual (forceRefresh), propaguem l'error perquè la interfície n'informi l'usuari
    if (forceRefresh) {
      throw err
    }
    if (cached) {
      const rateLimited = err instanceof VaultFetchError ? err.rateLimited : true
      return buildCatalogFromTree(
        cached.tree,
        cached.fetchedAt,
        true,
        rateLimited,
        cached.metaBySubject ?? {},
        cached.commitSha,
      )
    }
    throw err
  }
}

export function stripFrontmatter(markdown: string): string {
  const match = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
  if (!match) return markdown
  return markdown.slice(match[0].length)
}

export function stripObsidianComments(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const out: string[] = []
  let inCodeFence = false
  let inCommentBlock = false

  for (const line of lines) {
    if (!inCommentBlock && /^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence
      out.push(line)
      continue
    }

    if (inCodeFence) {
      out.push(line)
      continue
    }

    let current = line
    if (inCommentBlock) {
      const endIdx = current.indexOf('%%')
      if (endIdx === -1) {
        continue
      }
      current = current.slice(endIdx + 2)
      inCommentBlock = false
    }

    current = current.replace(/%%[\s\S]*?%%/g, '')

    const startIdx = current.indexOf('%%')
    if (startIdx !== -1) {
      current = current.slice(0, startIdx)
      inCommentBlock = true
    }

    out.push(current)
  }

  return out.join('\n')
}

function resolveWikilinkTarget(targetRaw: string, catalog: VaultCatalog): VaultNoteItem | null {
  const cleanTarget = targetRaw.split('#')[0].trim().replace(/\.md$/i, '')
  if (!cleanTarget) return null

  const normalized = cleanTarget.toLowerCase()

  // 1. Coincidència exacta per ruta sense extensió
  const byPath = catalog.allNotes.find(
    (n) => n.path.replace(/\.md$/i, '').toLowerCase() === normalized,
  )
  if (byPath) return byPath

  // 2. Coincidència exacta per títol de nota
  const targetBasename = normalized.split('/').pop() ?? normalized
  const byTitle = catalog.allNotes.find((n) => n.title.toLowerCase() === targetBasename)
  if (byTitle) return byTitle

  return null
}

function resolveAssetTarget(targetRaw: string, catalog: VaultCatalog): string | null {
  const clean = targetRaw.split('|')[0].trim().toLowerCase()
  const match =
    catalog.allAssets.find((a) => a.path.toLowerCase() === clean) ||
    catalog.allAssets.find((a) => a.name.toLowerCase() === clean.split('/').pop())
  return match ? match.rawUrl : null
}

function parseObsidianEmbedMeta(inner: string): {
  target: string
  alt: string
  sizeFragment: string
} {
  const parts = inner
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean)
  const target = parts[0] ?? ''
  const defaultAlt = target.split('/').pop() ?? target

  let alt = ''
  let sizeFragment = ''

  for (const part of parts.slice(1)) {
    const dimMatch = part.match(/^(\d+)(?:x(\d+))?$/i)
    if (dimMatch) {
      const width = dimMatch[1]
      const height = dimMatch[2]
      sizeFragment = height ? `#obs-size=${width}x${height}` : `#obs-size=${width}`
    } else if (!alt) {
      alt = part
    }
  }

  return {
    target,
    alt: alt || defaultAlt,
    sizeFragment,
  }
}

const CALLOUT_DEFAULT_TITLES: Record<string, string> = {
  info: 'Informació',
  note: 'Nota',
  quote: 'Cita',
  cite: 'Cita',
  tip: 'Consell',
  hint: 'Pista',
  important: 'Important',
  warning: 'Atenció',
  caution: 'Precaució',
  attention: 'Atenció',
  danger: 'Perill',
  error: 'Error',
  failure: 'Error',
  fail: 'Error',
  missing: 'Pendent',
  bug: 'Incidència',
  success: 'Correcte',
  check: 'Verificat',
  done: 'Completat',
  question: 'Pregunta',
  help: 'Ajuda',
  faq: 'Preguntes freqüents',
  todo: 'Per fer',
  example: 'Exemple',
  abstract: 'Resum',
  summary: 'Resum',
  tldr: 'Resum',
}

function preprocessObsidianDisplayMath(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const out: string[] = []
  let inCodeFence = false
  let inMathBlock = false

  const isBlankForPrefix = (candidate: string | undefined, bqBlank: string): boolean => {
    if (candidate === undefined) return true
    return candidate.trim() === bqBlank
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^(?:\s*>\s*)*\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence
      out.push(line)
      continue
    }

    if (inCodeFence) {
      out.push(line)
      continue
    }

    // Delimitador $$ sol en una línia (inici o final de bloc matemàtic multilínia)
    const fenceMatch = line.match(/^((?:\s*>\s*)*)\s*\$\$\s*$/)
    if (fenceMatch) {
      const bqBlank = (fenceMatch[1] ?? '').trimEnd()
      const linePrefix = bqBlank ? `${bqBlank} ` : ''

      if (!inMathBlock) {
        if (out.length > 0 && !isBlankForPrefix(out[out.length - 1], bqBlank)) {
          out.push(bqBlank)
        }
        out.push(`${linePrefix}$$`)
        inMathBlock = true
      } else {
        out.push(`${linePrefix}$$`)
        inMathBlock = false
        if (i + 1 < lines.length && !isBlankForPrefix(lines[i + 1], bqBlank)) {
          out.push(bqBlank)
        }
      }
      continue
    }

    // Fórmula de bloc en una sola línia: $$...$$ o > $$...$$ (convenció d'Obsidian)
    if (!inMathBlock) {
      const singleLineMatch = line.match(/^((?:\s*>\s*)*)\s*\$\$(.+?)\$\$\s*$/)
      if (singleLineMatch) {
        const bqBlank = (singleLineMatch[1] ?? '').trimEnd()
        const formula = singleLineMatch[2].trim()
        if (formula && !formula.includes('$$')) {
          const linePrefix = bqBlank ? `${bqBlank} ` : ''
          if (out.length > 0 && !isBlankForPrefix(out[out.length - 1], bqBlank)) {
            out.push(bqBlank)
          }
          out.push(`${linePrefix}$$`)
          out.push(`${linePrefix}${formula}`)
          out.push(`${linePrefix}$$`)
          if (i + 1 < lines.length && !isBlankForPrefix(lines[i + 1], bqBlank)) {
            out.push(bqBlank)
          }
          continue
        }
      }
    }

    out.push(line)
  }

  return out.join('\n')
}

function preprocessObsidianCallouts(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const out: string[] = []
  let inCodeFence = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence
      out.push(line)
      continue
    }

    if (!inCodeFence) {
      const calloutMatch = line.match(/^(\s*)>\s*\[!([a-zA-Z0-9_-]+)\]([+-])?\s*(.*)$/)
      if (calloutMatch) {
        const indent = calloutMatch[1] ?? ''
        const type = calloutMatch[2].toLowerCase()
        const fold = calloutMatch[3] ?? ''
        const rawTitle = calloutMatch[4].trim()
        const title = rawTitle || CALLOUT_DEFAULT_TITLES[type] || type
        out.push(`${indent}> OBSCALLOUT::${type}::${fold}::${title}`)
        out.push(`${indent}>`)
        continue
      }
    }

    out.push(line)
  }

  return out.join('\n')
}

function transformLineOutsideInlineCode(line: string, transform: (chunk: string) => string): string {
  // Evita transformar wikilinks/embeds dins de codi inline `...` o fórmules `$...$`
  const segments = line.split(/(`[^`]+`)/g)
  return segments
    .map((segment, index) => (index % 2 === 1 ? segment : transform(segment)))
    .join('')
}

function transformMarkdownOutsideCodeFences(
  markdown: string,
  transformLine: (line: string) => string,
): string {
  const lines = markdown.split(/\r?\n/)
  let inCodeFence = false

  return lines
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inCodeFence = !inCodeFence
        return line
      }
      if (inCodeFence) return line
      return transformLineOutsideInlineCode(line, transformLine)
    })
    .join('\n')
}

function stripHtmlTagsForText(input: string): string {
  return input
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

export function extractHeadings(markdown: string): MarkdownHeading[] {
  const lines = markdown.split(/\r?\n/)
  const headings: MarkdownHeading[] = []
  let inCodeFence = false
  const usedIds = new Map<string, number>()

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) continue

    let level = 0
    let rawHeading = ''

    const mdMatch = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/)
    if (mdMatch) {
      level = mdMatch[1].length
      rawHeading = mdMatch[2]
    } else {
      const htmlMatch = line.match(/<h([1-3])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/i)
      if (htmlMatch) {
        level = Number(htmlMatch[1])
        rawHeading = htmlMatch[2]
      }
    }

    if (!level || !rawHeading) continue

    const text = stripHtmlTagsForText(rawHeading)
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[#([^\]]+)\]\]/g, '$1')
      .replace(/\[\[([^\]#]+)#([^\]]+)\]\]/g, '$1 › $2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (!text) continue

    let baseId = slugify(text) || `seccio-${headings.length + 1}`
    const count = usedIds.get(baseId) ?? 0
    usedIds.set(baseId, count + 1)
    if (count > 0) {
      baseId = `${baseId}-${count + 1}`
    }

    headings.push({ id: baseId, text, level })
  }

  return headings
}

export function preprocessObsidianMarkdown(
  rawMarkdown: string,
  note: VaultNoteItem,
  catalog: VaultCatalog,
): string {
  let content = stripObsidianComments(stripFrontmatter(rawMarkdown))

  const baseDir = note.path.includes('/')
    ? note.path.slice(0, note.path.lastIndexOf('/'))
    : ''

  content = transformMarkdownOutsideCodeFences(content, (chunk) => {
    let next = chunk

    // 1. Converteix incrustacions ![[imatge.png]], ![[imatge.png|400]] o ![[img.png|Peu|400x300]]
    next = next.replace(/!\[\[([^\]]+)\]\]/g, (_, inner: string) => {
      const { target, alt, sizeFragment } = parseObsidianEmbedMeta(inner)
      const resolved = resolveAssetTarget(target, catalog)
      if (resolved) {
        return `![${alt}](${resolved}${sizeFragment})`
      }

      // Si s'incrusta una nota Markdown ![[Altra nota]], oferim un enllaç directe
      const matchedNote = resolveWikilinkTarget(target, catalog)
      if (matchedNote) {
        const hashIdx = target.indexOf('#')
        const sectionPart = hashIdx === -1 ? '' : target.slice(hashIdx + 1).trim()
        const suffix = sectionPart ? `?seccio=${encodeURIComponent(slugify(sectionPart))}` : ''
        return `[↗ ${matchedNote.title}${sectionPart ? ` › ${sectionPart}` : ''}](#/apunt/${matchedNote.slug}${suffix})`
      }

      return `*[Recurs adjunt: ${alt}]*`
    })

    // 2. Converteix enllaços interns d'Obsidian:
    // [[#Secció]], [[#Secció|Àlies]], [[Apunt#Secció]], [[Apunt#Secció|Àlies]], [[Apunt|Àlies]], [[Apunt]]
    next = next.replace(/\[\[([^\]]+)\]\]/g, (_, inner: string) => {
      const pipeIdx = inner.indexOf('|')
      const targetPart = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim()
      const aliasPart = pipeIdx === -1 ? undefined : inner.slice(pipeIdx + 1).trim()

      const hashIdx = targetPart.indexOf('#')
      const notePart = (hashIdx === -1 ? targetPart : targetPart.slice(0, hashIdx)).trim()
      const rawSection = hashIdx === -1 ? '' : targetPart.slice(hashIdx + 1).trim()
      const cleanSection = rawSection.replace(/^\^/, '').trim()
      const sectionSlug = cleanSection ? slugify(cleanSection) : ''

      // Enllaç a una secció del mateix apunt: [[#Secció]]
      if (!notePart && sectionSlug) {
        const label = aliasPart || cleanSection
        return `[${label}](#obs-section/${encodeURIComponent(sectionSlug)})`
      }

      const label =
        aliasPart || (cleanSection ? `${notePart} › ${cleanSection}` : notePart || targetPart)
      const matchedNote = resolveWikilinkTarget(notePart, catalog)

      if (matchedNote) {
        const suffix = sectionSlug ? `?seccio=${encodeURIComponent(sectionSlug)}` : ''
        return `[${label}](#/apunt/${matchedNote.slug}${suffix})`
      }

      return `[${label}](#/nota-pendent/${encodeURIComponent(notePart || targetPart)})`
    })

    // 3. Resol imatges Markdown relatives ![alt](./img.png) o ![alt|400](./img.png) cap a raw.githubusercontent.com
    next = next.replace(
      /!\[([^\]]*)\]\((?!https?:\/\/|#)([^)]+)\)/g,
      (_, rawAlt: string, relPath: string) => {
        const cleaned = relPath.trim().replace(/^\.\//, '')
        const fullPath = baseDir ? `${baseDir}/${cleaned}` : cleaned
        const rawUrl = getRawFileUrl(fullPath, catalog.commitSha ?? VAULT_BRANCH)
        const sizeMatch = rawAlt.match(/^(.*?)\|(\d+(?:x\d+)?)$/i)
        if (sizeMatch) {
          const cleanAlt = sizeMatch[1].trim()
          const sizeFragment = `#obs-size=${sizeMatch[2]}`
          return `![${cleanAlt}](${rawUrl}${sizeFragment})`
        }
        return `![${rawAlt}](${rawUrl})`
      },
    )

    // 4. Resol atributs src relatius dins etiquetes HTML <img src="./img.png"> cap a raw.githubusercontent.com
    next = next.replace(
      /(<img\b[^>]*?\bsrc=["'])(?!https?:\/\/|data:|#|\/)([^"']+)(["'])/gi,
      (_, prefix: string, relPath: string, suffix: string) => {
        const cleaned = relPath.trim().replace(/^\.\//, '')
        const fullPath = baseDir ? `${baseDir}/${cleaned}` : cleaned
        const rawUrl = getRawFileUrl(fullPath, catalog.commitSha ?? VAULT_BRANCH)
        return `${prefix}${rawUrl}${suffix}`
      },
    )

    return next
  })

  content = preprocessObsidianCallouts(content)
  content = preprocessObsidianDisplayMath(content)
  return content
}

function countReadableWords(rawMarkdown: string): number {
  const clean = stripHtmlTagsForText(
    stripObsidianComments(stripFrontmatter(rawMarkdown)),
  ).trim()
  if (!clean) return 0
  return clean.split(/\s+/).filter(Boolean).length
}

export async function fetchNoteContent(
  note: VaultNoteItem,
  catalog: VaultCatalog,
  forceRefresh = false,
): Promise<LoadedNote> {
  const cacheKey = `${NOTE_CACHE_PREFIX}${note.path}`
  const cachedRaw = safeStorageGet(sessionStorage, cacheKey)

  if (!forceRefresh && cachedRaw) {
    try {
      const parsed = JSON.parse(cachedRaw) as {
        rawMarkdown: string
        sha?: string
        timestamp: number
      }
      if (parsed.sha === note.id && Date.now() - parsed.timestamp < CACHE_TTL_MS) {
        const processed = preprocessObsidianMarkdown(parsed.rawMarkdown, note, catalog)
        const headings = extractHeadings(processed)
        const words = countReadableWords(parsed.rawMarkdown)
        return {
          item: note,
          rawMarkdown: parsed.rawMarkdown,
          processedMarkdown: processed,
          headings,
          wordCount: words,
          readingTimeMin: Math.max(1, Math.round(words / 210)),
          fromCache: true,
        }
      }
    } catch {
      // ignora caché corrupta
    }
  }

  let fetchUrl = note.rawUrl
  if (!catalog.commitSha) {
    const params = new URLSearchParams({ sha: note.id })
    if (forceRefresh) {
      params.set('t', String(Date.now()))
    }
    fetchUrl = `${note.rawUrl}?${params.toString()}`
  }

  const response = await fetch(fetchUrl, {
    cache: forceRefresh || !catalog.fromCache ? 'no-store' : 'default',
  })
  if (!response.ok) {
    throw new Error(`No s’ha pogut carregar l’apunt «${note.title}» (${response.status}).`)
  }

  const rawMarkdown = await response.text()
  safeStorageSet(
    sessionStorage,
    cacheKey,
    JSON.stringify({ rawMarkdown, sha: note.id, timestamp: Date.now() }),
  )

  const processed = preprocessObsidianMarkdown(rawMarkdown, note, catalog)
  const headings = extractHeadings(processed)
  const words = countReadableWords(rawMarkdown)

  return {
    item: note,
    rawMarkdown,
    processedMarkdown: processed,
    headings,
    wordCount: words,
    readingTimeMin: Math.max(1, Math.round(words / 210)),
    fromCache: false,
  }
}
