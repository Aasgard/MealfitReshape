<script setup lang="ts">
import type { MealBaseAdjustment } from '~/types/meal'
import type { TodayCookingRecipe } from '~/types/today'
import { dishStorageOf, wholeRecipeGap } from '~/utils/preparedDishes'
import { formatBaseGrams } from '~/utils/baseStock'

const props = defineProps<{
  /** Recettes à préparer le jour affiché, en une fois pour leurs repas des 7 jours suivants. */
  recipes: TodayCookingRecipe[]
  /** Le jour affiché est aujourd'hui (message vide adapté). */
  isToday?: boolean
}>()

const emit = defineEmits<{
  /** Clic sur une recette : ouvre sa fiche, quantités calculées pour ses parts, avec les bases de sa version. */
  open: [recipeId: string, parts: number, baseAdjustments?: MealBaseAdjustment[]]
  /** Prévoir (ou modifier) des parts en plus pour le stock. */
  surplus: [recipe: TodayCookingRecipe]
  /** Cocher ou décocher « Cuisinée », pour tout le foyer. */
  cooked: [recipe: TodayCookingRecipe]
}>()

const formatNumber = (parts: number) => parts.toLocaleString('fr-FR', { maximumFractionDigits: 2 })

const formatParts = (parts: number) => `${formatNumber(parts)} part${parts > 1 ? 's' : ''}`

const pending = computed(() => props.recipes.filter(recipe => !recipe.isCooked))
const done = computed(() => props.recipes.filter(recipe => recipe.isCooked))
/** Recettes cochées repliées sous la liste, comme « Dans le panier » en magasin. */
const doneOpen = ref(false)
const doneListId = useId()
const sections = computed(() => [
  { key: 'pending', recipes: pending.value },
  ...(doneOpen.value ? [{ key: 'done', recipes: done.value }] : []),
])

/** Durées sous les jours, avec les icônes de la page Recettes ; une durée absente ou nulle ne s'affiche pas. */
const timesOf = (recipe: TodayCookingRecipe) => [
  { key: 'prep', icon: 'i-lucide-clock', label: 'Préparation', minutes: recipe.prepTime },
  { key: 'cook', icon: 'i-lucide-cooking-pot', label: 'Cuisson', minutes: recipe.cookTime },
].filter(time => time.minutes)

/** « Cuisiné hier ? » : seulement tant qu'elle n'est pas cochée. */
const isOverdue = (recipe: TodayCookingRecipe) => !!recipe.isLate && !recipe.isCooked
/** Sans durées, « Cuisiné hier ? » n'a pas de ligne à partager : il lui faut une marge basse agrandie. */
const needsOverdueRoom = (recipe: TodayCookingRecipe) => isOverdue(recipe) && !timesOf(recipe).length

/**
 * Actions d'une ligne : la cocher, et en faire plus pour le stock. Pas de surplus pour une base (elle se range au stock
 * depuis sa fiche, en grammes), une autre version d'une fournée déjà listée, ou une recette déjà cuisinée.
 */
const actionItems = (recipe: TodayCookingRecipe) => [
  recipe.isCooked
    ? { label: recipe.base ? 'Remettre à préparer' : 'Remettre à cuisiner', icon: 'i-lucide-undo-2', onSelect: () => emit('cooked', recipe) }
    : { label: recipe.base ? 'Marquer comme préparée' : 'Marquer comme cuisinée', icon: 'i-lucide-check', onSelect: () => emit('cooked', recipe) },
  ...(recipe.base || recipe.isExtraVersion || recipe.isCooked
    ? []
    : [{
        label: recipe.surplus ? 'Modifier le surplus pour le stock' : 'En faire plus pour le stock',
        icon: recipe.surplus ? 'i-lucide-archive' : 'i-lucide-package-plus',
        onSelect: () => emit('surplus', recipe),
      }]),
]

/** Écart de la fournée, toutes versions comprises, à des recettes entières ; `null` quand le compte est rond. */
const gapOf = (recipe: TodayCookingRecipe) =>
  recipe.base || recipe.isExtraVersion ? null : wholeRecipeGap(recipe.batchParts ?? recipe.parts, recipe.persons)
const hasSeveralVersions = (recipe: TodayCookingRecipe) => Math.abs((recipe.batchParts ?? recipe.parts) - recipe.parts) > 1e-6
/** Détail de l'écart. Ex : « 0,75 recette : la recette fait 4 parts ». */
const gapLabel = (recipe: TodayCookingRecipe) => {
  const gap = gapOf(recipe)
  if (!gap) return undefined
  const total = hasSeveralVersions(recipe) ? `${formatParts(recipe.batchParts!)} toutes versions comprises, ` : ''
  return `${total}${formatNumber(gap.recipes)} recette${gap.recipes >= 2 ? 's' : ''} : la recette fait ${formatParts(recipe.persons!)}`
}
</script>

