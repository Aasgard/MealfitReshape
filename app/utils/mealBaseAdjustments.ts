import type { DocumentReference } from 'firebase/firestore'
import type { Ingredient } from '~/types/ingredient'
import type { MealBaseAdjustment } from '~/types/meal'
import type { Recipe } from '~/types/recipe'
import { gramsForUnit, type IngredientMacros } from './ingredientNutrition'
import { macrosForRecipeLine } from './recipeNutrition'
import { roundKitchenGrams } from './ingredientSwap'
import { baseKey, lineBaseId } from './recipeLineSource'

const ZERO: IngredientMacros = { calories: 0, protein: 0, carbohydrates: 0, fat: 0 }

/** Ce que `parts` parts d'une recette prévoient d'une base : ses lignes (souvent une seule), à l'échelle des parts. */
export interface PlannedBase {
  recipeId: string
  lines: { unit?: string; quantity: number }[]
}

/** Bases directement présentes dans la recette, dans l'ordre des lignes, avec leur quantité pour `parts` parts. */
export function plannedBases(recipe: Recipe, parts: number): PlannedBase[] {
  const persons = recipe.persons && recipe.persons > 0 ? recipe.persons : 1
  const factor = parts / persons
  const byId = new Map<string, PlannedBase>()
  for (const line of recipe.ingredients ?? []) {
    const id = lineBaseId(line)
    if (!id) continue
    const planned = byId.get(id) ?? { recipeId: id, lines: [] }
    planned.lines.push({ ...(line.unit ? { unit: line.unit } : {}), quantity: line.quantity * factor })
    byId.set(id, planned)
  }
  return [...byId.values()]
}

/** Grammes d'une quantité de base (`unit` absent = déjà en grammes) ; `null` si la portion n'existe plus. */
export function baseGrams(baseId: string, unit: string | undefined, quantity: number, ingredientsById: Map<string, Ingredient>): number | null {
  if (!unit) return quantity
  const base = ingredientsById.get(baseKey(baseId))
  const unitGrams = base ? gramsForUnit(base, unit) : null
  return unitGrams == null ? null : unitGrams * quantity
}

const baseMacros = (baseId: string, unit: string | undefined, quantity: number, ingredientsById: Map<string, Ingredient>) =>
  quantity > 0
    ? macrosForRecipeLine({ recipeRef: { id: baseId } as DocumentReference, quantity, ...(unit ? { unit } : {}) }, ingredientsById) ?? ZERO
    : ZERO

const add = (a: IngredientMacros, b: IngredientMacros, sign = 1): IngredientMacros => ({
  calories: a.calories + sign * b.calories,
  protein: a.protein + sign * b.protein,
  carbohydrates: a.carbohydrates + sign * b.carbohydrates,
  fat: a.fat + sign * b.fat,
  ...(a.calcium != null || b.calcium != null ? { calcium: (a.calcium ?? 0) + sign * (b.calcium ?? 0) } : {}),
})

/**
 * Macros à ajouter (ou retirer) à celles de la recette : pour chaque base ajustée, ce qui a été mangé moins ce que la
 * recette prévoyait pour ces parts (rien pour une base ajoutée au repas).
 */
export function baseAdjustmentDelta(
  recipe: Recipe,
  parts: number,
  adjustments: MealBaseAdjustment[] | undefined,
  ingredientsById: Map<string, Ingredient>
): IngredientMacros {
  if (!adjustments?.length) return ZERO
  const planned = new Map(plannedBases(recipe, parts).map(p => [p.recipeId, p]))
  let delta = ZERO
  for (const adjustment of adjustments) {
    delta = add(delta, baseMacros(adjustment.recipeId, adjustment.unit, adjustment.quantity, ingredientsById))
    for (const line of planned.get(adjustment.recipeId)?.lines ?? []) {
      delta = add(delta, baseMacros(adjustment.recipeId, line.unit, line.quantity, ingredientsById), -1)
    }
  }
  return delta
}

