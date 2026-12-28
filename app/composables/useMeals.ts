import { addDays, addWeeks, startOfDay, subWeeks } from 'date-fns'
import { collection, doc, query, Timestamp, where, writeBatch } from 'firebase/firestore'
import type { MaybeRefOrGetter, Ref } from 'vue'
import { useCollection, useCurrentUser, useFirestore } from 'vuefire'
import type { Meal, MealSource, MealType } from '~/types/meal'
import { mealSourceOf } from '~/utils/menuEntries'
import { dayKeyOf } from '~/utils/menuWeek'
import { formatDishDay, isDishPlanned } from '~/utils/preparedDishes'

/** Repas à créer : le jour (minuit, heure locale), la ligne du calendrier et ce qui a été mangé. */
export type NewMeal = {
  date: Date
  mealType: MealType
  source: MealSource
  /** Membre du foyer auquel rattacher le repas ; absent = le compte connecté. */
  user?: string
}

/** Bornes d'une requête de repas : `from` inclus, `to` exclu. */
type DateBounds = { from: Date, to: Date }

/**
 * Repas des comptes `users()` entre les bornes `bounds()` ; `null` à l'un ou l'autre : aucune requête.
 * Index composite `user` ↑, `date` ↑.
 */
const useMealsOf = (users: () => (string | null)[] | null, bounds: () => DateBounds | null) => {
  const db = useFirestore()

  return useCollection<Meal>(() => {
    const ids = users()
    const range = bounds()
    if (!ids?.length || !range) return null

    return query(
      collection(db, 'meals'),
      ids.length === 1 ? where('user', '==', ids[0]) : where('user', 'in', ids),
      where('date', '>=', Timestamp.fromDate(range.from)),
      where('date', '<', Timestamp.fromDate(range.to))
    )
  })
}

/**
 * Repas du compte connecté entre les bornes `bounds()`, ceux sans `user` (remis à `null` par `reset:owners`) compris
 * pour ne pas disparaître ; mêmes `error`, `pending` et `promise` qu'une collection VueFire.
 */
const useOwnMeals = (bounds: () => DateBounds | null) => {
  const user = useCurrentUser()
  const signedIn = () => !!user.value
  const own = useMealsOf(() => user.value ? [user.value.uid] : null, bounds)
  const orphans = useMealsOf(() => signedIn() ? [null] : null, bounds)

  const merged = computed(() => [...own.value, ...orphans.value])
  return Object.assign(merged, {
    error: computed(() => own.error.value ?? orphans.error.value),
    pending: computed(() => own.pending.value || orphans.pending.value),
    promise: computed(() => Promise.all([own.promise.value, orphans.promise.value]).then(() => merged.value)),
  })
}

/**
 * Repas de l'utilisateur connecté (collection Firestore `meals`) pour la semaine commençant à `weekStart`, la précédente
 * (pour "Copier la semaine précédente") et, avec `weeksAhead`, les suivantes (préchargées pour passer de l'une à
 * l'autre sans attente), et écritures associées. Au changement de semaine, les repas affichés restent jusqu'à
 * l'arrivée des nouveaux (`reset: false`, défaut de VueFire).
 * Avec `withHousehold`, `householdMeals` donne aussi ceux des autres membres du foyer, une fois que les règles peuvent
 * les ouvrir (`shared`) ; leurs écritures passent par les mêmes fonctions.
 */
