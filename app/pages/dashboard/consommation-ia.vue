<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { collection, doc, getDoc, getDocs, limit, orderBy, query, Timestamp, where, type QueryConstraint } from 'firebase/firestore'
import { useFirestore } from 'vuefire'
import type { AiUsageEntry, AiUsageUser } from '#shared/types/aiUsage'
import { nextSort, sortList, type SortOption, type SortState } from '~/utils/listSort'
import type { AiUsagePeriod, AiUsageUserRow } from '~/utils/aiUsage'

/**
 * Consommation IA (admins) : ce que coûtent les appels à Claude, par compte. Lecture seule.
 * Lit la collection `aiUsage`, que le navigateur de chaque utilisateur remplit après ses appels.
 * Comme pour le catalogue, le rôle admin ne masque que l'interface : les règles Firestore n'imposent rien.
 */
const db = useFirestore()
const { isAdmin, rightsLoaded } = useCatalogRights()
const { formatDate, formatRelative } = useDateFormat()
const isDesktop = useMediaQuery('(min-width: 1024px)')

/** Au-delà, le journal est tronqué (signalé) : largement assez pour quelques comptes. */
const MAX_ENTRIES = 5000

const period = ref<AiUsagePeriod>('month')
const periodLabel = computed(() => AI_USAGE_PERIODS.find(p => p.value === period.value)?.label ?? '')

type Report = { entries: AiUsageEntry[], users: AiUsageUser[], trackedSince: string | null, truncated: boolean }
const report = ref<Report | null>(null)
const loading = ref(true)
const errorMessage = ref<string | null>(null)
const locked = computed(() => rightsLoaded.value && !isAdmin.value)

const toIso = (value: unknown) => (value instanceof Timestamp ? value.toDate().toISOString() : new Date().toISOString())

async function fetchReport(): Promise<Report> {
  const range = aiUsagePeriodRange(period.value)
  const constraints: QueryConstraint[] = []
  if (range.from) constraints.push(where('createdAt', '>=', Timestamp.fromDate(new Date(range.from))))
  if (range.to) constraints.push(where('createdAt', '<', Timestamp.fromDate(new Date(range.to))))

  const [snapshot, first] = await Promise.all([
    getDocs(query(collection(db, 'aiUsage'), ...constraints, orderBy('createdAt', 'desc'), limit(MAX_ENTRIES + 1))),
    getDocs(query(collection(db, 'aiUsage'), orderBy('createdAt', 'asc'), limit(1))),
  ])

  const entries = snapshot.docs.slice(0, MAX_ENTRIES).map((d): AiUsageEntry => {
    const data = d.data()
    return {
      id: d.id,
      uid: String(data.uid ?? ''),
      feature: data.feature,
      model: String(data.model ?? ''),
      inputTokens: Number(data.inputTokens ?? 0),
      outputTokens: Number(data.outputTokens ?? 0),
      cacheWriteTokens: Number(data.cacheWriteTokens ?? 0),
      cacheReadTokens: Number(data.cacheReadTokens ?? 0),
      costUsd: Number(data.costUsd ?? 0),
      durationMs: Number(data.durationMs ?? 0),
      refused: data.refused === true,
      photos: Number(data.photos ?? 0),
      createdAt: toIso(data.createdAt),
    }
  })

  const uids = [...new Set(entries.map(e => e.uid).filter(Boolean))]
  const users = await Promise.all(uids.map(async (uid): Promise<AiUsageUser> => {
    const snap = await getDoc(doc(db, 'users', uid))
    const account = snap.exists() ? snap.data().account : null
    return { uid, fullName: account?.fullName ?? null, avatar: account?.avatar ?? null }
  }))

  return {
    entries,
    users,
    trackedSince: first.docs[0] ? toIso(first.docs[0].get('createdAt')) : null,
    truncated: snapshot.docs.length > MAX_ENTRIES,
  }
}

let requestId = 0
async function load() {
  if (!isAdmin.value) return
  const id = ++requestId
  loading.value = true
  errorMessage.value = null
  try {
    const result = await fetchReport()
    if (id === requestId) report.value = result
  } catch (cause) {
    if (id !== requestId) return
    console.error('Journal de consommation IA illisible :', cause)
    errorMessage.value = 'Le journal n\'a pas pu être chargé. Vérifiez la connexion et réessayez.'
  } finally {
    if (id === requestId) loading.value = false
  }
}

