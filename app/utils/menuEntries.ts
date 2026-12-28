import { differenceInCalendarDays, parseISO } from 'date-fns'
import type { Ingredient } from '~/types/ingredient'
import type { Meal, MealBaseAdjustment, MealSource, MealType, ScannedProduct, StockMealSource } from '~/types/meal'
import type { MenuEntry, MenuMealTypeRow, MenuMemberRow, MenuWeekEntries, MenuWeekMacroBalance } from '~/types/menu'
import type { Recipe } from '~/types/recipe'
import { ingredientUnit, macrosForQuantity, scaleMacros, type IngredientMacros } from './ingredientNutrition'
import { dayKeyOf, DAYS_PER_WEEK } from './menuWeek'
import { formatParts, PARTS_EPSILON } from './preparedDishes'
import { macrosForRecipe } from './recipeNutrition'
import { baseYield } from './recipeBases'
import { mealBaseId } from './recipeLineSource'
import { baseAdjustmentDelta, baseAdjustmentLabel } from './mealBaseAdjustments'
import { mealDay } from './shoppingList'

/** Ligne "Hors plan" du calendrier : repas hors objectif, comptés comme dérapages. */
export const EXTRA_MEAL_KEY: MealType = 'EXCESS'

/** Ligne "Non compté" du calendrier : repas exclus des totaux (kcal, macros, dérapages) du bas de page. */
export const UNCOUNTED_MEAL_KEY: MealType = 'NOTCOUNT'

/** Lignes du calendrier, dans leur ordre d'affichage. */
export const MENU_MEAL_TYPES: MenuMealTypeRow[] = [
  { key: 'BREAKFAST', label: 'Petit déj', icon: 'i-lucide-sunrise' },
  { key: 'LUNCH', label: 'Déjeuner', icon: 'i-lucide-sun' },
  { key: 'DINER', label: 'Diner', icon: 'i-lucide-sunset' },
  { key: 'SNACK', label: 'Collation', icon: 'i-lucide-cookie' },
  { key: EXTRA_MEAL_KEY, label: 'En plus', avgLabel: 'Hors plan', icon: 'i-lucide-candy-off' },
  { key: UNCOUNTED_MEAL_KEY, label: 'Non compté', avgLabel: 'Hors totaux', icon: 'i-lucide-save-off' },
]

/** Lignes qui doivent être remplies pour qu'un jour compte dans les moyennes de la semaine. */
const COMPLETE_DAY_MEALS: MealType[] = ['LUNCH', 'DINER']

/** Un jour est complet quand son déjeuner et son dîner contiennent chacun au moins un élément. */
export const isCompleteDay = (entries: Record<string, MenuEntry[]> | undefined) =>
  COMPLETE_DAY_MEALS.every(mealType => !!entries?.[mealType]?.length)

export interface MenuWeekSummary {
  /** Jours complets (voir `isCompleteDay`) : seuls comptés dans les moyennes. */
  completeDays: number
  /** Moyennes par jour complet, "En plus" compris, "Non compté" exclu (voir `summarizeDay`). */
  averageKcal: number
  averageExtraKcal: number
  macros: MenuWeekMacroBalance
}

/**
 * Moyennes par jour de la semaine (`dayKeys`) : un jour incomplet est retiré du total comme du nombre de jours, pour
 * qu'une semaine en cours de planification ne fasse pas baisser la moyenne.
 */
export function summarizeMenuWeek(entries: MenuWeekEntries, dayKeys: string[]): MenuWeekSummary {
  const days = dayKeys.map(key => entries[key]).filter(isCompleteDay).map(day => summarizeDay(day!))
  const perDay = (pick: (day: DaySummary) => number) =>
    days.length ? Math.round(days.reduce((total, day) => total + pick(day), 0) / days.length) : 0

  return {
    completeDays: days.length,
    averageKcal: perDay(day => day.kcal),
    averageExtraKcal: perDay(day => day.extraKcal),
    macros: {
      protein: perDay(day => day.macros.protein),
      carbohydrates: perDay(day => day.macros.carbohydrates),
      fat: perDay(day => day.macros.fat),
      calcium: perDay(day => day.macros.calcium ?? 0),
    },
  }
}