/**
 * Ajustements d'un repas une fois des bases remplacées par d'autres. `lines` : les bases du repas après remplacement,
 * en grammes pour ses `parts` parts ; `touched` : celles que les remplacements concernent, des deux côtés. Une base de
 * la recette qui n'est plus mangée s'enregistre à 0 g ; une base revenue à la quantité prévue n'est plus un ajustement.
 * Les autres ajustements restent tels quels. `null` si le poids d'une base concernée est inconnu.
 */
export function adjustmentsAfterBaseSwaps(
  recipe: Recipe,
  parts: number,
  current: MealBaseAdjustment[],
  lines: { baseId: string, grams: number | null }[],
  touched: Set<string>,
  ingredientsById: Map<string, Ingredient>
): MealBaseAdjustment[] | null {
  const planned = new Map(plannedBases(recipe, parts).map(p => [p.recipeId, p]))
  const result = current.filter(a => !touched.has(a.recipeId))
  for (const baseId of touched) {
    let grams = 0
    for (const line of lines) {
      if (line.baseId !== baseId) continue
      if (line.grams == null) return null
      grams += line.grams
    }
    const quantity = Math.round(grams)
    const plannedLines = planned.get(baseId)?.lines
    if (!plannedLines) {
      if (quantity > 0) result.push({ recipeId: baseId, quantity })
      continue
    }
    const plannedGrams = plannedLines.reduce((total, line) => total + (baseGrams(baseId, line.unit, line.quantity, ingredientsById) ?? NaN), 0)
    // Un poids remplacé est arrondi comme en cuisine : la quantité prévue, arrondie de même, est la même quantité.
    if (quantity > 0 && (Math.abs(grams - plannedGrams) < 0.5 || quantity === roundKitchenGrams(plannedGrams))) continue
    result.push({ recipeId: baseId, quantity })
  }
  return result
}

const formatGrams = (grams: number) => `${Math.round(grams).toLocaleString('fr-FR')} g`

/** Écart d'une base, lisible sur la carte du repas : « Mayonnaise +20 g », « Pickles −10 g », « Pesto 15 g » (ajoutée, ou à la place d'une autre), « Sans Pickles ». */
export function baseAdjustmentLabel(
  recipe: Recipe,
  parts: number,
  adjustments: MealBaseAdjustment[] | undefined,
  ingredientsById: Map<string, Ingredient>
): string | undefined {
  if (!adjustments?.length) return undefined
  const planned = new Map(plannedBases(recipe, parts).map(p => [p.recipeId, p]))
  const labels: string[] = []
  const added: string[] = []
  const removed: string[] = []
  for (const adjustment of adjustments) {
    const title = ingredientsById.get(baseKey(adjustment.recipeId))?.label ?? 'Base introuvable'
    const eaten = baseGrams(adjustment.recipeId, adjustment.unit, adjustment.quantity, ingredientsById)
    const lines = planned.get(adjustment.recipeId)?.lines ?? []
    const plannedGrams = lines.reduce<number | null>((total, line) => {
      const grams = baseGrams(adjustment.recipeId, line.unit, line.quantity, ingredientsById)
      return total == null || grams == null ? null : total + grams
    }, 0)
    if (eaten == null || plannedGrams == null) {
      labels.push(`${title} ajustée`)
      continue
    }
    if (!lines.length) {
      added.push(`${title} ${formatGrams(eaten)}`)
      continue
    }
    const diff = eaten - plannedGrams
    if (Math.abs(diff) < 0.5) continue
    if (eaten < 0.5) {
      removed.push(title)
      continue
    }
    labels.push(`${title} ${diff > 0 ? '+' : '−'}${formatGrams(Math.abs(diff))}`)
  }
  // Une base remplacée par une autre : seule la nouvelle est nommée. « Sans … » reste pour une base retirée sans remplaçante.
  if (removed.length > added.length) labels.push(...removed.map(title => `Sans ${title}`))
  labels.push(...added)
  return labels.length ? labels.join(' · ') : undefined
}