watch([period, isAdmin], load, { immediate: true })

const entries = computed(() => report.value?.entries ?? [])
const totals = computed(() => aiUsageTotals(entries.value))
const rows = computed(() => aiUsageByUser(entries.value, report.value?.users ?? []))

type SortKey = 'name' | 'estimate' | 'read' | 'tokens' | 'cost' | 'last'
const SORT_OPTIONS: SortOption<SortKey>[] = [
  { key: 'name', label: 'Compte', defaultDirection: 'asc', icon: 'i-lucide-user' },
  { key: 'estimate', label: 'Scan My Meal', defaultDirection: 'desc', icon: 'i-lucide-camera' },
  { key: 'read', label: 'Lecture recette', defaultDirection: 'desc', icon: 'i-lucide-book-open' },
  { key: 'tokens', label: 'Tokens', defaultDirection: 'desc', icon: 'i-lucide-hash' },
  { key: 'cost', label: 'Coût', defaultDirection: 'desc', icon: 'i-lucide-dollar-sign' },
  { key: 'last', label: 'Dernier appel', defaultDirection: 'desc', icon: 'i-lucide-clock' },
]
const sortOption = (key: SortKey) => SORT_OPTIONS.find(o => o.key === key)!
const sort = ref<SortState<SortKey>>({ key: 'cost', direction: 'desc' })
const onSort = (option: SortOption<SortKey>) => { sort.value = nextSort(sort.value, option) }

const sortValue: Record<SortKey, (row: AiUsageUserRow) => string | number> = {
  name: row => aiUsageUserLabel(row),
  estimate: row => row.byFeature['estimate-macros'],
  read: row => row.byFeature['read-recipe'],
  tokens: row => row.inputTokens + row.outputTokens,
  cost: row => row.costUsd,
  last: row => row.lastCall,
}
const sortedRows = computed(() =>
  sortList(rows.value, sortValue[sort.value.key], sort.value.direction, aiUsageUserLabel),
)

const sortItems = SORT_OPTIONS.map(o => ({ label: o.label, value: o.key, icon: o.icon }))
const sortKey = computed({
  get: () => sort.value.key,
  set: (key: SortKey) => { sort.value = { key, direction: sortOption(key).defaultDirection } },
})
const flipDirection = () => {
  sort.value = { ...sort.value, direction: sort.value.direction === 'asc' ? 'desc' : 'asc' }
}

const averageCost = computed(() => (totals.value.calls ? totals.value.costUsd / totals.value.calls : null))
const trackedSinceLabel = computed(() =>
  report.value?.trackedSince ? formatDate(new Date(report.value.trackedSince), 'd MMMM yyyy') : null,
)

const selectedUid = ref<string | null>(null)
const detailOpen = ref(false)
const selectedRow = computed(() => rows.value.find(r => r.uid === selectedUid.value) ?? null)
const selectedEntries = computed(() => entries.value.filter(e => e.uid === selectedUid.value))
function openDetail(row: AiUsageUserRow) {
  selectedUid.value = row.uid
  detailOpen.value = true
}

const initials = (row: AiUsageUserRow) => aiUsageUserLabel(row).slice(0, 1).toUpperCase()
</script>