/** Repas prêt à être placé dans une case : un `MenuEntry` dont l'identifiant est attribué à l'insertion. */
export type MenuEntryDraft = Omit<MenuEntry, 'id'>

/** Un repas d'une recette peut partir au stock ; pas un plat qui en vient déjà, ni une base mangée seule (comptée en grammes). */
export const canSendToStock = (entry: Pick<MenuEntry, 'recipeId' | 'storage' | 'isBase'>) =>
  !!entry.recipeId && !entry.storage && !entry.isBase

const formatQuantity = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })

function draftFromMacros(label: string, macros: IngredientMacros, extra: Partial<MenuEntryDraft> = {}): MenuEntryDraft {
  return {
    ...extra,
    label,
    kcal: Math.round(macros.calories),
    carbohydrates: Math.round(macros.carbohydrates),
    protein: Math.round(macros.protein),
    fat: Math.round(macros.fat),
    ...(macros.calcium != null ? { calcium: Math.round(macros.calcium) } : {}),
  }
}

/**
 * Repas pour `parts` parts d'une recette (une part = `persons` de la recette). Les bases mangées autrement que prévu
 * (`baseAdjustments`) corrigent les macros de leur écart.
 */
export function buildRecipeDraft(
  recipe: Recipe,
  parts: number,
  ingredientsById: Map<string, Ingredient>,
  baseAdjustments?: MealBaseAdjustment[]
): MenuEntryDraft {
  // macrosForRecipe divise le total par `persons` : passer persons / parts donne total * parts / persons, sans double arrondi.
  const recipeMacros = macrosForRecipe(recipe.ingredients, ingredientsById, (recipe.persons ?? 1) / parts)
  const delta = baseAdjustmentDelta(recipe, parts, baseAdjustments, ingredientsById)
  const macros = {
    calories: Math.max(0, recipeMacros.calories + delta.calories),
    protein: Math.max(0, recipeMacros.protein + delta.protein),
    carbohydrates: Math.max(0, recipeMacros.carbohydrates + delta.carbohydrates),
    fat: Math.max(0, recipeMacros.fat + delta.fat),
    ...(recipeMacros.calcium != null || delta.calcium != null
      ? { calcium: Math.max(0, (recipeMacros.calcium ?? 0) + (delta.calcium ?? 0)) }
      : {}),
  }
  const quantityLabel = `${formatQuantity(parts)} part${parts > 1 ? 's' : ''}`
  const adjustmentLabel = baseAdjustmentLabel(recipe, parts, baseAdjustments, ingredientsById)
  return draftFromMacros(recipe.title, macros, {
    recipeId: recipe.id,
    parts,
    recipeParts: recipe.persons ?? 1,
    quantityLabel,
    ...(adjustmentLabel ? { baseAdjustmentLabel: adjustmentLabel } : {}),
    ...(baseAdjustments?.length ? { baseAdjustments } : {}),
  })
}

/**
 * Repas pour `quantity` grammes d'un ingrédient (`unitId` `null`) ou `quantity` fois l'une de ses unités ; `null` si non
 * calculable. Une base mangée seule (son ingrédient virtuel) ouvre sa recette, et reste affichée sans valeurs connues.
 */
export function buildIngredientDraft(ingredient: Ingredient, unitId: string | null, quantity: number): MenuEntryDraft | null {
  const base = ingredient.baseRecipe
  const macros = macrosForQuantity(ingredient, unitId, quantity)
    ?? (base ? { calories: 0, protein: 0, carbohydrates: 0, fat: 0 } : null)
  if (!macros) return null

  const unit = unitId == null ? undefined : ingredientUnit(ingredient, unitId)
  // « 200 ml » plutôt que « 200 × ml » pour une mesure simple de 1 ml.
  const quantityLabel = !unit
    ? `${formatQuantity(quantity)} g`
    : unit.label.trim().toLowerCase() === 'ml' && unit.value === 1
      ? `${formatQuantity(quantity)} ml`
      : `${formatQuantity(quantity)} × ${unit.label}`
  if (base) {
    const yieldGrams = baseYield(base)
    return draftFromMacros(ingredient.label, macros, {
      recipeId: base.id,
      isBase: true,
      quantityLabel,
      // Fournées, pour que la fiche s'ouvre sur les grammes du repas.
      ...(yieldGrams && unitId == null ? { parts: quantity / yieldGrams } : {}),
    })
  }
  return draftFromMacros(ingredient.label, macros, { ingredientId: ingredient.id, quantityLabel })
}

