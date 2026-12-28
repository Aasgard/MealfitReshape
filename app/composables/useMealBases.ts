import type { Meal, MealBaseAdjustment, MealSource } from '~/types/meal'
import { mealSourceOf } from '~/utils/menuEntries'

/**
 * Bases du repas dont la fiche recette est ouverte : la fiche les affiche (`adjustments`) et peut les réécrire
 * (`save`, absent si la fiche ne vient pas d'un repas pris dans une recette). `write` enregistre le nouveau contenu du
 * repas, prévient en cas d'échec et renvoie `true` si l'écriture a réussi.
 */
export const useMealBases = (
  findMeal: (id: string) => Meal | undefined,
  write: (meal: Meal, source: MealSource) => Promise<boolean>
) => {
  const toast = useToast()
  const mealId = ref<string | null>(null)
  const adjustments = ref<MealBaseAdjustment[] | null>(null)

  /** À l'ouverture de la fiche ; sans `id`, elle montre les bases sans pouvoir les enregistrer. */
  const show = (id: string | null, shown: MealBaseAdjustment[] | null) => {
    mealId.value = id
    adjustments.value = shown
  }

  const writeBases = async (id: string, next: MealBaseAdjustment[]) => {
    const meal = findMeal(id)
    if (meal?.category !== 'RECIPE') return false
    const source = mealSourceOf(meal)
    if (source.category !== 'RECIPE') return false
    const { baseAdjustments: _, ...rest } = source
    if (!await write(meal, { ...rest, ...(next.length ? { baseAdjustments: next } : {}) })) return false
    if (mealId.value === id) adjustments.value = next
    return true
  }

  const save = computed(() => {
    const id = mealId.value
    if (!id || findMeal(id)?.category !== 'RECIPE') return undefined
    return async (next: MealBaseAdjustment[]) => {
      const previous = adjustments.value ?? []
      if (!await writeBases(id, next)) return false
      toast.add({
        title: 'Bases du repas enregistrées',
        color: 'success',
        icon: 'i-lucide-check',
        actions: [{ label: 'Annuler', color: 'neutral', variant: 'outline', onClick: () => { void writeBases(id, previous) } }],
      })
      return true
    }
  })

  return { adjustments, show, save }
}
