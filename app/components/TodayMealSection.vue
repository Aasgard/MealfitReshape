<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { MealType } from '~/types/meal'
import type { MenuEntry } from '~/types/menu'
import type { TodayMealRow } from '~/types/today'
import { MEAL_TARGET_TOLERANCE, TARGET_STATUS_COLOR, targetStatus } from '~/utils/dailyTargets'
import { canSendToStock, MENU_MEAL_TYPES } from '~/utils/menuEntries'
import { dishStorageOf } from '~/utils/preparedDishes'

/** Un repas de la liste "Manger" : anneau d'objectif et icône, total, bouton d'ajout et ce qui a été enregistré (modifiable, supprimable). */
const props = defineProps<{
  row: TodayMealRow
}>()

const emit = defineEmits<{
  add: [mealType: MealType]
  /** Clic sur un repas issu d'une recette ou d'un aliment : ouvre sa fiche. */
  open: [entry: MenuEntry]
  edit: [entry: MenuEntry]
  delete: [entry: MenuEntry]
  /** Repas d'une recette : le retirer du menu et envoyer ses parts au stock. */
  stock: [entry: MenuEntry]
}>()

const isOpenable = (entry: MenuEntry) => !!(entry.recipeId || entry.ingredientId)

/** Menu « ⋮ » d'un repas enregistré. */
const entryActions = (entry: MenuEntry): DropdownMenuItem[][] => [
  [
    { label: 'Modifier le repas', icon: 'i-lucide-pencil', onSelect: () => emit('edit', entry) },
    // Une recette (pas un plat déjà pris dans le stock) peut partir au stock au lieu d'être mangée.
    ...(canSendToStock(entry) ? [{ label: 'Mettre au stock', icon: 'i-lucide-archive', onSelect: () => emit('stock', entry) }] : []),
  ],
  [{ label: 'Supprimer', icon: 'i-lucide-trash-2', color: 'error', onSelect: () => emit('delete', entry) }],
]

/** Même icône que la ligne du calendrier des menus de la semaine. */
const icon = computed(() => MENU_MEAL_TYPES.find(type => type.key === props.row.mealType)?.icon ?? 'i-lucide-utensils')

const RING_RADIUS = 16
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

/** Bleu tant que l'objectif n'est pas atteint, vert à ± 10 %, orange au-delà. */
const ringColor = computed(() =>
  props.row.targetKcal ? TARGET_STATUS_COLOR[targetStatus(props.row.kcal, props.row.targetKcal, MEAL_TARGET_TOLERANCE)] : undefined
)
const ringLength = computed(() =>
  props.row.targetKcal ? Math.min(1, props.row.kcal / props.row.targetKcal) * RING_CIRCUMFERENCE : 0
)
</script>