/** Repas saisi à la main : un libellé et des macros brutes ; issu d'un produit scanné, il affiche la quantité mangée. */
export function buildManualDraft(label: string, macros: IngredientMacros, product?: Pick<ScannedProduct, 'quantity' | 'unit'>): MenuEntryDraft {
  return draftFromMacros(label, macros, product ? { quantityLabel: `${formatQuantity(product.quantity)} ${product.unit}` } : {})
}

/** Repas pour `parts` parts d'un plat du stock, aux macros figées à son entrée au stock. */
export function buildStockDraft(
  dish: Pick<StockMealSource, 'label' | 'perPart' | 'storage' | 'recipeId' | 'comment'>,
  parts: number
): MenuEntryDraft {
  return draftFromMacros(dish.label, scaleMacros(dish.perPart, parts), {
    parts,
    quantityLabel: formatParts(parts),
    storage: dish.storage,
    ...(dish.recipeId ? { recipeId: dish.recipeId } : {}),
    ...(dish.comment ? { comment: dish.comment } : {}),
  })
}

/** Ce qui a été mangé, sans le contexte du repas : de quoi en créer un autre exemplaire (copier / coller). */
export function mealSourceOf(meal: Meal): MealSource {
  switch (meal.category) {
    case 'STOCK':
      return {
        category: 'STOCK',
        dishId: meal.dishId,
        value: meal.value,
        label: meal.label,
        perPart: meal.perPart,
        storage: meal.storage,
        ...(meal.thawedOn ? { thawedOn: meal.thawedOn } : {}),
        ...(meal.recipeId ? { recipeId: meal.recipeId } : {}),
        ...(meal.comment ? { comment: meal.comment } : {}),
      }
    case 'RECIPE':
      return {
        category: 'RECIPE',
        recipeId: meal.recipeId,
        value: meal.value,
        ...(meal.baseAdjustments?.length ? { baseAdjustments: meal.baseAdjustments } : {}),
      }
    case 'INGREDIENT':
      return { category: 'INGREDIENT', ingredientId: meal.ingredientId, unitId: meal.unitId ?? null, quantity: meal.quantity }
    case 'RAW':
      return {
        category: 'RAW',
        label: meal.label,
        calories: meal.calories,
        protein: meal.protein,
        fat: meal.fat,
        carbohydrates: meal.carbohydrates,
        ...(meal.calcium != null ? { calcium: meal.calcium } : {}),
        ...(meal.product ? { product: meal.product } : {}),
      }
  }
}

/** `null` si la recette ou l'aliment référencé n'existe plus (ou si ses macros ne sont plus calculables). */
function draftFromMeal(meal: Meal, recipesById: Map<string, Recipe>, ingredientsById: Map<string, Ingredient>): MenuEntryDraft | null {
  switch (meal.category) {
    case 'RECIPE': {
      const recipe = recipesById.get(meal.recipeId)
      return recipe ? buildRecipeDraft(recipe, meal.value, ingredientsById, meal.baseAdjustments) : null
    }
    case 'INGREDIENT': {
      const ingredient = ingredientsById.get(meal.ingredientId)
      return ingredient ? buildIngredientDraft(ingredient, meal.unitId ?? null, meal.quantity) : null
    }
    case 'RAW':
      return buildManualDraft(meal.label, meal, meal.product)
    case 'STOCK':
      return buildStockDraft(meal, meal.value)
  }
}

/**
 * Carte du calendrier pour un repas enregistré ; une recette ou un aliment supprimé depuis s'affiche "introuvable" (0 kcal) plutôt que de disparaître.
 * Un repas de `distributedMealIds` (voir `distributedRecipeMealIds`) n'affiche pas les parts de sa recette.
 */