export const useMeals = (weekStart: Ref<Date>, { weeksAhead = 0, withHousehold = false } = {}) => {
  const db = useFirestore()
  const user = useCurrentUser()
  const { dishesById, stageStockChanges, stageStockMove } = usePreparedDishes()
  const { memberIds, shared } = useHousehold()

  const bounds = () => ({ from: subWeeks(weekStart.value, 1), to: addWeeks(weekStart.value, 1 + weeksAhead) })
  const meals = useOwnMeals(bounds)
  const householdMeals = useMealsOf(
    () => withHousehold && shared.value ? memberIds.value.filter(id => id !== user.value?.uid) : null,
    bounds,
  )

  /**
   * Supprime `toDelete` et crée `toCreate` en une seule écriture atomique, parts du stock comprises : prises aux plats
   * pour les repas créés, rendues pour les repas supprimés. Lève une erreur si le stock ne peut pas servir un repas créé.
   */
  const replaceMeals = async (toDelete: Meal[], toCreate: NewMeal[]) => {
    const uid = user.value?.uid
    if (!uid) throw new Error('Vous devez être connecté.')

    const batch = writeBatch(db)
    await stageStockChanges(
      batch,
      toDelete.map(meal => ({ source: mealSourceOf(meal), day: dayKeyOf(meal.date.toDate()) })),
      toCreate.map(meal => ({ source: meal.source, day: dayKeyOf(meal.date) })),
    )
    for (const meal of toDelete) batch.delete(doc(db, 'meals', meal.id))

    const now = Date.now()
    toCreate.forEach(({ date, mealType, source, user: owner }, index) => {
      batch.set(doc(collection(db, 'meals')), {
        ...source,
        user: owner ?? uid,
        date: Timestamp.fromDate(date),
        mealType,
        // Un décalage d'1 ms par repas conserve leur ordre d'ajout à l'intérieur d'une case.
        createdAt: Timestamp.fromMillis(now + index),
      })
    })
    await batch.commit()
  }

  const addMeal = (meal: NewMeal) => replaceMeals([], [meal])

  /**
   * Déplace un repas vers un autre jour et/ou une autre ligne du calendrier ; ce qu'il contient (recette, quantité...) ne
   * change pas. Un plat du stock ne se mange pas avant d'être prêt.
   */
  const moveMeal = async (meal: Meal, target: Pick<NewMeal, 'date' | 'mealType'>) => {
    const source = mealSourceOf(meal)
    const day = dayKeyOf(target.date)
    const dish = source.category === 'STOCK' ? dishesById.value.get(source.dishId) : undefined
    if (dish && isDishPlanned(dish, day)) throw new Error(`« ${dish.label} » ne sera prêt qu'à partir du ${formatDishDay(dish.preparedOn)}`)

    const batch = writeBatch(db)
    batch.update(doc(db, 'meals', meal.id), { date: Timestamp.fromDate(target.date), mealType: target.mealType })
    stageStockMove(batch, source, day)
    await batch.commit()
  }

  /**
   * Remplace ce qu'un repas contient (recette, aliment, macros ou plat du stock), sans changer son jour, sa ligne ni son
   * ordre dans la case. Le document est réécrit en entier : passer d'une recette à un aliment ne doit pas laisser traîner
   * `recipeId` / `value`. Les parts du stock suivent : celles de l'ancien contenu sont rendues, celles du nouveau prises.
   */
  const updateMealSource = async (meal: Meal, edited: MealSource) => {
    const day = dayKeyOf(meal.date.toDate())
    const previous = mealSourceOf(meal)
    // Mêmes parts d'un plat déjà sorti du congélateur : elles restent au frigo.
    const source = previous.category === 'STOCK' && previous.thawedOn && edited.category === 'STOCK' && edited.dishId === previous.dishId
      ? { ...edited, storage: previous.storage, thawedOn: previous.thawedOn }
      : edited
    const batch = writeBatch(db)
    await stageStockChanges(batch, [{ source: previous, day }], [{ source, day }])
    batch.set(doc(db, 'meals', meal.id), {
      ...source,
      user: meal.user,
      date: meal.date,
      mealType: meal.mealType,
      ...(meal.cooked ? { cooked: meal.cooked } : {}),
      ...(meal.createdAt ? { createdAt: meal.createdAt } : {}),
    })
    await batch.commit()
  }

  return { meals, householdMeals, addMeal, moveMeal, updateMealSource, replaceMeals }
}

/** Plage de jours, bornes incluses. */
export type DayRange = { start: Date, end: Date }

/**
 * Repas de l'utilisateur connecté (lecture seule) du jour `start` au jour `end` inclus, comme `useMeals` ceux sans
 * `user` compris. `range` à `null` : aucune requête (ex. panneau fermé).
 */
export const useMealsBetween = (range: MaybeRefOrGetter<DayRange | null>) => useOwnMeals(() => {
  const { start, end } = toValue(range) ?? {}
  return start && end ? { from: startOfDay(start), to: addDays(startOfDay(end), 1) } : null
})

/**
 * Repas de tous les membres du foyer (lecture seule) du jour `start` au jour `end` inclus : la liste de courses du foyer
 * les cumule. Comme pour le stock, ceux des autres attendent que les règles puissent les ouvrir (`shared`) ; sans foyer,
 * ceux du compte seul. `isLoading` couvre aussi l'attente du foyer. Même index composite que `useMeals`.
 */
export const useHouseholdMealsBetween = (range: MaybeRefOrGetter<DayRange | null>) => {
  const db = useFirestore()
  const user = useCurrentUser()
  const { memberIds, shared, loading: householdLoading } = useHousehold()

  const meals = useCollection<Meal>(() => {
    const uid = user.value?.uid
    const { start, end } = toValue(range) ?? {}
    if (!uid || householdLoading.value || !start || !end) return null

    return query(
      collection(db, 'meals'),
      where('user', 'in', shared.value ? memberIds.value : [uid]),
      where('date', '>=', Timestamp.fromDate(startOfDay(start))),
      where('date', '<', Timestamp.fromDate(addDays(startOfDay(end), 1)))
    )
  })

  const isLoading = computed(() => meals.pending.value || (!!toValue(range) && householdLoading.value))
  return { meals, isLoading }
}
