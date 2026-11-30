import type { AiFeature, AiUsageEntry, AiUsageUser } from '#shared/types/aiUsage'

export const AI_FEATURE_LABELS: Record<AiFeature, string> = {
  'estimate-macros': 'Scan My Meal',
  'read-recipe': 'Lecture recette',
}

export const AI_FEATURE_ICONS: Record<AiFeature, string> = {
  'estimate-macros': 'i-lucide-camera',
  'read-recipe': 'i-lucide-book-open',
}

export type AiUsagePeriod = 'month' | 'previous-month' | '30-days' | 'all'

export const AI_USAGE_PERIODS: { label: string, value: AiUsagePeriod }[] = [
  { label: 'Ce mois', value: 'month' },
  { label: 'Mois précédent', value: 'previous-month' },
  { label: '30 jours', value: '30-days' },
  { label: 'Tout', value: 'all' },
]

/** Bornes de la période, en heure locale : `from` inclus, `to` exclu ; absentes pour « Tout ». */
export function aiUsagePeriodRange(period: AiUsagePeriod, now = new Date()): { from?: string, to?: string } {
  const y = now.getFullYear()
  const m = now.getMonth()
  switch (period) {
    case 'month':
      return { from: new Date(y, m, 1).toISOString() }
    case 'previous-month':
      return { from: new Date(y, m - 1, 1).toISOString(), to: new Date(y, m, 1).toISOString() }
    case '30-days':
      return { from: new Date(y, m, now.getDate() - 29).toISOString() }
    case 'all':
      return {}
  }
}

export type AiUsageTotals = {
  calls: number
  /** Appels facturés dont la réponse n'a pas servi (refus, photo sans recette). */
  refused: number
  /** Part du coût perdue dans ces refus, en dollars. */
  refusedCostUsd: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

function emptyTotals(): AiUsageTotals {
  return { calls: 0, refused: 0, refusedCostUsd: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }
}

function addEntry(totals: AiUsageTotals, entry: AiUsageEntry) {
  totals.calls++
  if (entry.refused) {
    totals.refused++
    totals.refusedCostUsd += entry.costUsd
  }
  // Entrée facturée = tokens hors cache + écrits en cache + lus en cache.
  totals.inputTokens += entry.inputTokens + entry.cacheWriteTokens + entry.cacheReadTokens
  totals.outputTokens += entry.outputTokens
  totals.costUsd += entry.costUsd
}

export function aiUsageTotals(entries: AiUsageEntry[]): AiUsageTotals {
  const totals = emptyTotals()
  for (const e of entries) addEntry(totals, e)
  return totals
}

export type AiUsageUserRow = AiUsageTotals & {
  uid: string
  name: string | null
  avatar: string | null
  byFeature: Record<AiFeature, number>
  /** ISO du dernier appel. */
  lastCall: string
}

/** Une ligne par compte ayant au moins un appel sur la période. `entries` est trié du plus récent au plus ancien. */
export function aiUsageByUser(entries: AiUsageEntry[], users: AiUsageUser[]): AiUsageUserRow[] {
  const userById = new Map(users.map(u => [u.uid, u]))
  const rows = new Map<string, AiUsageUserRow>()
  for (const entry of entries) {
    let row = rows.get(entry.uid)
    if (!row) {
      const user = userById.get(entry.uid)
      row = {
        ...emptyTotals(),
        uid: entry.uid,
        name: user?.fullName ?? null,
        avatar: user?.avatar ?? null,
        byFeature: { 'estimate-macros': 0, 'read-recipe': 0 },
        lastCall: entry.createdAt,
      }
      rows.set(entry.uid, row)
    }
    addEntry(row, entry)
    row.byFeature[entry.feature] = (row.byFeature[entry.feature] ?? 0) + 1
    if (entry.createdAt > row.lastCall) row.lastCall = entry.createdAt
  }
  return [...rows.values()]
}

/** Coût en dollars, à la française : 3 décimales sous 1 $ (un appel coûte quelques centimes), 2 au-delà. */
export function formatUsd(value: number) {
  const digits = value !== 0 && Math.abs(value) < 1 ? 3 : 2
  return value.toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** Nombre de tokens abrégé : « 812 », « 12,4 k », « 1,25 M ». L'unité (« tokens ») est affichée à part. */
export function formatTokens(value: number) {
  if (value < 1000) return value.toLocaleString('fr-FR')
  if (value < 1_000_000) {
    return `${(value / 1000).toLocaleString('fr-FR', { maximumFractionDigits: value < 100_000 ? 1 : 0 })} k`
  }
  return `${(value / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} M`
}

export function formatDuration(ms: number) {
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`
}

/** Nom affiché d'un compte ; uid abrégé si le compte n'a pas (ou plus) de nom. */
export function aiUsageUserLabel(row: { uid: string, name: string | null }) {
  return row.name?.trim() || `Compte ${row.uid.slice(0, 6)}…`
}
