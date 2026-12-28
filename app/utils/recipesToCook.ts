import { differenceInCalendarDays, parseISO, subDays } from 'date-fns'
import type { Meal, MealType, RecipeMealSource } from '~/types/meal'
import { MENU_MEAL_TYPES } from './menuEntries'

/** Une recette cuisinée couvre ses repas du jour de cuisine et des 6 jours suivants. */
export const COOKING_DAYS = 7

/** Un récipient d'une fournée : les parts d'un repas (jour + ligne du calendrier). */
export type RecipeToCookPortion = {
  /** Jour du repas (minuit, heure locale). */
  day: Date
  mealType: MealType
  /** Parts de ce repas, cumulées si la recette y est saisie plusieurs fois. */
  parts: number
}

/** Une fournée : une recette cuisinée en une fois pour tous ses repas des jours suivants. */
export type RecipeToCook = {
  recipeId: string
  /** Jour où la cuisiner (minuit, heure locale) : celui de son premier repas, ou la veille (`Recipe.cookDayBefore`). */
  cookDay: Date
  /** Jours où elle est mangée (minuit, heure locale), dans l'ordre, sans doublon. */
  days: Date[]
  /** Somme des parts de ces repas. */
  parts: number
  /** Parts de chaque repas, dans l'ordre : un récipient chacun. */
  portions: RecipeToCookPortion[]
  /** Ces repas, dans le même ordre. */
  meals: RecipeMeal[]
}

export type RecipeMeal = Meal & RecipeMealSource

const mealTypeRank = (meal: Meal) => MENU_MEAL_TYPES.findIndex(row => row.key === meal.mealType)

/** Ordre chronologique : jour, puis ligne du calendrier, puis ordre d'ajout. */
const chronological = (a: RecipeMeal, b: RecipeMeal) =>
  a.date.toMillis() - b.date.toMillis()
  || mealTypeRank(a) - mealTypeRank(b)
  || (a.createdAt?.toMillis() ?? 0) - (b.createdAt?.toMillis() ?? 0)

/** Récipients de repas déjà triés : une même recette saisie deux fois au même repas n'en fait qu'un. */
export function portionsOf(meals: RecipeMeal[]): RecipeToCookPortion[] {
  const portions: RecipeToCookPortion[] = []
  for (const meal of meals) {
    const day = meal.date.toDate()
    const last = portions.at(-1)
    if (last?.mealType === meal.mealType && differenceInCalendarDays(day, last.day) === 0) last.parts += meal.value
    else portions.push({ day, mealType: meal.mealType, parts: meal.value })
  }
  return portions
}

/**
 * Jour où préparer ce qui est attendu le jour `day` par `meals` : la veille si `dayBefore`, sinon le jour même. Des repas
 * tous ajoutés au menu après la veille se préparent le jour même : sinon ils n'apparaîtraient à cuisiner aucun jour à venir.
 */
export function preparationDay(day: Date, dayBefore: boolean, meals: Meal[]): Date {
  if (!dayBefore) return day
  const eve = subDays(day, 1)
  const addedTooLate = meals.length > 0
    && meals.every(meal => meal.createdAt && differenceInCalendarDays(meal.createdAt.toDate(), eve) > 0)
  return addedTooLate ? day : eve
}

/**
 * Jour où une fournée prévue le `cookDay` a été cochée « Cuisinée », d'après la date notée ; `undefined` si elle ne l'est
 * pas. Une date trop ancienne vient d'une fournée passée (repas déplacé depuis à plus d'une semaine) : elle ne compte pas.
 */
export const validCookedOn = (cookedOn: string | undefined, cookDay: string): string | undefined =>
  cookedOn && differenceInCalendarDays(parseISO(cookDay), parseISO(cookedOn)) < COOKING_DAYS ? cookedOn : undefined

/**
 * Fournées des recettes de `meals`, dans l'ordre de leur jour de cuisine. Une recette est cuisinée le jour de son
 * premier repas, ou la veille si `isCookedDayBefore`, pour tous ses repas des `batchDays` jours à partir du jour de cuisine
 * (les restes) ; un repas plus tardif lance une nouvelle fournée.
 * Les fournées dépendent de celles qui précèdent : `meals` doit remonter assez loin avant la période qui intéresse.
 */
export function recipesToCook(meals: Meal[], batchDays: number, isCookedDayBefore: (recipeId: string) => boolean): RecipeToCook[] {
  const recipeMeals = meals.filter((meal): meal is RecipeMeal => meal.category === 'RECIPE').sort(chronological)
  const batches: RecipeToCook[] = []
  const currentBatch = new Map<string, RecipeToCook>()

  for (const meal of recipeMeals) {
    const date = meal.date.toDate()
    let batch = currentBatch.get(meal.recipeId)
    if (!batch || differenceInCalendarDays(date, batch.cookDay) >= batchDays) {
      const sameDay = recipeMeals.filter(other => other.recipeId === meal.recipeId && differenceInCalendarDays(other.date.toDate(), date) === 0)
      batch = { recipeId: meal.recipeId, cookDay: preparationDay(date, isCookedDayBefore(meal.recipeId), sameDay), days: [], parts: 0, portions: [], meals: [] }
      batches.push(batch)
      currentBatch.set(meal.recipeId, batch)
    }

    batch.parts += meal.value
    const lastDay = batch.days.at(-1)
    if (!lastDay || differenceInCalendarDays(date, lastDay) !== 0) batch.days.push(date)
    batch.meals.push(meal)
  }

  for (const batch of batches) batch.portions = portionsOf(batch.meals)
  return batches
}