export function entryFromMeal(
  meal: Meal,
  recipesById: Map<string, Recipe>,
  ingredientsById: Map<string, Ingredient>,
  distributedMealIds?: ReadonlySet<string>
): MenuEntry {
  const draft = draftFromMeal(meal, recipesById, ingredientsById)
  if (draft) {
    if (distributedMealIds?.has(meal.id)) delete draft.recipeParts
    return { ...draft, id: meal.id }
  }

  return {
    id: meal.id,
    label: meal.category === 'RECIPE' || mealBaseId(meal) ? 'Recette introuvable' : 'Aliment introuvable',
    kcal: 0,
    carbohydrates: 0,
    protein: 0,
    fat: 0,
  }
}

/** Position du jour d'un repas dans la semaine commençant à `weekStart` (0 = lundi) ; hors de 0-6 s'il tombe une autre semaine. */
const dayIndexOf = (meal: Meal, weekStart: Date) => differenceInCalendarDays(meal.date.toDate(), weekStart)

const byCreation = (a: Meal, b: Meal) => (a.createdAt?.toMillis() ?? 0) - (b.createdAt?.toMillis() ?? 0)

/** Repas de la semaine commençant à `weekStart`, dans leur ordre d'ajout. */
export function mealsOfWeek(meals: Meal[], weekStart: Date): Meal[] {
  return meals
    .filter((meal) => {
      const index = dayIndexOf(meal, weekStart)
      return index >= 0 && index < DAYS_PER_WEEK
    })
    .sort(byCreation)
}

/** Repas d'un jour (jour calendaire, heure locale), dans leur ordre d'ajout. */
export function mealsOfDay(meals: Meal[], day: Date): Meal[] {
  return meals
    .filter(meal => differenceInCalendarDays(meal.date.toDate(), day) === 0)
    .sort(byCreation)
}

/** Repas d'un jour rangés par ligne du calendrier (`BREAKFAST`, `LUNCH`...), prêts pour l'affichage. */
export function buildDayEntries(
  meals: Meal[],
  day: Date,
  recipesById: Map<string, Recipe>,
  ingredientsById: Map<string, Ingredient>
): Record<string, MenuEntry[]> {
  const entries: Record<string, MenuEntry[]> = {}
  for (const meal of mealsOfDay(meals, day)) {
    (entries[meal.mealType] ??= []).push(entryFromMeal(meal, recipesById, ingredientsById))
  }
  return entries
}

export type DaySummary = {
  /** Kcal du jour, "En plus" compris, "Non compté" exclu. */
  kcal: number
  /** Part "En plus" de ces kcal. */
  extraKcal: number
  /** Macros du jour (grammes arrondis), "Non compté" exclu. */
  macros: MenuWeekMacroBalance
}

/** Totaux d'une journée : "Non compté" exclu, "En plus" compris (et détaillé à part). */
export function summarizeDay(entries: Record<string, MenuEntry[]>): DaySummary {
  const summary: DaySummary = { kcal: 0, extraKcal: 0, macros: { carbohydrates: 0, protein: 0, fat: 0, calcium: 0 } }
  for (const [mealKey, list] of Object.entries(entries)) {
    if (mealKey === UNCOUNTED_MEAL_KEY) continue

    for (const entry of list) {
      summary.kcal += entry.kcal
      summary.macros.carbohydrates += entry.carbohydrates
      summary.macros.protein += entry.protein
      summary.macros.fat += entry.fat
      // Un repas sans calcium connu n'y ajoute rien, sans le signaler (seuls les aliments renseignés comptent).
      summary.macros.calcium = (summary.macros.calcium ?? 0) + (entry.calcium ?? 0)
      if (mealKey === EXTRA_MEAL_KEY) summary.extraKcal += entry.kcal
    }
  }
  return summary
}

/** Repas rangés par jour (`yyyy-MM-dd`, voir `dayKeyOf`) puis par ligne du calendrier, dans leur ordre d'ajout. */
export function buildEntriesByDay(
  meals: Meal[],
  recipesById: Map<string, Recipe>,
  ingredientsById: Map<string, Ingredient>,
  distributedMealIds?: ReadonlySet<string>
): MenuWeekEntries {
  const entries: MenuWeekEntries = {}
  for (const meal of [...meals].sort(byCreation)) {
    const day = entries[dayKeyOf(meal.date.toDate())] ??= {}
    ;(day[meal.mealType] ??= []).push(entryFromMeal(meal, recipesById, ingredientsById, distributedMealIds))
  }
  return entries
}

