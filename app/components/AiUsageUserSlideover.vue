<script setup lang="ts">
import type { AiUsageEntry } from '#shared/types/aiUsage'
import type { AiUsageUserRow } from '~/utils/aiUsage'

/** Journal des appels à Claude d'un compte sur la période choisie, du plus récent au plus ancien. */
const props = defineProps<{
  row: AiUsageUserRow | null
  entries: AiUsageEntry[]
  periodLabel: string
}>()

const open = defineModel<boolean>('open', { default: false })

const { formatDate } = useDateFormat()

const title = computed(() => (props.row ? aiUsageUserLabel(props.row) : ''))

const cells = computed(() => {
  const row = props.row
  if (!row) return []
  return [
    { label: 'Coût', value: formatUsd(row.costUsd), unit: '$' },
    { label: 'Appels', value: row.calls.toLocaleString('fr-FR'), unit: row.calls > 1 ? 'appels' : 'appel' },
    { label: 'Entrée', value: formatTokens(row.inputTokens), unit: 'tokens' },
    { label: 'Sortie', value: formatTokens(row.outputTokens), unit: 'tokens' },
  ]
})
</script>

<template>
  <USlideover
    v-model:open="open"
    :title="title"
    :description="periodLabel"
    :ui="{ content: 'sm:max-w-lg' }"
  >
    <template #body>
      <div v-if="row" class="flex flex-col gap-5">
        <dl class="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-default bg-(--ui-border)">
          <div v-for="cell in cells" :key="cell.label" class="flex flex-col gap-1 bg-default p-3">
            <dt class="text-xs font-semibold uppercase tracking-wide text-dimmed">
              {{ cell.label }}
            </dt>
            <dd class="flex items-baseline gap-1">
              <span class="text-xl font-bold tabular-nums text-highlighted">{{ cell.value }}</span>
              <span class="text-sm text-muted">{{ cell.unit }}</span>
            </dd>
          </div>
        </dl>

        <section aria-labelledby="ai-usage-journal" class="flex flex-col gap-2">
          <h3 id="ai-usage-journal" class="text-lg font-bold tracking-tight text-highlighted">
            Journal
          </h3>
          <ul class="divide-y divide-default overflow-hidden rounded-xl border border-default">
            <li v-for="entry in entries" :key="entry.id" class="flex flex-col gap-1 px-3 py-2.5">
              <div class="flex items-center gap-2">
                <UIcon :name="AI_FEATURE_ICONS[entry.feature]" class="size-4 shrink-0 text-muted" aria-hidden="true" />
                <span class="min-w-0 flex-1 truncate text-sm font-medium text-highlighted">
                  {{ AI_FEATURE_LABELS[entry.feature] ?? entry.feature }}
                </span>
                <UBadge v-if="entry.refused" color="neutral" variant="subtle" size="sm">
                  Refusé
                </UBadge>
                <span class="text-sm tabular-nums text-highlighted">
                  {{ formatUsd(entry.costUsd) }}<span class="ml-0.5 text-xs text-dimmed">$</span>
                </span>
              </div>
              <p class="pl-6 text-xs tabular-nums text-dimmed">
                {{ formatDate(new Date(entry.createdAt), "d MMM 'à' HH:mm") }}
                · {{ formatTokens(entry.inputTokens + entry.cacheWriteTokens + entry.cacheReadTokens) }} → {{ formatTokens(entry.outputTokens) }} tokens
                · {{ formatDuration(entry.durationMs) }}
                <template v-if="entry.photos">
                  · {{ entry.photos }} photo{{ entry.photos > 1 ? 's' : '' }}
                </template>
              </p>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </USlideover>
</template>