<template>
  <div class="overflow-hidden rounded-xl border border-default bg-default">
    <p v-if="!recipes.length" class="p-4 text-sm text-muted">
      Aucune recette à cuisiner {{ isToday ? "aujourd'hui" : 'ce jour-là' }}.
    </p>

    <template v-else>
      <template v-for="section in sections" :key="section.key">
        <TransitionGroup
          :id="section.key === 'done' ? doneListId : undefined"
          tag="ul"
          name="cooked"
          class="divide-y divide-default"
          :class="section.key === 'done' && 'border-t border-default'"
        >
          <!-- Le menu d'actions est à côté de la zone cliquable, pas dedans : un <button> ne peut pas en contenir un autre. -->
          <li v-for="recipe in section.recipes" :key="`${recipe.cookDay}|${recipe.recipeId}|${recipe.base ? 'base' : recipe.version?.key ?? ''}`" class="relative flex items-center">
            <button
              type="button"
              class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-4 pe-1 text-start transition-colors hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              :class="[recipe.isCooked && 'opacity-60', needsOverdueRoom(recipe) && 'pb-6']"
              @click="emit('open', recipe.recipeId, recipe.parts, recipe.version?.baseAdjustments)"
            >
              <img
                v-if="recipe.imageUrl"
                :src="recipe.imageUrl"
                alt=""
                loading="lazy"
                class="size-10 shrink-0 rounded-full bg-accented object-cover"
              >
              <div v-else class="flex size-10 shrink-0 items-center justify-center rounded-full bg-accented text-muted" aria-hidden="true">
                <UIcon :name="recipe.base ? 'i-lucide-cooking-pot' : 'i-lucide-chef-hat'" class="size-4" />
              </div>
              <div class="min-w-0 flex-1">
                <p class="line-clamp-2 break-words font-semibold text-highlighted sm:line-clamp-1" :class="recipe.isCooked && 'line-through decoration-1'">
                  {{ recipe.title }}
                </p>
                <!-- Bases différentes de la recette, ou plusieurs versions à préparer : ce qui distingue celle-ci. -->
                <p v-if="recipe.version?.label" class="mt-0.5 flex items-start gap-1 text-xs text-primary">
                  <UIcon name="i-lucide-cooking-pot" class="mt-px size-3.5 shrink-0" aria-hidden="true" />
                  <span class="min-w-0 break-words tabular-nums">{{ recipe.version.label }}</span>
                </p>
                <div class="mt-0.5 flex items-start justify-between gap-2">
                  <!--
                    Un bloc insécable par jour : un retour à la ligne commence toujours par un jour.
                    Chaque bloc porte son « · » devant lui ; la marge négative pousse celui d'un début de ligne hors du cadre, qui le masque.
                    Le surplus pour le stock ferme la ligne, comme un récipient de plus.
                  -->
                  <!-- Base à préparer : les plats qui l'attendent, faute d'assez en stock. -->
                  <span v-if="recipe.base" class="block min-w-0 flex-1 truncate text-xs text-dimmed">
                    Base pour {{ recipe.base.for.join(', ') }}
                  </span>
                  <span v-else class="block min-w-0 flex-1 overflow-hidden text-xs text-dimmed">
                    <span class="-ms-3 flex flex-wrap items-center gap-x-1 gap-y-0.5">
                      <span
                        v-for="day in recipe.days"
                        :key="day.key"
                        class="inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <span class="w-2 text-center" aria-hidden="true">·</span>
                        <span>{{ day.label }}</span>
                        <span
                          v-for="portion in day.portions"
                          :key="portion.key"
                          class="inline-flex items-center gap-0.5"
                        >
                          <UIcon
                            v-if="portion.meal"
                            :name="portion.meal.icon"
                            class="size-3.5 shrink-0"
                            :title="portion.meal.label"
                            aria-hidden="true"
                          />
                          <span v-if="portion.meal" class="sr-only">{{ portion.meal.label }}</span>
                          <span class="font-semibold tabular-nums text-muted">{{ formatNumber(portion.parts) }}</span>
                        </span>
                      </span>
                      <span v-if="recipe.surplus" class="inline-flex items-center gap-1 whitespace-nowrap text-primary">
                        <span class="w-2 text-center text-dimmed" aria-hidden="true">·</span>
                        <UIcon :name="dishStorageOf(recipe.surplus.storage).icon" class="size-3.5 shrink-0" aria-hidden="true" />
                        <span>Stock</span>
                        <span class="font-semibold tabular-nums">{{ formatNumber(recipe.surplus.parts) }}</span>
                      </span>
                    </span>
                  </span>
                </div>
                <!-- Cadres de même largeur, assez larges pour 3 chiffres : ils s'alignent d'une recette à l'autre. -->
                <p v-if="timesOf(recipe).length" class="mt-1 flex items-center gap-1 text-xs text-dimmed">
                  <span v-for="time in timesOf(recipe)" :key="time.key" class="flex h-5 min-w-19 items-center justify-center gap-1 whitespace-nowrap rounded-sm px-1 ring ring-inset ring-default" :title="time.label">
                    <UIcon :name="time.icon" class="size-3.5 shrink-0" aria-hidden="true" />
                    <span class="sr-only">{{ time.label }}</span>
                    <span><span class="font-semibold tabular-nums text-muted">{{ time.minutes }}</span> min</span>
                  </span>
                </p>
              </div>
              <!--
                À hauteur du menu : les grammes d'une base, ou le total des parts quand il ne fait pas un nombre entier de
                recettes (ex. 3 parts d'une recette de 4 ; détail en infobulle). Sinon, les parts de chaque jour suffisent.
              -->
              <p v-if="recipe.base" class="shrink-0 text-sm font-semibold tabular-nums text-highlighted">
                {{ formatBaseGrams(recipe.base.grams) }}
              </p>
              <p v-else-if="gapOf(recipe)" class="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums text-warning" :title="gapLabel(recipe)">
                <span aria-hidden="true">x {{ formatNumber(recipe.parts) }}</span>
                <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0" aria-hidden="true" />
                <span class="sr-only">{{ formatParts(recipe.parts) }}, {{ gapLabel(recipe) }}</span>
              </p>
            </button>
            <UDropdownMenu :items="actionItems(recipe)" :content="{ align: 'end' }">
              <UButton
                icon="i-lucide-ellipsis-vertical"
                color="neutral"
                variant="ghost"
                class="me-1.5 shrink-0"
                :class="needsOverdueRoom(recipe) && 'mb-2'"
                :aria-label="`Actions pour ${recipe.title}`"
              />
            </UDropdownMenu>
            <!-- Prévue hier et pas cochée, comme un plat oublié au congélateur dans « Décongeler ». Sous le menu, sur la
                 ligne des durées, sinon dans la marge basse : ni le nom ni les jours n'y perdent de place. -->
            <p v-if="isOverdue(recipe)" class="pointer-events-none absolute end-4 text-xs text-warning" :class="needsOverdueRoom(recipe) ? 'bottom-1.5' : 'bottom-4.5'">
              Cuisiné hier ?
            </p>
          </li>
        </TransitionGroup>
        <!-- Plus rien à cuisiner : « Tout est cuisiné » prend la place de « Déjà cuisiné » et déplie la même liste. -->
        <button
          v-if="section.key === 'pending' && done.length"
          type="button"
          class="flex w-full cursor-pointer items-center gap-2 px-4 text-start transition-colors hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          :class="pending.length ? 'border-t border-default py-2.5 text-xs text-muted' : 'py-4 text-sm font-medium text-primary'"
          :aria-expanded="doneOpen"
          :aria-controls="doneOpen ? doneListId : undefined"
          @click="doneOpen = !doneOpen"
        >
          <span v-if="pending.length" class="flex-1">Déjà cuisiné <span class="tabular-nums">({{ done.length }})</span></span>
          <template v-else>
            <UIcon name="i-lucide-check" class="size-4 shrink-0" aria-hidden="true" />
            <span class="flex-1">Tout est cuisiné</span>
          </template>
          <UIcon
            name="i-lucide-chevron-down"
            class="size-4 shrink-0 text-muted transition-transform duration-200 motion-reduce:transition-none"
            :class="doneOpen && 'rotate-180'"
          />
        </button>
      </template>
    </template>
  </div>
</template>

<style scoped>
.cooked-leave-active {
  transition: opacity 220ms ease, transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
}

.cooked-leave-to {
  opacity: 0;
  transform: translateX(16px);
}

.cooked-enter-active {
  transition: opacity 200ms ease;
}

.cooked-enter-from {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .cooked-leave-active,
  .cooked-enter-active {
    transition: none;
  }
}
</style>
