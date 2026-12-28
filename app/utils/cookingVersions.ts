import type { Ingredient } from '~/types/ingredient'
import type { MealBaseAdjustment } from '~/types/meal'
import type { Recipe } from '~/types/recipe'
import { GRAMS_EPSILON } from './baseStock'
import { baseAdjustmentLabel, baseGrams, plannedBases } from './mealBaseAdjustments'
import type { RecipeMeal } from './recipesToCook'

/** Une version d'une fournée : les repas qui prennent la recette avec les mêmes bases. */
export interface CookingVersion {
  /** Bases de cette version ; stable d'un calcul à l'autre. */
  key: string
  /** Mêmes bases que la recette (leurs quantités peuvent différer). */
  isOriginal: boolean
  meals: RecipeMeal[]
  parts: number
  /** Bases mangées autrement que prévu, cumulées pour toutes les parts de la version ; vide si tout est comme prévu. */
  baseAdjustments: MealBaseAdjustment[]
  /** Ce qui change par rapport à la recette. Ex : « Pesto 55 g ». */
  label?: string
}

/** Grammes prévus de chaque base pour `parts` parts ; `null` si le poids d'une portion est inconnu. */
const plannedGrams = (recipe: Recipe, parts: number, ingredientsById: Map<string, Ingredient>) =>
  new Map(plannedBases(recipe, parts).map(({ recipeId, lines }) => [
    recipeId,
    lines.reduce<number | null>((total, line) => {
      const grams = baseGrams(recipeId, line.unit, line.quantity, ingredientsById)
      return total == null || grams == null ? null : total + grams
    }, 0),
  ]))

/** Bases que mange un repas : celles de la recette, moins les retirées, plus les ajoutées. */
function mealBaseIds(recipe: Recipe, meal: RecipeMeal, ingredientsById: Map<string, Ingredient>): Set<string> {
  const ids = new Set(plannedBases(recipe, meal.value).map(p => p.recipeId))
  for (const { recipeId, unit, quantity } of meal.baseAdjustments ?? []) {
    const grams = baseGrams(recipeId, unit, quantity, ingredientsById) ?? quantity
    if (grams < GRAMS_EPSILON) ids.delete(recipeId)
    else ids.add(recipeId)
  }
  return ids
}

/** Ajustements cumulés des repas d'une version, en grammes ; ceux d'un repas seul restent tels que saisis. */
function mergedAdjustments(recipe: Recipe, meals: RecipeMeal[], parts: number, ingredientsById: Map<string, Ingredient>): MealBaseAdjustment[] {
  if (meals.length === 1) return meals[0]!.baseAdjustments ?? []
  const touched = new Set(meals.flatMap(meal => (meal.baseAdjustments ?? []).map(a => a.recipeId)))
  const planned = plannedGrams(recipe, parts, ingredientsById)
  const result: MealBaseAdjustment[] = []
  for (const baseId of touched) {
    let total: number | null = 0
    for (const meal of meals) {
      const adjusted = meal.baseAdjustments?.find(a => a.recipeId === baseId)
      const mealPlanned = plannedGrams(recipe, meal.value, ingredientsById)
      const grams: number | null = adjusted
        ? baseGrams(baseId, adjusted.unit, adjusted.quantity, ingredientsById)
        : mealPlanned.has(baseId) ? mealPlanned.get(baseId)! : 0
      total = total == null || grams == null ? null : total + grams
    }
    const plannedTotal = planned.get(baseId)
    if (total == null || plannedTotal === null) continue
    if (Math.abs(total - (plannedTotal ?? 0)) < GRAMS_EPSILON) continue
    result.push({ recipeId: baseId, quantity: total })
  }
  return result
}

/**
 * Versions à cuisiner d'une fournée : une par ensemble de bases différent, celle de la recette en premier, puis dans
 * l'ordre des repas. Une base seulement plus ou moins dosée ne fait pas une autre version : ses quantités se cumulent.
 */
export function cookingVersions(recipe: Recipe, meals: RecipeMeal[], ingredientsById: Map<string, Ingredient>): CookingVersion[] {
  const keyOf = (ids: Iterable<string>) => [...ids].sort().join('+')
  const originalKey = keyOf(plannedBases(recipe, 1).map(p => p.recipeId))
  const byKey = new Map<string, RecipeMeal[]>()
  for (const meal of meals) {
    const key = keyOf(mealBaseIds(recipe, meal, ingredientsById))
    byKey.set(key, [...(byKey.get(key) ?? []), meal])
  }
  return [...byKey].map(([key, versionMeals]): CookingVersion => {
    const parts = versionMeals.reduce((total, meal) => total + meal.value, 0)
    const baseAdjustments = mergedAdjustments(recipe, versionMeals, parts, ingredientsById)
    const label = baseAdjustmentLabel(recipe, parts, baseAdjustments, ingredientsById)
    return { key, isOriginal: key === originalKey, meals: versionMeals, parts, baseAdjustments, ...(label ? { label } : {}) }
  }).sort((a, b) => Number(b.isOriginal) - Number(a.isOriginal))
}

/** Ajustements valables pour `extraParts` parts de plus, prises comme dans la recette : leurs bases prévues s'y ajoutent. */
export function withPlannedBases(
  recipe: Recipe,
  extraParts: number,
  adjustments: MealBaseAdjustment[],
  ingredientsById: Map<string, Ingredient>
): MealBaseAdjustment[] {
  const planned = plannedGrams(recipe, extraParts, ingredientsById)
  return adjustments.map((adjustment) => {
    const extra = planned.get(adjustment.recipeId)
    const grams = baseGrams(adjustment.recipeId, adjustment.unit, adjustment.quantity, ingredientsById)
    return extra && grams != null ? { recipeId: adjustment.recipeId, quantity: grams + extra } : adjustment
  })
}