<template>
  <UDashboardPanel id="consommation-ia">
    <template #header>
      <UDashboardNavbar title="Consommation IA">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton
            v-if="!locked"
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="ghost"
            aria-label="Actualiser"
            :loading="loading"
            @click="load"
          />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <UEmpty
        v-if="locked"
        class="py-16"
        icon="i-lucide-lock"
        title="Réservé aux administrateurs"
        description="Cette page montre ce que coûtent les appels à Claude de chaque compte. Demandez le rôle admin pour y accéder."
        :actions="[{ label: 'Retour à l\'accueil', to: '/dashboard', color: 'neutral', variant: 'outline' }]"
      />

      <div v-else class="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <UTabs
            v-model="period"
            :items="AI_USAGE_PERIODS"
            :content="false"
            variant="pill"
            size="xs"
            aria-label="Période"
            class="w-full sm:w-auto"
          />
          <p class="text-xs text-dimmed">
            <template v-if="trackedSinceLabel">
              Suivi depuis le {{ trackedSinceLabel }} · coûts estimés au tarif public Anthropic
            </template>
            <template v-else-if="!loading && !errorMessage">
              Aucun appel enregistré pour l'instant
            </template>
          </p>
        </div>

        <UAlert
          v-if="errorMessage"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          title="Journal indisponible"
          :description="errorMessage"
          :actions="[{ label: 'Réessayer', color: 'error', variant: 'outline', onClick: load }]"
        />

        <template v-else>
          <!-- Relevé : une seule grille à filets. Le coût n'a pas d'objectif : aucune couleur de verdict. -->
          <section
            aria-label="Relevé de la période"
            class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-default bg-border lg:grid-cols-4"
          >
            <div class="col-span-2 flex flex-col gap-1 bg-default p-4 sm:p-5 lg:col-span-1">
              <p class="text-xs font-semibold uppercase tracking-wide text-dimmed">
                Coût total
              </p>
              <USkeleton v-if="loading && !report" class="h-10 w-28" />
              <p v-else class="flex items-baseline gap-1">
                <span class="text-4xl font-bold tracking-tight tabular-nums text-highlighted">{{ formatUsd(totals.costUsd) }}</span>
                <span class="text-sm text-muted">$</span>
              </p>
              <p class="text-xs text-dimmed">
                <template v-if="totals.refused">
                  Dont <span class="tabular-nums">{{ formatUsd(totals.refusedCostUsd) }}</span> $ en réponses refusées
                </template>
                <template v-else>
                  {{ periodLabel }}
                </template>
              </p>
            </div>

            <div class="flex flex-col gap-1 bg-default p-4 sm:p-5">
              <p class="text-xs font-semibold uppercase tracking-wide text-dimmed">
                Appels
              </p>
              <USkeleton v-if="loading && !report" class="h-8 w-16" />
              <p v-else class="flex items-baseline gap-1">
                <span class="text-2xl font-bold tabular-nums text-highlighted">{{ totals.calls.toLocaleString('fr-FR') }}</span>
                <span class="text-sm text-muted">{{ totals.calls > 1 ? 'appels' : 'appel' }}</span>
              </p>
              <p class="text-xs text-dimmed">
                {{ rows.length }} compte{{ rows.length > 1 ? 's' : '' }}<template v-if="totals.refused">
                  · <span class="tabular-nums">{{ totals.refused }}</span> refusé{{ totals.refused > 1 ? 's' : '' }}
                </template>
              </p>
            </div>

            <div class="flex flex-col gap-1 bg-default p-4 sm:p-5">
              <p class="text-xs font-semibold uppercase tracking-wide text-dimmed">
                Tokens
              </p>
              <USkeleton v-if="loading && !report" class="h-8 w-20" />
              <p v-else class="flex items-baseline gap-1">
                <span class="text-2xl font-bold tabular-nums text-highlighted">{{ formatTokens(totals.inputTokens + totals.outputTokens) }}</span>
                <span class="text-sm text-muted">tokens</span>
              </p>
              <p class="text-xs tabular-nums text-dimmed">
                {{ formatTokens(totals.inputTokens) }} en entrée · {{ formatTokens(totals.outputTokens) }} en sortie
              </p>
            </div>

            <div class="col-span-2 flex flex-col gap-1 bg-default p-4 sm:p-5 lg:col-span-1">
              <p class="text-xs font-semibold uppercase tracking-wide text-dimmed">
                Coût moyen
              </p>
              <USkeleton v-if="loading && !report" class="h-8 w-20" />
              <p v-else-if="averageCost !== null" class="flex items-baseline gap-1">
                <span class="text-2xl font-bold tabular-nums text-highlighted">{{ formatUsd(averageCost) }}</span>
                <span class="text-sm text-muted">$ / appel</span>
              </p>
              <p v-else class="text-2xl font-bold text-dimmed">
                —
              </p>
              <p class="text-xs text-dimmed">
                Refus compris
              </p>
            </div>
          </section>

          <UAlert
            v-if="report?.truncated"
            color="neutral"
            variant="subtle"
            icon="i-lucide-info"
            description="Plus de 5 000 appels sur la période : seuls les plus récents sont comptés. Choisissez une période plus courte."
          />

          <section aria-labelledby="ai-usage-accounts" class="flex flex-col gap-3">
            <div class="flex items-center justify-between gap-3">
              <h2 id="ai-usage-accounts" class="text-lg font-bold tracking-tight text-highlighted">
                Par compte
              </h2>
              <!-- Sous 1024 px, pas d'en-têtes de colonnes : le tri passe par ce champ. -->
              <div v-if="!isDesktop && rows.length > 1" class="flex items-center gap-1">
                <USelect v-model="sortKey" :items="sortItems" size="sm" class="w-40" aria-label="Trier par" />
                <UButton
                  :icon="sort.direction === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  :aria-label="sort.direction === 'asc' ? 'Ordre croissant' : 'Ordre décroissant'"
                  @click="flipDirection"
                />
              </div>
            </div>

            <div
              v-if="!loading && rows.length === 0"
              class="flex flex-col items-center gap-1 rounded-xl border border-dashed border-default px-4 py-10 text-center"
            >
              <UIcon name="i-lucide-sparkles" class="size-5 text-dimmed" aria-hidden="true" />
              <p class="text-sm font-medium text-highlighted">
                Aucun appel sur la période
              </p>
              <p class="max-w-sm text-xs text-dimmed">
                Chaque utilisation de Scan My Meal ou de la lecture de recette par photo apparaîtra ici, avec son coût.
              </p>
            </div>

            <!-- ≥ 1024 px : tableau triable. -->
            <div v-else-if="isDesktop" class="overflow-hidden rounded-xl border border-default bg-default">
              <table class="w-full border-separate border-spacing-0 text-sm">
                <caption class="sr-only">
                  Consommation IA par compte, {{ periodLabel }}
                </caption>
                <thead>
                  <tr class="[&>th]:border-b [&>th]:border-default">
                    <SortableHeader :option="sortOption('name')" :sort="sort" class="pl-1" @sort="onSort" />
                    <SortableHeader :option="sortOption('estimate')" :sort="sort" dense align="right" @sort="onSort" />
                    <SortableHeader :option="sortOption('read')" :sort="sort" dense align="right" @sort="onSort" />
                    <SortableHeader :option="sortOption('tokens')" :sort="sort" dense align="right" @sort="onSort" />
                    <SortableHeader :option="sortOption('cost')" :sort="sort" dense align="right" @sort="onSort" />
                    <SortableHeader :option="sortOption('last')" :sort="sort" dense align="right" @sort="onSort" />
                  </tr>
                </thead>
                <tbody class="[&>tr:not(:first-child)>td]:border-t [&>tr>td]:border-default">
                  <template v-if="loading && !report">
                    <tr v-for="i in 3" :key="`skeleton-${i}`">
                      <td class="px-4 py-2.5">
                        <div class="flex items-center gap-2.5">
                          <USkeleton class="size-6 shrink-0 rounded-full" /><USkeleton class="h-4 w-40" />
                        </div>
                      </td>
                      <td v-for="c in 5" :key="c" class="py-3 pl-2 pr-5">
                        <USkeleton class="ml-auto h-4 w-10" />
                      </td>
                    </tr>
                  </template>
                  <template v-else>
                    <tr
                      v-for="row in sortedRows"
                      :key="row.uid"
                      tabindex="0"
                      class="cursor-pointer transition-colors hover:[&>td]:bg-elevated/60 focus-visible:outline-none focus-visible:[&>td]:bg-elevated/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                      @click="openDetail(row)"
                      @keydown.enter.prevent="openDetail(row)"
                      @keydown.space.prevent="openDetail(row)"
                    >
                      <td class="px-4 py-2">
                        <div class="flex min-w-0 items-center gap-2.5">
                          <UAvatar :src="row.avatar ?? undefined" :text="initials(row)" size="2xs" />
                          <span class="truncate font-medium text-highlighted">{{ aiUsageUserLabel(row) }}</span>
                        </div>
                      </td>
                      <td
                        class="py-2 pl-2 pr-5 text-right tabular-nums"
                        :class="sort.key === 'estimate' ? 'font-semibold text-highlighted' : ''"
                      >
                        <span v-if="row.byFeature['estimate-macros']">{{ row.byFeature['estimate-macros'] }}</span>
                        <span v-else class="text-dimmed">—</span>
                      </td>
                      <td
                        class="py-2 pl-2 pr-5 text-right tabular-nums"
                        :class="sort.key === 'read' ? 'font-semibold text-highlighted' : ''"
                      >
                        <span v-if="row.byFeature['read-recipe']">{{ row.byFeature['read-recipe'] }}</span>
                        <span v-else class="text-dimmed">—</span>
                      </td>
                      <td
                        class="whitespace-nowrap py-2 pl-2 pr-5 text-right tabular-nums"
                        :class="sort.key === 'tokens' ? 'font-semibold text-highlighted' : ''"
                      >
                        {{ formatTokens(row.inputTokens + row.outputTokens) }}
                      </td>
                      <td
                        class="whitespace-nowrap py-2 pl-2 pr-5 text-right tabular-nums"
                        :class="sort.key === 'cost' ? 'font-semibold text-highlighted' : ''"
                      >
                        {{ formatUsd(row.costUsd) }}<span class="ml-0.5 text-xs font-normal text-dimmed">$</span>
                      </td>
                      <td
                        class="whitespace-nowrap py-2 pl-2 pr-5 text-right"
                        :class="sort.key === 'last' ? 'font-semibold text-highlighted' : 'text-muted'"
                        :title="formatDate(new Date(row.lastCall))"
                      >
                        {{ formatRelative(new Date(row.lastCall)) }}
                      </td>
                    </tr>
                  </template>
                </tbody>
              </table>
            </div>

            <!-- < 1024 px : liste compacte sur deux lignes. -->
            <ul v-else class="divide-y divide-default overflow-hidden rounded-xl border border-default bg-default">
              <template v-if="loading && !report">
                <li v-for="i in 3" :key="`skeleton-${i}`" class="flex items-center gap-3 px-3 py-3">
                  <USkeleton class="size-8 shrink-0 rounded-full" />
                  <div class="flex flex-1 flex-col gap-1.5">
                    <USkeleton class="h-4 w-32" /><USkeleton class="h-3 w-48" />
                  </div>
                </li>
              </template>
              <li v-for="row in sortedRows" v-else :key="row.uid">
                <button
                  type="button"
                  class="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors active:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  @click="openDetail(row)"
                >
                  <UAvatar :src="row.avatar ?? undefined" :text="initials(row)" size="sm" />
                  <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div class="flex items-baseline gap-2">
                      <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">{{ aiUsageUserLabel(row) }}</span>
                      <span class="text-sm font-semibold tabular-nums text-highlighted">
                        {{ formatUsd(row.costUsd) }}<span class="ml-0.5 text-xs font-normal text-dimmed">$</span>
                      </span>
                    </div>
                    <p class="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-dimmed">
                      <span class="inline-flex items-center gap-1">
                        <UIcon name="i-lucide-camera" class="size-3" aria-hidden="true" />
                        <span class="sr-only">Scan My Meal :</span>{{ row.byFeature['estimate-macros'] }}
                      </span>
                      <span class="inline-flex items-center gap-1">
                        <UIcon name="i-lucide-book-open" class="size-3" aria-hidden="true" />
                        <span class="sr-only">Lecture recette :</span>{{ row.byFeature['read-recipe'] }}
                      </span>
                      <span>{{ formatTokens(row.inputTokens + row.outputTokens) }} tokens</span>
                      <span>{{ formatRelative(new Date(row.lastCall)) }}</span>
                    </p>
                  </div>
                  <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
                </button>
              </li>
            </ul>
          </section>
        </template>
      </div>

      <AiUsageUserSlideover
        v-model:open="detailOpen"
        :row="selectedRow"
        :entries="selectedEntries"
        :period-label="periodLabel"
      />
    </template>
  </UDashboardPanel>
</template>