/** Repas d'un autre membre du foyer rangés comme ceux du calendrier, et ses kcal du jour (voir `MenuMemberRow`). */
export function buildMemberDays(
  meals: Meal[],
  recipesById: Map<string, Recipe>,
  ingredientsById: Map<string, Ingredient>,
  distributedMealIds?: ReadonlySet<string>
): Pick<MenuMemberRow, 'entries' | 'kcalByDay'> {
  const entries = buildEntriesByDay(meals, recipesById, ingredientsById, distributedMealIds)
  const kcalByDay = Object.fromEntries(Object.entries(entries).map(([day, byMealType]) => [day, summarizeDay(byMealType).kcal]))
  return { entries, kcalByDay }
}

/** Une fournée couvre au plus les repas de ses 7 premiers jours (semaine glissante depuis le jour où elle se cuisine). */
const BATCH_SPAN_DAYS = 7

/**
 * Repas de recette dont chaque fournée est entièrement répartie : toutes ses parts vont à des repas du foyer (`meals`, tous
 * membres confondus) ou au surplus prévu pour le stock, dans les 7 jours qui suivent sa cuisson. Les parts y sont rangées comme
 * dans `recipeBatches` (par date, une fournée de `persons` parts après l'autre). Recette pour 4 : 2 parts lundi et 2 parts
 * jeudi (moi ou un autre membre) → réparties ; 1 part lundi seule → pas réparties (3 parts sans repas).
 */
export function distributedRecipeMealIds(meals: Meal[], recipesById: Map<string, Recipe>): Set<string> {
  const portionsByRecipe = new Map<string, { id: string, date: string, parts: number }[]>()
  for (const meal of meals) {
    if (meal.category !== 'RECIPE') continue
    const portions = portionsByRecipe.get(meal.recipeId) ?? []
    portions.push({ id: meal.id, date: mealDay(meal), parts: meal.value })
    portionsByRecipe.set(meal.recipeId, portions)
  }

  const covered = new Set<string>()
  const incomplete = new Set<string>()
  for (const [recipeId, portions] of portionsByRecipe) {
    const recipe = recipesById.get(recipeId)
    if (!recipe) continue
    // Même repli que `buildRecipeDraft` (« /1 ») pour une recette sans nombre de parts.
    const persons = recipe.persons && recipe.persons > 0 ? recipe.persons : 1

    let batch: { day: string, left: number, ids: string[] } | null = null
    const close = () => {
      if (!batch) return
      for (const id of batch.ids) (batch.left > PARTS_EPSILON ? incomplete : covered).add(id)
    }
    for (const { id, date, parts } of [...portions].sort((a, b) => a.date.localeCompare(b.date))) {
      let toCover = parts
      while (toCover > PARTS_EPSILON) {
        if (!batch || batch.left <= PARTS_EPSILON || differenceInCalendarDays(parseISO(date), parseISO(batch.day)) >= BATCH_SPAN_DAYS) {
          close()
          batch = { day: date, left: persons, ids: [] }
        }
        if (!batch.ids.includes(id)) batch.ids.push(id)
        const taken = Math.min(toCover, batch.left)
        batch.left -= taken
        toCover -= taken
      }
    }
    close()
  }
  for (const id of incomplete) covered.delete(id)
  return covered
}

/**
 * Ce que la journée contient déjà, pour le filtre « Dans mes objectifs » de la modale d'ajout :
 * mêmes règles que `summarizeDay` (« Non compté » exclu), sans le repas en cours de modification.
 */
export function consumedOfDay(
  entries: Record<string, MenuEntry[]>,
  excludeEntryId?: string | null
): { calories: number, carbohydrates: number, protein: number, fat: number } {
  const kept = Object.fromEntries(
    Object.entries(entries).map(([mealKey, list]) => [mealKey, list.filter(e => e.id !== excludeEntryId)])
  )
  const { kcal, macros } = summarizeDay(kept)
  return { calories: kcal, ...macros }
}
