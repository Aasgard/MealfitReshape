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

/** « Pas cuisinée hier ? » : seulement tant qu'elle n'est pas cochée. */
const isOverdue = (recipe: TodayCookingRecipe) => !!recipe.isLate && !recipe.isCooked
const cookedLabel = (recipe: TodayCookingRecipe) => recipe.base ? 'Préparée' : 'Cuisinée'

/** Écart de la fournée, toutes versions comprises, à des recettes entières ; `null` quand le compte est rond. */
const gapOf = (recipe: TodayCookingRecipe) =>
  recipe.base || recipe.isExtraVersion ? null : wholeRecipeGap(recipe.batchParts ?? recipe.parts, recipe.persons)
const hasSeveralVersions = (recipe: TodayCookingRecipe) => Math.abs((recipe.batchParts ?? recipe.parts) - recipe.parts) > 1e-6
</script>

<template>
  <div class="overflow-hidden rounded-xl border border-default bg-default">
    <p v-if="!recipes.length" class="p-4 text-sm text-muted">
      Aucune recette à cuisiner {{ isToday ? "aujourd'hui" : 'ce jour-là' }}.
    </p>

    <template v-else>
      <p v-if="!pending.length" class="flex items-center gap-2 p-4 text-sm font-medium text-primary">
        <UIcon name="i-lucide-check" class="size-4 shrink-0" aria-hidden="true" />
        Tout est cuisiné
      </p>
      <template v-for="section in sections" :key="section.key">
        <TransitionGroup
          :id="section.key === 'done' ? doneListId : undefined"
          tag="ul"
          name="cooked"
          class="divide-y divide-default"
          :class="section.key === 'done' && 'border-t border-default'"
        >
          <!-- Le bouton du stock est à côté de la zone cliquable, pas dedans : un <button> ne peut pas en contenir un autre. -->
          <li v-for="recipe in section.recipes" :key="`${recipe.cookDay}|${recipe.recipeId}|${recipe.base ? 'base' : recipe.version?.key ?? ''}`" class="flex items-center">
            <button
              type="button"
              class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-4 pe-2 text-start transition-colors hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              :class="recipe.isCooked && 'opacity-60'"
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
                <!--
                  Un bloc insécable par jour : un retour à la ligne commence toujours par un jour.
                  Chaque bloc porte son « · » devant lui ; la marge négative pousse celui d'un début de ligne hors du cadre, qui le masque.
                  Le surplus pour le stock ferme la ligne, comme un récipient de plus.
                -->
                <!-- Base à préparer : les plats qui l'attendent, faute d'assez en stock. -->
                <span v-if="recipe.base" class="mt-0.5 block truncate text-xs text-dimmed">
                  Base pour {{ recipe.base.for.join(', ') }}
                </span>
                <span v-else class="mt-0.5 block overflow-hidden text-xs text-dimmed">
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
              <!-- Prévue hier et pas cochée, comme un plat oublié au congélateur dans « Décongeler ». -->
              <div v-if="isOverdue(recipe)" class="flex shrink-0 flex-col items-end text-warning">
                <p class="flex items-center gap-1 text-sm font-semibold tabular-nums">
                  <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ recipe.base ? formatBaseGrams(recipe.base.grams) : formatParts(recipe.parts) }}
                </p>
                <p class="text-xs">
                  Pas faite hier ?
                </p>
              </div>
              <p v-else-if="recipe.base" class="shrink-0 text-sm font-semibold tabular-nums text-highlighted">
                {{ formatBaseGrams(recipe.base.grams) }}
              </p>
              <!-- Alerte condensée : les parts ne font pas un nombre entier de recettes (ex. 3 parts d'une recette de 4). -->
              <div v-else-if="gapOf(recipe)" class="flex shrink-0 flex-col items-end text-warning" :title="hasSeveralVersions(recipe) ? `${formatParts(recipe.batchParts!)} toutes versions comprises ; la recette fait ${formatParts(recipe.persons!)}` : `La recette fait ${formatParts(recipe.persons!)}`">
                <p class="flex items-center gap-1 text-sm font-semibold tabular-nums">
                  <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0" aria-hidden="true" />
                  {{ formatParts(recipe.parts) }}
                </p>
                <p class="text-xs tabular-nums">
                  {{ formatNumber(gapOf(recipe)!.recipes) }} recette{{ gapOf(recipe)!.recipes >= 2 ? 's' : '' }}{{ hasSeveralVersions(recipe) ? ' en tout' : '' }}<span class="sr-only"> de {{ formatParts(recipe.persons!) }} : pas un nombre entier</span>
                </p>
              </div>
              <p v-else class="shrink-0 text-sm font-semibold tabular-nums text-highlighted">
                {{ formatParts(recipe.parts) }}
              </p>
            </button>
            <!-- Une base se range au stock depuis sa fiche, en grammes : pas de surplus en parts. Un seul bouton par fournée, tant qu'elle est à faire. -->
            <span v-if="recipe.base || recipe.isExtraVersion || recipe.isCooked" class="size-8 shrink-0" aria-hidden="true" />
            <UTooltip v-else :text="recipe.surplus ? 'Modifier le surplus pour le stock' : 'En faire plus pour le stock'">
              <UButton
                :icon="recipe.surplus ? 'i-lucide-archive' : 'i-lucide-package-plus'"
                :color="recipe.surplus ? 'primary' : 'neutral'"
                variant="ghost"
                class="shrink-0"
                :class="!recipe.surplus && 'text-dimmed'"
                :aria-label="recipe.surplus
                  ? `Modifier le surplus de ${recipe.title} pour le stock (${formatParts(recipe.surplus.parts)})`
                  : `En faire plus pour le stock : ${recipe.title}`"
                @click="emit('surplus', recipe)"
              />
            </UTooltip>
            <UTooltip :text="recipe.isCooked ? `${cookedLabel(recipe)} : appuyer pour annuler` : `Marquer comme ${cookedLabel(recipe).toLowerCase()}`">
              <UButton
                :icon="recipe.isCooked ? 'i-lucide-circle-check-big' : 'i-lucide-circle'"
                :color="recipe.isCooked ? 'primary' : isOverdue(recipe) ? 'warning' : 'neutral'"
                variant="ghost"
                class="me-2 shrink-0"
                :aria-pressed="recipe.isCooked"
                :aria-label="`${cookedLabel(recipe)} : ${recipe.title}`"
                @click="emit('cooked', recipe)"
              />
            </UTooltip>
          </li>
        </TransitionGroup>
        <button
          v-if="section.key === 'pending' && done.length"
          type="button"
          class="flex w-full cursor-pointer items-center gap-2 border-t border-default px-4 py-2.5 text-start text-xs text-muted transition-colors hover:bg-elevated/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          :aria-expanded="doneOpen"
          :aria-controls="doneOpen ? doneListId : undefined"
          @click="doneOpen = !doneOpen"
        >
          <span class="flex-1">Déjà cuisiné <span class="tabular-nums">({{ done.length }})</span></span>
          <UIcon
            name="i-lucide-chevron-down"
            class="size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none"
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