<template>
  <div class="p-4">
    <div class="flex items-start gap-3">
      <!-- Anneau d'objectif (repas du plan) avec l'icône du repas au centre ; pastille simple pour les lignes hors plan. -->
      <div v-if="row.targetKcal" class="relative size-10 shrink-0" aria-hidden="true">
        <svg viewBox="0 0 40 40" class="size-full" fill="none" stroke-width="4" stroke-linecap="round">
          <circle cx="20" cy="20" :r="RING_RADIUS" style="stroke: var(--ui-bg-accented)" />
          <circle
            v-if="ringLength > 0"
            class="transition-[stroke-dasharray] duration-500"
            cx="20"
            cy="20"
            :r="RING_RADIUS"
            transform="rotate(-90 20 20)"
            :stroke-dasharray="`${ringLength} ${RING_CIRCUMFERENCE}`"
            :style="{ stroke: ringColor }"
          />
        </svg>
        <UIcon :name="icon" class="absolute inset-0 m-auto size-4 text-muted" />
      </div>
      <div v-else class="flex size-10 shrink-0 items-center justify-center rounded-full bg-accented text-muted" aria-hidden="true">
        <UIcon :name="icon" class="size-4" />
      </div>

      <div class="min-w-0 flex-1">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="truncate font-semibold text-highlighted">
              {{ row.label }}
            </p>
            <p class="text-xs tabular-nums text-dimmed">
              <template v-if="row.targetKcal">
                {{ row.kcal }} / {{ row.targetKcal }} kcal
              </template>
              <template v-else>
                {{ row.kcal }} kcal<template v-if="row.note"> · {{ row.note }}</template>
              </template>
            </p>
          </div>
          <UButton
            icon="i-lucide-plus"
            color="primary"
            size="sm"
            class="shrink-0 rounded-full"
            :aria-label="`Ajouter un repas : ${row.label}`"
            @click="emit('add', row.mealType)"
          />
        </div>
      </div>
    </div>

    <ul v-if="row.entries.length" class="mt-3 flex flex-col gap-2">
      <!-- Le menu d'actions est à côté de la zone cliquable, pas dedans : un <button> ne peut pas en contenir un autre. -->
      <li
        v-for="entry in row.entries"
        :key="entry.id"
        class="flex items-center gap-1 rounded-lg border border-default bg-elevated/40 pr-1.5"
      >
        <component
          :is="isOpenable(entry) ? 'button' : 'div'"
          :type="isOpenable(entry) ? 'button' : undefined"
          class="flex min-w-0 flex-1 items-center rounded-s-lg px-3 py-2 text-start"
          :class="isOpenable(entry) && 'cursor-pointer transition-colors hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary'"
          @click="isOpenable(entry) && emit('open', entry)"
        >
          <div class="min-w-0">
            <!-- Sur mobile, même taille que le nom du repas ; plus petit à partir de sm. -->
            <p class="flex items-center gap-1.5 text-base font-medium text-highlighted sm:text-sm">
              <!-- Pris dans le stock : déjà préparé, ni à cuisiner ni à acheter. -->
              <UIcon v-if="entry.storage" :name="dishStorageOf(entry.storage).icon" class="size-4 shrink-0 text-primary sm:size-3.5" :title="`Stock · ${dishStorageOf(entry.storage).label}`" aria-hidden="true" />
              <span v-if="entry.storage" class="sr-only">Du stock :</span>
              <span class="truncate">{{ entry.label }}</span>
              <!-- Bases mangées autrement que prévu (« Mayonnaise +20 g ») : déjà dans les kcal. -->
              <UIcon v-if="entry.baseAdjustmentLabel" name="i-lucide-cooking-pot" class="size-4 shrink-0 text-primary sm:size-3.5" :title="entry.baseAdjustmentLabel" aria-hidden="true" />
              <span v-if="entry.baseAdjustmentLabel" class="sr-only">, {{ entry.baseAdjustmentLabel }}</span>
            </p>
            <!-- « 1 part · 153 kcal · G20 P5 L3 » (sans quantité pour des macros saisies à la main). -->
            <p class="truncate text-xs tabular-nums text-dimmed">
              <template v-if="entry.quantityLabel">
                {{ entry.quantityLabel }} ·
              </template>
              {{ entry.kcal }} kcal ·
              <MenuMacroLabels :carbohydrates="entry.carbohydrates" :protein="entry.protein" :fat="entry.fat" />
            </p>
          </div>
        </component>
        <!-- Commentaire du plat du stock (ex. « ajouter la crème au réchauffage »), en bulle au clic. -->
        <UPopover v-if="entry.comment" :content="{ align: 'end', side: 'top' }">
          <UButton
            icon="i-lucide-message-square-text"
            color="primary"
            variant="ghost"
            size="sm"
            class="shrink-0"
            :aria-label="`Commentaire de ${entry.label}`"
          />
          <template #content>
            <p class="max-w-64 px-3 py-2 text-sm whitespace-pre-line text-default">
              {{ entry.comment }}
            </p>
          </template>
        </UPopover>
        <UDropdownMenu :items="entryActions(entry)" :content="{ align: 'end' }" :ui="{ content: 'min-w-40' }">
          <UButton
            icon="i-lucide-ellipsis-vertical"
            color="neutral"
            variant="ghost"
            size="sm"
            class="shrink-0 text-dimmed"
            :aria-label="`Actions pour ${entry.label}`"
          />
        </UDropdownMenu>
      </li>
    </ul>
  </div>
</template>
