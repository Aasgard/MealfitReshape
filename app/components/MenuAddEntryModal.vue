<script setup lang="ts">
import type { Ingredient } from '~/types/ingredient'
import type { MealBaseAdjustment, MealSource, ScannedProduct, StockMealSource } from '~/types/meal'
import type { MacroEstimate } from '#shared/types/macroEstimate'
import type { Recipe } from '~/types/recipe'
import { useIngredientCategoriesStore } from '~/stores/ingredientCategories'
import { buildIngredientDraft, buildManualDraft, buildRecipeDraft, buildStockDraft, type MenuEntryDraft } from '~/utils/menuEntries'
import { compareDishes, dishStorageOf, formatDishDay, formatParts, isDishPlanned, isDishStale, PARTS_EPSILON } from '~/utils/preparedDishes'
import { gramsForUnit, ingredientUnitGroups, ML_UNIT_ID, offersMlUnit } from '~/utils/ingredientNutrition'
import { parseNonNegativeNumber, parsePositiveNumber } from '~/utils/numberInput'
import { isBaseRecipe, MEAL_RECIPE_TYPES, recipeTypeLabel, type RecipeType } from '~/utils/recipeType'
import { baseYield, recipeBaseIds, recipeIngredientIds } from '~/utils/recipeBases'
import { baseIdOfKey, baseKey } from '~/utils/recipeLineSource'
import { baseGrams, plannedBases, type PlannedBase } from '~/utils/mealBaseAdjustments'
import { DAILY_TARGET_TOLERANCE, type DailyTargets } from '~/utils/dailyTargets'
import { matchesSearch } from '~/utils/search'
import { recipeTagKey, recipeTagVocabulary } from '~/utils/recipeTags'
import { isIngredientSeasonCompatible, isRecipeInSeason as isRecipeInSeasonFor } from '~/utils/ingredientSeason'
import { isCompletePer100, readingsForQuantity, scannedProductFromOff, scannedProductLabel, type OffProductDetails, type ScannedProductDraft } from '~/utils/offNutrition'

/**
 * Modale d'ajout d'un repas dans une case du calendrier (jour + type de repas, fixés par le parent) :
 * des parts d'un plat du stock (déjà préparé), une recette (en nombre de parts, ou en grammes pour une recette de base mangée seule), un ingrédient de la base
 * (en grammes ou en unité), ou des macros brutes avec un libellé, saisies, tirées d'un produit scanné ou estimées par Claude (Scan My Meal). Émet un `MealSource` ; le parent l'enregistre dans la case.
 * Avec `initialSource`, la modale sert à modifier ce repas : elle s'ouvre pré-remplie.
 */
const props = defineProps<{
  recipes: Recipe[]
  ingredients: Ingredient[]
  ingredientsById: Map<string, Ingredient>
  /** Case visée, ex : "Lun. 14 · Petit déj". */
  contextLabel: string
  /** Jour de la case, `yyyy-MM-dd` : un plat du stock prévu pour plus tard n'y est pas encore disponible. */
  dayKey: string
  /** Repas à modifier ; absent = ajout d'un nouveau repas. */
  initialSource?: MealSource | null
  /**
   * Ce que la journée contient déjà (hors repas modifié, hors « Non compté ») et ses objectifs, pour le filtre
   * « Dans mes objectifs ». Absent = filtre non proposé (ex. ajout dans « Non compté », qui ne compte pas).
   */
  dayBudget?: { consumed: DailyTargets, targets: DailyTargets } | null
}>()

const isEditMode = computed(() => !!props.initialSource)

const emit = defineEmits<{
  submit: [source: MealSource]
}>()

const open = defineModel<boolean>('open', { default: false })
useOverlayBackClose(open)

const ingredientCategoriesStore = useIngredientCategoriesStore()

type Mode = 'stock' | 'recipe' | 'ingredient' | 'macros'

const tabs = [
  { value: 'stock', label: 'Stock', icon: 'i-lucide-archive' },
  { value: 'recipe', label: 'Recette', icon: 'i-lucide-chef-hat' },
  { value: 'ingredient', label: 'Aliment', icon: 'i-lucide-carrot' },
  { value: 'macros', label: 'Macros', icon: 'i-lucide-calculator' },
]

/** Sentinelle de l'option « Grammes » (USelectMenu réserve la chaîne vide à « aucune sélection »). */
const GRAMS_UNIT = '__grams__'

const mode = ref<Mode>('recipe')
/** Onglets dont la liste défile seule, dans la hauteur laissée par les champs. */
const hasOwnScroll = computed(() => mode.value === 'recipe' || mode.value === 'stock')

/**
 * Balayage horizontal (mobile) : vers la gauche passe à l'onglet suivant (Stock → Recette → Aliment → Macros),
 * vers la droite au précédent. Mêmes seuils que le changement de jour de l'accueil.
 */
const MODE_ORDER: Mode[] = ['stock', 'recipe', 'ingredient', 'macros']
const SWIPE_MIN_DISTANCE = 60
let swipeStart: { x: number, y: number } | null = null

const onTouchStart = (event: TouchEvent) => {
  const touch = event.touches[0]
  swipeStart = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null
}

const onTouchEnd = (event: TouchEvent) => {
  const touch = event.changedTouches[0]
  if (!swipeStart || !touch) return
  const dx = touch.clientX - swipeStart.x
  const dy = touch.clientY - swipeStart.y
  swipeStart = null
  // Un geste surtout vertical est un défilement (liste des recettes), pas un changement d'onglet.
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < Math.abs(dy) * 2) return
  const next = MODE_ORDER[MODE_ORDER.indexOf(mode.value) + (dx < 0 ? 1 : -1)]
  if (next) mode.value = next
}
const submitted = ref(false)

/** Libellé du type de recette, raccourci pour le petit-déjeuner comme dans le calendrier (« Petit déj »). */
const shortRecipeTypeLabel = (type: string) => type === 'BREAKFAST' ? 'Petit déj' : recipeTypeLabel(type)
const recipeTypeFilterOptions = MEAL_RECIPE_TYPES.map(t => ({ value: t, label: shortRecipeTypeLabel(t) }))

/**
 * Recettes de base (pickles, sauce) dans la liste, pour en manger une seule : masquées par défaut, elles s'ajoutent d'habitude
 * à un plat (voir « Bases du plat » plus bas).
 */
const showBases = ref(false)
const listedRecipes = computed(() => showBases.value ? props.recipes : props.recipes.filter(r => !isBaseRecipe(r)))
const recipesById = computed(() => new Map(props.recipes.map(r => [r.id, r])))

/** Filtres cumulatifs de la liste des recettes : l'un des types choisis, tous les ingrédients et tous les tags choisis. Vides = pas de filtre. */
const recipeTypeFilter = ref<RecipeType[]>([])
const recipeIngredientFilter = ref<string[]>([])
/** Clés des tags choisis (voir `recipeTagKey`). */
const recipeTagFilter = ref<string[]>([])
/** Objectifs du jour vérifiés par le filtre « Dans mes objectifs » (un bouton chacun, tous actifs par défaut). */
type TargetKey = 'calories' | 'carbohydrates' | 'protein' | 'fat'
const TARGET_FILTERS: { key: TargetKey, short: string, unit: string, label: string }[] = [
  { key: 'calories', short: 'Cal', unit: 'kcal', label: 'Calories' },
  { key: 'carbohydrates', short: 'G', unit: 'g', label: 'Glucides' },
  { key: 'protein', short: 'P', unit: 'g', label: 'Protéines' },
  { key: 'fat', short: 'L', unit: 'g', label: 'Lipides' },
]
const ALL_TARGET_KEYS = TARGET_FILTERS.map(t => t.key)
/** Masque les recettes qui, au nombre de parts choisi, feraient dépasser l'un des objectifs actifs. */
const activeTargets = ref<TargetKey[]>([...ALL_TARGET_KEYS])
const recipeId = ref<string | undefined>(undefined)
/**
 * Lignes de la liste : un clic choisit la recette ; un appui prolongé (ou un clic droit, ou Maj+Entrée au clavier)
 * ouvre sa fiche sans changer le choix.
 */
const recipeDetailOpen = ref(false)
const viewedRecipeId = ref<string | undefined>(undefined)
const viewedRecipe = computed(() => props.recipes.find(r => r.id === viewedRecipeId.value) ?? null)
const viewRecipe = (id: string) => {
  viewedRecipeId.value = id
  recipeDetailOpen.value = true
}

const LONG_PRESS_MS = 500
/** Au-delà de ce déplacement (px), l'appui est un défilement de la liste, pas un appui prolongé. */
const LONG_PRESS_MOVE_TOLERANCE = 10
let pressTimer: ReturnType<typeof setTimeout> | undefined
let pressStart: { x: number, y: number } | null = null
/** Vrai quand l'appui en cours a déjà ouvert la fiche : le clic qui suit ne doit pas choisir la recette. */
let longPressFired = false

const cancelPress = () => {
  clearTimeout(pressTimer)
  pressTimer = undefined
  pressStart = null
}
const onRowPointerDown = (id: string, event: PointerEvent) => {
  if (event.button !== 0) return
  cancelPress()
  longPressFired = false
  pressStart = { x: event.clientX, y: event.clientY }
  pressTimer = setTimeout(() => {
    longPressFired = true
    pressTimer = undefined
    viewRecipe(id)
  }, LONG_PRESS_MS)
}
const onRowPointerMove = (event: PointerEvent) => {
  if (!pressStart) return
  if (Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > LONG_PRESS_MOVE_TOLERANCE) cancelPress()
}
const onRowClick = (id: string) => {
  if (longPressFired) {
    longPressFired = false
    return
  }
  recipeId.value = id
}
/** Clic droit (et appui prolongé sur Android, qui déclenche aussi `contextmenu`) : ouvre la fiche, une seule fois. */
const onRowContextMenu = (id: string) => {
  cancelPress()
  if (longPressFired) return
  longPressFired = true
  viewRecipe(id)
}
onBeforeUnmount(cancelPress)
/** Bloc des filtres de recettes, repliable ; ouvert à chaque ouverture de la modale. */
const filtersOpen = ref(true)
/** Filtre de saison (actif par défaut) : masque les recettes contenant au moins un aliment hors saison. */
const seasonOnly = ref(true)
/** Recherche textuelle dans les titres de recettes : filtre la liste affichée, sans désélectionner la recette choisie. */
const recipeSearch = ref('')
/** Parts mangées, par demi-part (minimum une demi-part). */
const PARTS_STEP = 0.5
const parts = ref(1)
const stepParts = (direction: 1 | -1) => {
  parts.value = Math.max(PARTS_STEP, parts.value + direction * PARTS_STEP)
}

/** Une base mangée seule se compte en grammes : 100 g par défaut, la quantité dont la liste donne les valeurs. */
const DEFAULT_BASE_GRAMS = 100
const baseMealGrams = ref(String(DEFAULT_BASE_GRAMS))
const baseMealGramsValue = computed(() => parsePositiveNumber(baseMealGrams.value))
const isBaseSelected = computed(() => isBaseRecipe(selectedRecipe.value))
const buildBaseDraft = (recipe: Recipe, grams: number) => {
  const ingredient = props.ingredientsById.get(baseKey(recipe.id))
  return ingredient ? buildIngredientDraft(ingredient, null, grams) : null
}
// Sans recette choisie, la quantité n'est plus affichée : elle ne doit pas continuer à peser sur le filtre des objectifs.
watch(recipeId, (id) => {
  if (id) return
  parts.value = 1
  baseMealGrams.value = String(DEFAULT_BASE_GRAMS)
})
/** Quantité de la fiche ouverte : les parts choisies, ou les grammes de la base choisie en fournées ; sinon celle de la recette. */
const viewedParts = computed(() => {
  const recipe = viewedRecipe.value
  if (!isBaseRecipe(recipe)) return parts.value
  const yieldGrams = baseYield(recipe)
  return recipe?.id === recipeId.value && yieldGrams && baseMealGramsValue.value ? baseMealGramsValue.value / yieldGrams : null
})

// --- Bases du plat (pickles, sauce) mangées autrement que prévu, ou ajoutées au repas ---

/** Quantité saisie d'une base, dans l'une de ses portions ou en grammes (GRAMS_UNIT). */
interface BaseEdit { quantity: string, unit: string }
/**
 * Bases retouchées pour la recette `recipeId` : choisir une autre recette les oublie. `added` = bases absentes de la
 * recette, dans l'ordre d'ajout.
 */
interface BaseEdits { recipeId: string | undefined, edits: Record<string, BaseEdit>, added: string[] }
const baseEdits = ref<BaseEdits>({ recipeId: undefined, edits: {}, added: [] })
const currentBaseEdits = computed<BaseEdits>(() =>
  baseEdits.value.recipeId === recipeId.value ? baseEdits.value : { recipeId: recipeId.value, edits: {}, added: [] })
const editBases = (mutate: (state: BaseEdits) => void) => {
  if (baseEdits.value.recipeId !== recipeId.value) baseEdits.value = { recipeId: recipeId.value, edits: {}, added: [] }
  mutate(baseEdits.value)
}

/** Les bases accessibles : de quoi en ajouter une au repas. */
const hasAnyBase = computed(() => props.recipes.some(isBaseRecipe))
const formatBaseAmount = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })
const baseLabel = (id: string) => props.ingredientsById.get(baseKey(id))?.label ?? 'Base introuvable'
const baseQuantityText = (id: string, unit: string | undefined, quantity: number) => {
  const portion = unit ? props.ingredientsById.get(baseKey(id))?.units?.[unit] : undefined
  return portion ? `${formatBaseAmount(quantity)} × ${portion.label}` : `${formatBaseAmount(quantity)} g`
}
/** Valeur de départ du champ : la quantité prévue, dans l'unité de la recette (en grammes si la base y figure plusieurs fois). */
const plannedDefault = (planned: PlannedBase): BaseEdit => {
  const [only] = planned.lines
  if (planned.lines.length === 1 && only) return { quantity: formatBaseAmount(only.quantity), unit: only.unit ?? GRAMS_UNIT }
  const grams = planned.lines.reduce((total, line) => total + (baseGrams(planned.recipeId, line.unit, line.quantity, props.ingredientsById) ?? 0), 0)
  return { quantity: formatBaseAmount(Math.round(grams)), unit: GRAMS_UNIT }
}
const baseUnitOptions = (id: string) => [
  ...Object.entries(props.ingredientsById.get(baseKey(id))?.units ?? {})
    .sort(([, a], [, b]) => a.value - b.value)
    .map(([key, u]) => ({ value: key, label: `${u.label} (${formatBaseAmount(u.value)} g)`, short: u.label })),
  { value: GRAMS_UNIT, label: 'Grammes (g)', short: 'g' },
]

/** Une ligne par base de la recette (quantité prévue pour les parts choisies), puis les bases ajoutées au repas. */
const baseRows = computed(() => {
  const recipe = selectedRecipe.value
  if (!recipe || isBaseRecipe(recipe)) return []
  const state = currentBaseEdits.value
  const planned = plannedBases(recipe, parts.value)
  const rows = planned.map(p => ({
    recipeId: p.recipeId,
    planned: p as PlannedBase | null,
    plannedLabel: p.lines.map(line => baseQuantityText(p.recipeId, line.unit, line.quantity)).join(' + ') as string | null,
    value: state.edits[p.recipeId] ?? plannedDefault(p),
    edited: !!state.edits[p.recipeId],
  }))
  for (const id of state.added) {
    if (planned.some(p => p.recipeId === id)) continue
    rows.push({ recipeId: id, planned: null, plannedLabel: null, value: state.edits[id] ?? { quantity: '', unit: GRAMS_UNIT }, edited: true })
  }
  return rows.map(row => ({ ...row, label: baseLabel(row.recipeId), unitOptions: baseUnitOptions(row.recipeId) }))
})
type BaseRow = (typeof baseRows.value)[number]

const setBaseValue = (row: BaseRow, patch: Partial<BaseEdit>) => editBases((state) => {
  state.edits[row.recipeId] = { ...row.value, ...patch }
})
/** Revient à la quantité de la recette, ou retire une base ajoutée au repas. */
const resetBase = (row: BaseRow) => editBases((state) => {
  delete state.edits[row.recipeId]
  state.added = state.added.filter(id => id !== row.recipeId)
})

const addableBases = computed(() => props.recipes
  .filter(r => isBaseRecipe(r) && !baseRows.value.some(row => row.recipeId === r.id))
  .map(r => ({ id: r.id, label: r.title }))
  .sort(byLabel))
const baseToAdd = ref<string | undefined>(undefined)
const addBase = (id: string | undefined) => {
  if (!id) return
  editBases((state) => {
    state.added.push(id)
    state.edits[id] = { quantity: '', unit: baseUnitOptions(id)[0]!.value }
  })
  nextTick(() => { baseToAdd.value = undefined })
}

const baseQuantityError = (row: BaseRow) => {
  if (!row.edited) return undefined
  if (!row.value.quantity.trim()) return submitted.value ? 'Requis' : undefined
  return parseNonNegativeNumber(row.value.quantity) === null ? 'Nombre invalide' : undefined
}

/**
 * Ce qui part avec le repas : les bases dont la quantité s'écarte de la recette, et celles ajoutées (sauf à 0).
 * `null` tant qu'une quantité saisie n'est pas un nombre.
 */
const baseAdjustments = computed<MealBaseAdjustment[] | null>(() => {
  const result: MealBaseAdjustment[] = []
  for (const row of baseRows.value) {
    if (!row.edited) continue
    const quantity = parseNonNegativeNumber(row.value.quantity)
    if (quantity === null) return null
    if (row.planned) {
      const planned = plannedDefault(row.planned)
      if (row.value.unit === planned.unit && Math.abs(quantity - (parseNonNegativeNumber(planned.quantity) ?? -1)) < 1e-6) continue
    } else if (quantity === 0) {
      continue
    }
    result.push({ recipeId: row.recipeId, quantity, ...(row.value.unit !== GRAMS_UNIT ? { unit: row.value.unit } : {}) })
  }
  return result
})

/**
 * Onglet Stock : un plat déjà préparé et le nombre de parts qu'on y prend, sans dépasser ce qui reste. En modification,
 * les parts du repas modifié comptent comme disponibles (elles sont rendues avant d'être reprises).
 */
const { dishes } = usePreparedDishes()
const dishId = ref<string | undefined>(undefined)
const stockParts = ref(1)

const initialStock = computed(() => props.initialSource?.category === 'STOCK' ? props.initialSource : null)
const availableParts = (dish: { id: string, parts: number }) =>
  dish.parts + (initialStock.value?.dishId === dish.id ? initialStock.value.value : 0)

/**
 * Plats proposés, les plus anciens d'abord : disponibles au jour de la case, puis ceux prévus plus tard (grisés). Un plat
 * épuisé n'est proposé que s'il sert le repas modifié.
 */
const stockOptions = computed(() => dishes.value
  .filter(dish => availableParts(dish) > PARTS_EPSILON)
  .sort(compareDishes)
  .map((dish) => {
    const storage = dishStorageOf(dish.storage)
    const isPlanned = isDishPlanned(dish, props.dayKey)
    return {
      dish,
      available: availableParts(dish),
      storage,
      isPlanned,
      isStale: isDishStale(dish, props.dayKey),
      kcal: Math.round(dish.perPart.calories),
      macros: { carbohydrates: dish.perPart.carbohydrates, protein: dish.perPart.protein, fat: dish.perPart.fat },
    }
  })
  .sort((a, b) => Number(a.isPlanned) - Number(b.isPlanned)))

/**
 * Parts prêtes dans le stock au jour de la case, par recette d'origine : signalées dans la liste des recettes, avec le
 * plat le plus ancien (à finir en premier) pour « Prendre dans le stock ».
 */
const stockByRecipe = computed(() => {
  const byRecipe = new Map<string, { parts: number, dishes: number, oldest: (typeof stockOptions.value)[number] }>()
  for (const option of stockOptions.value) {
    const id = option.dish.recipeId
    if (!id || option.isPlanned) continue
    const entry = byRecipe.get(id)
    if (entry) {
      entry.parts += option.available
      entry.dishes++
    } else {
      byRecipe.set(id, { parts: option.available, dishes: 1, oldest: option })
    }
  }
  return byRecipe
})

const selectedRecipeStock = computed(() => recipeId.value ? stockByRecipe.value.get(recipeId.value) ?? null : null)

/** Bascule sur l'onglet Stock, le plat le plus ancien de la recette choisie sélectionné, au même nombre de parts si possible. */
const takeFromStock = () => {
  const stock = selectedRecipeStock.value
  if (!stock) return
  stockParts.value = parts.value
  mode.value = 'stock'
  selectDish(stock.oldest.dish.id)
}

const selectedStock = computed(() => stockOptions.value.find(option => option.dish.id === dishId.value && !option.isPlanned))
/** Plat du repas modifié retiré du stock depuis : le repas garde sa copie, qu'on peut seulement réenregistrer telle quelle. */
const isInitialDishGone = computed(() => !!initialStock.value && dishId.value === initialStock.value.dishId && !dishes.value.some(d => d.id === dishId.value))

const selectDish = (id: string) => {
  dishId.value = id
  const option = stockOptions.value.find(o => o.dish.id === id)
  if (option) stockParts.value = Math.min(Math.max(stockParts.value, PARTS_STEP), option.available)
}

const stepStockParts = (direction: 1 | -1) => {
  const max = selectedStock.value?.available ?? stockParts.value
  stockParts.value = Math.min(max, Math.max(PARTS_STEP, stockParts.value + direction * PARTS_STEP))
}

const stockSource = computed<StockMealSource | null>(() => {
  if (isInitialDishGone.value) return initialStock.value
  const option = selectedStock.value
  if (!option || stockParts.value < PARTS_EPSILON) return null
  const { dish } = option
  return {
    category: 'STOCK',
    dishId: dish.id,
    value: Math.min(stockParts.value, option.available),
    label: dish.label,
    perPart: dish.perPart,
    storage: dish.storage,
    ...(dish.recipeId ? { recipeId: dish.recipeId } : {}),
    ...(dish.comment ? { comment: dish.comment } : {}),
  }
})

const INGREDIENT_CATEGORY_FILTER_ALL = 'ALL'
const ingredientCategoryFilterOptions = computed(() => [
  { value: INGREDIENT_CATEGORY_FILTER_ALL, label: 'Toutes les catégories' },
  ...ingredientCategoriesStore.categories.map(c => ({ value: c.id, label: c.label })),
])

const ingredientCategoryFilter = ref(INGREDIENT_CATEGORY_FILTER_ALL)
/** Filtre de saison des aliments (actif par défaut) : masque ceux dont les mois renseignés excluent le mois courant. */
const ingredientSeasonOnly = ref(true)
const ingredientId = ref<string | undefined>(undefined)
const unit = ref(GRAMS_UNIT)
const quantity = ref('100')

const label = ref('')
const kcal = ref('')
const protein = ref('')
const fat = ref('')
const carbohydrates = ref('')

/**
 * Produit scanné (onglet Macros) : tant qu'il est présent, les macros se calculent depuis ses valeurs pour 100 et la
 * quantité mangée, au lieu d'être saisies. « Saisir à la main » le détache en gardant les valeurs calculées.
 */
const product = shallowRef<ScannedProductDraft | null>(null)
const productQuantity = ref('')
const productScan = ref<{ openScanner: () => void } | null>(null)
/** Lien d'image mort côté Open Food Facts : la vignette disparaît plutôt que de s'afficher cassée. */
const productImageFailed = ref(false)
watch(product, () => {
  productImageFailed.value = false
})

watch(open, (isOpen) => {
  if (!isOpen) return
  mode.value = 'recipe'
  submitted.value = false
  dishId.value = undefined
  stockParts.value = 1
  recipeTypeFilter.value = []
  recipeIngredientFilter.value = []
  recipeTagFilter.value = []
  activeTargets.value = [...ALL_TARGET_KEYS]
  recipeId.value = undefined
  recipeSearch.value = ''
  seasonOnly.value = true
  filtersOpen.value = true
  showBases.value = false
  parts.value = 1
  baseMealGrams.value = String(DEFAULT_BASE_GRAMS)
  ingredientCategoryFilter.value = INGREDIENT_CATEGORY_FILTER_ALL
  ingredientSeasonOnly.value = true
  ingredientId.value = undefined
  unit.value = GRAMS_UNIT
  quantity.value = '100'
  label.value = ''
  kcal.value = ''
  protein.value = ''
  fat.value = ''
  carbohydrates.value = ''
  product.value = null
  productQuantity.value = ''
  macrosEstimated.value = false
  baseEdits.value = { recipeId: undefined, edits: {}, added: [] }
  baseToAdd.value = undefined

  const source = props.initialSource
  const soloBaseId = source?.category === 'INGREDIENT' ? baseIdOfKey(source.ingredientId) : null
  if (soloBaseId && source?.category === 'INGREDIENT') {
    showBases.value = true
    recipeId.value = soloBaseId
    baseMealGrams.value = String(source.quantity)
  } else if (source?.category === 'STOCK') {
    mode.value = 'stock'
    dishId.value = source.dishId
    stockParts.value = source.value
  } else if (source?.category === 'RECIPE') {
    recipeId.value = source.recipeId
    parts.value = source.value
    // Bases déjà ajustées : chacune reprend sa quantité ; celles hors recette se retrouvent parmi les ajoutées.
    const adjustments = source.baseAdjustments ?? []
    baseEdits.value = {
      recipeId: source.recipeId,
      edits: Object.fromEntries(adjustments.map(a => [a.recipeId, { quantity: formatBaseAmount(a.quantity), unit: a.unit ?? GRAMS_UNIT }])),
      added: adjustments.map(a => a.recipeId),
    }
  } else if (source?.category === 'INGREDIENT') {
    mode.value = 'ingredient'
    ingredientId.value = source.ingredientId
    // Une entrée existante hors saison doit rester sélectionnable : le filtre est levé.
    const ingredient = props.ingredientsById.get(source.ingredientId)
    if (ingredient && !isIngredientSeasonCompatible(ingredient)) ingredientSeasonOnly.value = false
    unit.value = source.unitId ?? GRAMS_UNIT
    quantity.value = String(source.quantity)
  } else if (source?.category === 'RAW') {
    mode.value = 'macros'
    label.value = source.label
    kcal.value = String(source.calories)
    protein.value = String(source.protein)
    fat.value = String(source.fat)
    carbohydrates.value = String(source.carbohydrates)
    if (source.product) {
      const { quantity, ...scanned } = source.product
      product.value = scanned
      productQuantity.value = String(quantity)
    }
  }
})

const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, 'fr')

/** Ingrédients présents dans au moins une recette, pour ne proposer que des filtres utiles. */
const recipeIngredientFilterOptions = computed(() => {
  const usedIds = new Set(listedRecipes.value.flatMap(r => [...recipeIngredientIds(r, recipesById.value)]))
  return [...usedIds]
    .map(id => id ? props.ingredientsById.get(id) : undefined)
    .filter((i): i is Ingredient => !!i)
    .map(i => ({ id: i.id, label: i.label }))
    .sort(byLabel)
})

/**
 * Bases présentes dans au moins une recette, imbriquées comprises. Leur valeur de filtre est la clé de l'ingrédient
 * virtuel (`recipe:<id>`), cherchée parmi les contenus de chaque recette (voir `recipeContentIds`).
 */
const recipeBaseFilterOptions = computed(() => {
  const usedIds = new Set(listedRecipes.value.flatMap(r => [...recipeBaseIds(r, recipesById.value)]))
  return [...usedIds]
    .map(id => recipesById.value.get(id))
    .filter((r): r is Recipe => !!r)
    .map(r => ({ id: baseKey(r.id), label: r.title }))
    .sort(byLabel)
})

/** Ingrédients du catalogue et bases (clés `recipe:<id>`) d'une recette, ceux des bases compris ; une base se contient elle-même. */
const recipeContentIds = (recipe: Recipe) => new Set([
  ...(isBaseRecipe(recipe) ? [baseKey(recipe.id)] : []),
  ...recipeIngredientIds(recipe, recipesById.value),
  ...[...recipeBaseIds(recipe, recipesById.value)].map(baseKey),
])

/**
 * Ingrédients, bases et tags dans un même menu : groupes titrés, les tags du foyer en tête (du plus au moins utilisé),
 * puis les ingrédients et les bases maison. Les valeurs sont préfixées pour qu'un tag et un ingrédient de même nom ne
 * se confondent pas ; une base passe par le filtre des ingrédients, sous sa clé `recipe:<id>`.
 */
const TAG_VALUE_PREFIX = 'tag:'
const INGREDIENT_VALUE_PREFIX = 'ingredient:'

const recipeContentFilterItems = computed(() => {
  const tags = recipeTagVocabulary(listedRecipes.value)
    .map(t => ({ value: TAG_VALUE_PREFIX + t.key, label: t.label, icon: 'i-lucide-tag', count: t.count }))
  const ingredients = recipeIngredientFilterOptions.value
    .map(i => ({ value: INGREDIENT_VALUE_PREFIX + i.id, label: i.label, icon: 'i-lucide-carrot' }))
  const bases = recipeBaseFilterOptions.value
    .map(b => ({ value: INGREDIENT_VALUE_PREFIX + b.id, label: b.label, icon: 'i-lucide-cooking-pot' }))
  return [
    ...(tags.length ? [[{ type: 'label' as const, label: 'Tags' }, ...tags]] : []),
    ...(ingredients.length ? [[{ type: 'label' as const, label: 'Ingrédients' }, ...ingredients]] : []),
    ...(bases.length ? [[{ type: 'label' as const, label: 'Bases maison' }, ...bases]] : []),
  ]
})

/** Sélection du menu commun, répartie entre les filtres par tag et par ingrédient. */
const recipeContentFilter = computed<string[]>({
  get: () => [
    ...recipeTagFilter.value.map(key => TAG_VALUE_PREFIX + key),
    ...recipeIngredientFilter.value.map(id => INGREDIENT_VALUE_PREFIX + id),
  ],
  set: (values) => {
    recipeTagFilter.value = values.filter(v => v.startsWith(TAG_VALUE_PREFIX)).map(v => v.slice(TAG_VALUE_PREFIX.length))
    recipeIngredientFilter.value = values.filter(v => v.startsWith(INGREDIENT_VALUE_PREFIX)).map(v => v.slice(INGREDIENT_VALUE_PREFIX.length))
  },
})

/** Reste disponible avant chaque objectif du jour (négatif = déjà dépassé) ; `null` sans budget. */
const remaining = computed(() => {
  const budget = props.dayBudget
  if (!budget) return null
  return {
    calories: budget.targets.calories - budget.consumed.calories,
    carbohydrates: budget.targets.carbohydrates - budget.consumed.carbohydrates,
    protein: budget.targets.protein - budget.consumed.protein,
    fat: budget.targets.fat - budget.consumed.fat,
  }
})

/**
 * Place d'une recette (au nombre de parts choisi, ou aux grammes saisis pour une base) par rapport aux objectifs actifs :
 * - `fits` : elle tient dans ce qui reste de chaque objectif ;
 * - `slightlyOver` : elle en dépasse au moins un, mais de 5 % de l'objectif du jour au plus (DAILY_TARGET_TOLERANCE,
 *   la marge où la journée compte encore comme « atteinte ») : affichée, sur fond orange clair ;
 * - `over` : elle dépasse un objectif de plus de 5 % : masquée.
 */
type TargetFit = 'fits' | 'slightlyOver' | 'over'
const targetFit = (recipe: Recipe): TargetFit => {
  const left = remaining.value
  const budget = props.dayBudget
  if (!left || !budget || !activeTargets.value.length) return 'fits'
  const draft = isBaseRecipe(recipe)
    ? buildBaseDraft(recipe, baseMealGramsValue.value ?? DEFAULT_BASE_GRAMS)
    : buildRecipeDraft(recipe, parts.value, props.ingredientsById)
  if (!draft) return 'fits'
  const added: Record<TargetKey, number> = { calories: draft.kcal, carbohydrates: draft.carbohydrates, protein: draft.protein, fat: draft.fat }
  let fit: TargetFit = 'fits'
  for (const key of activeTargets.value) {
    if (added[key] <= left[key]) continue
    if (added[key] > left[key] + budget.targets[key] * DAILY_TARGET_TOLERANCE) return 'over'
    fit = 'slightlyOver'
  }
  return fit
}
const fitsRemaining = (recipe: Recipe) => targetFit(recipe) !== 'over'

/** Vrai si aucun aliment de la recette (bases comprises) n'est hors saison ce mois-ci : voir `isRecipeInSeason` dans les utilitaires. */
const isRecipeInSeason = (recipe: Recipe) => isRecipeInSeasonFor(recipe, recipesById.value, props.ingredientsById)

const matchesRecipeFilters = (recipe: Recipe) => {
  // Les bases s'ajoutent à la liste, quels que soient les types de plat choisis.
  if (isBaseRecipe(recipe)) {
    if (!showBases.value) return false
  } else if (recipeTypeFilter.value.length && !(recipe.type && recipeTypeFilter.value.includes(recipe.type))) return false
  if (seasonOnly.value && !isRecipeInSeason(recipe)) return false
  if (!fitsRemaining(recipe)) return false
  if (recipeTagFilter.value.length) {
    const recipeTagKeys = new Set((recipe.tags ?? []).map(recipeTagKey))
    if (!recipeTagFilter.value.every(key => recipeTagKeys.has(key))) return false
  }
  if (!recipeIngredientFilter.value.length) return true
  const ids = recipeContentIds(recipe)
  return recipeIngredientFilter.value.every(id => ids.has(id))
}

/** Écart à l'état par défaut (aucun type, ingrédient ni tag, saison et objectifs actifs) : « Réinitialiser » y revient. */
const hasRecipeFilters = computed(() =>
  recipeTypeFilter.value.length > 0
  || recipeIngredientFilter.value.length > 0
  || recipeTagFilter.value.length > 0
  || !seasonOnly.value
  || showBases.value
  || (!!props.dayBudget && activeTargets.value.length !== ALL_TARGET_KEYS.length)
)

const toggleTarget = (key: TargetKey) => {
  activeTargets.value = activeTargets.value.includes(key)
    ? activeTargets.value.filter(k => k !== key)
    : [...activeTargets.value, key]
  onRecipeFilterChange()
}

/** Reste affiché dans chaque bouton (0 si déjà dépassé, signalé par une icône d'alerte). */
const remainingOf = (key: TargetKey) => Math.max(0, Math.round(remaining.value?.[key] ?? 0))
const isExceeded = (key: TargetKey) => (remaining.value?.[key] ?? 0) < 0

/** Chaque recette avec ses kcal et sa répartition des macros pour une part (100 g d'une base), affichées en fin de ligne. */
const recipeOptions = computed(() =>
  listedRecipes.value
    .filter(matchesRecipeFilters)
    // Comme sur la page Recettes, la recherche porte aussi sur les tags.
    .filter(r => matchesSearch(r.title, recipeSearch.value) || (r.tags ?? []).some(t => matchesSearch(t, recipeSearch.value)))
    .map((r) => {
      const isBase = isBaseRecipe(r)
      const { kcal, carbohydrates, protein, fat } = (isBase ? buildBaseDraft(r, 100) : null) ?? buildRecipeDraft(r, 1, props.ingredientsById)
      const hasMacros = kcal > 0 || carbohydrates > 0 || protein > 0 || fat > 0
      return {
        id: r.id,
        label: r.title,
        typeLabel: r.type ? shortRecipeTypeLabel(r.type) : null,
        prepTime: r.prepTime ?? null,
        cookTime: r.cookTime ?? null,
        kcal,
        isBase,
        macros: hasMacros ? { carbohydrates, protein, fat } : null,
        slightlyOver: targetFit(r) === 'slightlyOver',
      }
    })
    .sort(byLabel)
)

/** Temps affichés sur chaque ligne, avec les icônes de la vue liste des recettes. */
const RECIPE_TIMES = [
  { key: 'prepTime', icon: 'i-lucide-clock', label: 'Préparation' },
  { key: 'cookTime', icon: 'i-lucide-cooking-pot', label: 'Cuisson' },
] as const
const RECIPE_MACROS = [
  { key: 'carbohydrates', short: 'G', label: 'Glucides', dot: 'bg-green-500' },
  { key: 'protein', short: 'P', label: 'Protéines', dot: 'bg-red-700' },
  { key: 'fat', short: 'L', label: 'Lipides', dot: 'bg-amber-500' },
] as const

/** Liste des recettes affichées, pour faire défiler jusqu'à un tirage aléatoire. */
const recipeListEl = ref<HTMLElement>()
/** Tire au sort une recette parmi celles affichées (filtres et recherche compris), en évitant de retomber sur la recette déjà choisie. */
const pickRandomRecipe = async () => {
  const candidates = recipeOptions.value.length > 1
    ? recipeOptions.value.filter(o => o.id !== recipeId.value)
    : recipeOptions.value
  const picked = candidates[Math.floor(Math.random() * candidates.length)]
  if (!picked) return
  recipeId.value = picked.id
  await nextTick()
  recipeListEl.value?.querySelector<HTMLElement>(`[data-recipe-id="${picked.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

/** Les filtres réduisent la liste ; une recette déjà choisie qui n'y correspond plus est désélectionnée. */
const onRecipeFilterChange = () => {
  if (!selectedRecipe.value || matchesRecipeFilters(selectedRecipe.value)) return
  recipeId.value = undefined
}

const toggleRecipeTypeFilter = (type: RecipeType) => {
  recipeTypeFilter.value = recipeTypeFilter.value.includes(type)
    ? recipeTypeFilter.value.filter(t => t !== type)
    : [...recipeTypeFilter.value, type]
  onRecipeFilterChange()
}

const resetRecipeFilters = () => {
  recipeTypeFilter.value = []
  recipeIngredientFilter.value = []
  recipeTagFilter.value = []
  activeTargets.value = [...ALL_TARGET_KEYS]
  seasonOnly.value = true
  showBases.value = false
  onRecipeFilterChange()
}

const toggleShowBases = () => {
  showBases.value = !showBases.value
  onRecipeFilterChange()
}

const toggleSeasonOnly = () => {
  seasonOnly.value = !seasonOnly.value
  onRecipeFilterChange()
}

/**
 * Seuls les ingrédients avec valeurs nutritionnelles sont proposés : sans elles, aucun macro n'est calculable.
 * Leurs kcal pour 100 g et leur répartition des macros sont affichées en fin de ligne.
 */
const ingredientOptions = computed(() =>
  props.ingredients
    .filter(i => i.valuesBy100
      && (ingredientCategoryFilter.value === INGREDIENT_CATEGORY_FILTER_ALL || i.category?.id === ingredientCategoryFilter.value)
      && (!ingredientSeasonOnly.value || isIngredientSeasonCompatible(i)))
    .map((i) => {
      const { calories, carbohydrates, protein, fat } = i.valuesBy100!
      return { id: i.id, label: i.label, kcalLabel: `${Math.round(calories)} kcal`, macros: { carbohydrates, protein, fat } }
    })
    .sort(byLabel)
)

/** La catégorie filtre la liste ; un aliment déjà choisi qui n'y correspond plus est désélectionné. */
const onIngredientCategoryFilterChange = () => {
  if (!selectedIngredient.value || selectedIngredient.value.category?.id === ingredientCategoryFilter.value || ingredientCategoryFilter.value === INGREDIENT_CATEGORY_FILTER_ALL) return
  ingredientId.value = undefined
}

/** Comme pour la catégorie : réactiver la saison désélectionne un aliment choisi hors saison. */
const toggleIngredientSeasonOnly = () => {
  ingredientSeasonOnly.value = !ingredientSeasonOnly.value
  if (ingredientSeasonOnly.value && selectedIngredient.value && !isIngredientSeasonCompatible(selectedIngredient.value)) ingredientId.value = undefined
}

/** Champs de recherche des menus déroulants : en `type="search"` pour qu'Android n'y propose pas sa barre de mots de passe (voir `NAME_FIELD_BASE`). */
const SEARCH_INPUT_ATTRS = { type: 'search', enterkeyhint: 'search', spellcheck: 'false', 'data-form-type': 'other', 'data-lpignore': 'true', ui: { base: NAME_FIELD_BASE } } as const

const selectedRecipe = computed(() => props.recipes.find(r => r.id === recipeId.value))
const selectedIngredient = computed(() => ingredientId.value ? props.ingredientsById.get(ingredientId.value) : undefined)

/**
 * Ordre des unités, la première étant celle par défaut (voir `ingredientUnitGroups`) : les pièces propres à l'aliment
 * (pièce, tranche, gousse), les mesures de liquide (c. à soupe…), les millilitres d'un ingrédient qui a une densité,
 * puis les grammes.
 */
const unitOptions = computed(() => {
  const ingredient = selectedIngredient.value
  const { pieces, liquids } = ingredientUnitGroups(ingredient)
  const own = [...pieces, ...liquids]
    // Une unité en ml sans densité ne se convertit pas en grammes : inutilisable pour les macros.
    .filter(([key]) => gramsForUnit(ingredient!, key) != null)
    .map(([key, u]) => ({ value: key, label: `${u.label} (${u.value} ${u.unit})` }))
  return [
    ...own,
    ...(offersMlUnit(ingredient) ? [{ value: ML_UNIT_ID, label: 'Millilitres (ml)' }] : []),
    { value: GRAMS_UNIT, label: 'Grammes (g)' },
  ]
})

const isPlainMeasure = (value: string) => value === GRAMS_UNIT || value === ML_UNIT_ID

/** 100 g ou 100 ml par défaut (base des valeurs nutritionnelles) ; 1 pour une unité (« 1 tranche »). */
const onIngredientChange = () => {
  unit.value = unitOptions.value[0]!.value
  onUnitChange()
}
const onUnitChange = () => {
  quantity.value = isPlainMeasure(unit.value) ? '100' : '1'
}

const quantityValue = computed(() => parsePositiveNumber(quantity.value))

/** Macro optionnelle : vide = 0, sinon un nombre positif ou nul. */
const macroValue = (raw: string) => raw.trim() ? parseNonNegativeNumber(raw) : 0

const productQuantityValue = computed(() => parsePositiveNumber(productQuantity.value))

/** Valeurs pour la quantité mangée ; `null` sans quantité valide ou si une valeur manque dans la fiche. */
const productMacros = computed(() => {
  if (!product.value || productQuantityValue.value === null) return null
  const readings = readingsForQuantity(product.value.per100, productQuantityValue.value)
  return isCompletePer100(readings) ? readings : null
})

/** Valeurs absentes de la fiche, nommées dans l'alerte qui invite à les compléter. */
const PER100_LABELS = { calories: 'calories', carbohydrates: 'glucides', protein: 'protéines', fat: 'lipides' } as const
const productMissing = computed(() => {
  const per100 = product.value?.per100
  if (!per100) return []
  return (Object.keys(PER100_LABELS) as (keyof typeof PER100_LABELS)[]).filter(k => per100[k] == null).map(k => PER100_LABELS[k])
})

const formatAmount = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })

/** Raccourcis de quantité : une portion et l'emballage entier, quand la fiche les donne. */
const quantityShortcuts = computed(() => {
  const p = product.value
  if (!p) return []
  const shortcuts = [
    p.serving ? { label: '1 portion', value: p.serving } : null,
    p.package ? { label: 'Emballage', value: p.package } : null,
  ]
  return shortcuts.filter(s => s !== null).map(s => ({ ...s, text: `${s.label} · ${formatAmount(s.value)} ${p.unit}` }))
})

const setProductQuantity = (value: number) => {
  productQuantity.value = String(value)
}

const onProductFound = (code: string, offProduct: OffProductDetails) => {
  const scanned = scannedProductFromOff(code, offProduct)
  product.value = scanned
  label.value = scannedProductLabel(scanned)
  productQuantity.value = String(scanned.serving ?? 100)
  submitted.value = false
}

/** Repasse en saisie libre : les valeurs connues pour la quantité choisie (100 à défaut) remplissent les champs. */
const detachProduct = () => {
  const p = product.value
  if (!p) return
  const readings = readingsForQuantity(p.per100, productQuantityValue.value ?? 100)
  const text = (n: number | null) => (n == null ? '' : String(n))
  kcal.value = text(readings.calories == null ? null : Math.round(readings.calories))
  carbohydrates.value = text(readings.carbohydrates)
  protein.value = text(readings.protein)
  fat.value = text(readings.fat)
  if (!label.value.trim()) label.value = scannedProductLabel(p)
  product.value = null
}

/** Remplace le produit : le viseur s'ouvre aussitôt ; s'il est refermé sans scan, l'onglet revient à la saisie libre. */
const scanAnotherProduct = async () => {
  product.value = null
  label.value = ''
  await nextTick()
  productScan.value?.openScanner()
}

/** Valeurs tirées d'une estimation de Claude (Scan My Meal) : signalées comme indicatives tant qu'on ne les touche pas. */
const macrosEstimated = ref(false)
/** Libellé repris de la description, raccourci pour tenir dans le calendrier. */
const ESTIMATE_LABEL_MAX = 60

const onMealEstimated = (estimate: MacroEstimate, text: string) => {
  kcal.value = String(Math.round(estimate.kcal))
  carbohydrates.value = String(Math.round(estimate.glucides))
  protein.value = String(Math.round(estimate.proteines))
  fat.value = String(Math.round(estimate.lipides))
  if (!label.value.trim()) {
    // Nom du repas reconnu par Claude quand le serveur le renvoie, sinon la description saisie.
    const source = estimate.description || text
    const firstLine = source.split('\n')[0]?.trim() ?? ''
    label.value = firstLine
      ? (firstLine.length > ESTIMATE_LABEL_MAX ? `${firstLine.slice(0, ESTIMATE_LABEL_MAX - 1).trimEnd()}…` : firstLine)
      : 'Repas estimé'
  }
  submitted.value = false
  macrosEstimated.value = true
}

watch([kcal, carbohydrates, protein, fat], () => {
  // Une valeur corrigée à la main n'est plus l'estimation : la mention disparaît.
  if (macrosEstimated.value) macrosEstimated.value = false
}, { flush: 'sync' })

const manualMacros = computed(() => {
  const values = {
    calories: parseNonNegativeNumber(kcal.value),
    protein: macroValue(protein.value),
    fat: macroValue(fat.value),
    carbohydrates: macroValue(carbohydrates.value),
  }
  return Object.values(values).some(v => v === null) ? null : values as { calories: number, protein: number, fat: number, carbohydrates: number }
})

/** Ce qui est enregistré selon l'onglet actif, `null` tant que le formulaire est incomplet ou invalide. */
const mealSource = computed<MealSource | null>(() => {
  if (mode.value === 'stock') return stockSource.value
  if (mode.value === 'recipe') {
    if (recipeId.value && isBaseSelected.value) {
      if (baseMealGramsValue.value === null) return null
      return { category: 'INGREDIENT', ingredientId: baseKey(recipeId.value), unitId: null, quantity: baseMealGramsValue.value }
    }
    if (!recipeId.value || !parts.value || baseAdjustments.value === null) return null
    const adjustments = baseAdjustments.value
    return { category: 'RECIPE', recipeId: recipeId.value, value: parts.value, ...(adjustments.length ? { baseAdjustments: adjustments } : {}) }
  }
  if (mode.value === 'ingredient') {
    if (!ingredientId.value || quantityValue.value === null) return null
    return {
      category: 'INGREDIENT',
      ingredientId: ingredientId.value,
      unitId: unit.value === GRAMS_UNIT ? null : unit.value,
      quantity: quantityValue.value,
    }
  }
  if (product.value) {
    const { per100 } = product.value
    if (!label.value.trim() || !productMacros.value || productQuantityValue.value === null || !isCompletePer100(per100)) return null
    const stored: ScannedProduct = { ...product.value, per100, quantity: productQuantityValue.value }
    return { category: 'RAW', label: label.value.trim(), ...productMacros.value, product: stored }
  }
  if (!label.value.trim() || !manualMacros.value) return null
  return { category: 'RAW', label: label.value.trim(), ...manualMacros.value }
})

/** Aperçu (kcal et macros) de ce qui sera ajouté ; `null` si le formulaire est incomplet ou si les macros ne sont pas calculables. */
const draft = computed<MenuEntryDraft | null>(() => {
  if (mode.value === 'stock') return stockSource.value ? buildStockDraft(stockSource.value, stockSource.value.value) : null
  if (mode.value === 'recipe') {
    if (selectedRecipe.value && isBaseSelected.value) {
      return baseMealGramsValue.value === null ? null : buildBaseDraft(selectedRecipe.value, baseMealGramsValue.value)
    }
    if (!selectedRecipe.value || !parts.value) return null
    return buildRecipeDraft(selectedRecipe.value, parts.value, props.ingredientsById, baseAdjustments.value ?? undefined)
  }
  if (mode.value === 'ingredient') {
    if (!selectedIngredient.value || quantityValue.value === null) return null
    return buildIngredientDraft(selectedIngredient.value, unit.value === GRAMS_UNIT ? null : unit.value, quantityValue.value)
  }
  if (product.value) {
    if (!label.value.trim() || !productMacros.value || productQuantityValue.value === null) return null
    return buildManualDraft(label.value.trim(), productMacros.value, { quantity: productQuantityValue.value, unit: product.value.unit })
  }
  if (!label.value.trim() || !manualMacros.value) return null
  return buildManualDraft(label.value.trim(), manualMacros.value)
})

const numberError = (raw: string, parse: (v: string) => number | null, required: boolean) => {
  if (!submitted.value) return undefined
  if (!raw.trim()) return required ? 'Requis' : undefined
  return parse(raw) === null ? 'Nombre invalide' : undefined
}

const isBaseGramsInvalid = computed(() => submitted.value && isBaseSelected.value && baseMealGramsValue.value === null)
const recipeError = computed(() => {
  if (submitted.value && !recipeId.value) return 'Requis'
  return isBaseGramsInvalid.value ? 'Indiquez la quantité de la base, en grammes' : undefined
})
const dishError = computed(() => submitted.value && !dishId.value ? 'Choisissez un plat' : undefined)
const ingredientError = computed(() => submitted.value && !ingredientId.value ? 'Requis' : undefined)
const quantityError = computed(() => numberError(quantity.value, parsePositiveNumber, true))
const productQuantityError = computed(() => numberError(productQuantity.value, parsePositiveNumber, true))
const labelError =computed(() => submitted.value && !label.value.trim() ? 'Requis' : undefined)
/** Aperçu de ce qui sera ajouté (mode Macros saisi à la main : la saisie elle-même fait foi). */
const showDraftPreview = computed(() => !!draft.value && (mode.value !== 'macros' || !!product.value))
const kcalError = computed(() => numberError(kcal.value, parseNonNegativeNumber, true))
const proteinError = computed(() => numberError(protein.value, parseNonNegativeNumber, false))
const fatError = computed(() => numberError(fat.value, parseNonNegativeNumber, false))
const carbohydratesError = computed(() => numberError(carbohydrates.value, parseNonNegativeNumber, false))

const closeSlideover = () => {
  open.value = false
}

const onSubmit = () => {
  submitted.value = true
  if (!mealSource.value || !draft.value) return
  emit('submit', mealSource.value)
  closeSlideover()
}
</script>

<template>
  <USlideover
    v-model:open="open"
    :title="isEditMode ? 'Modifier le repas' : 'Ajouter un repas'"
    :description="contextLabel"
    :ui="{
      content: 'sm:max-w-md',
      wrapper: 'flex-1 min-w-0',
      // Titre court : la croix reste hors du flux, pour laisser toute la largeur à la ligne des restes du jour.
      close: 'absolute',
      footer: 'gap-2',
      body: hasOwnScroll ? 'flex flex-col overflow-hidden' : 'flex flex-col',
    }"
  >
    <!-- Jour et repas, puis ce qui reste dans les objectifs du jour (les boutons du filtre n'affichent plus que la macro). -->
    <template #description>
      <!-- Une seule ligne : les restes alignés à droite ; le jour et le repas se tronquent si la place manque. -->
      <span class="flex items-baseline gap-2 whitespace-nowrap">
        <span class="min-w-0 truncate">{{ contextLabel }}</span>
        <span v-if="dayBudget" class="ml-auto shrink-0 flex items-baseline gap-1.5 text-xs tabular-nums">
          <span class="text-dimmed">Reste</span>
          <span
            v-for="target in TARGET_FILTERS"
            :key="target.key"
            :class="isExceeded(target.key) ? 'text-warning' : 'text-toned'"
            :title="`${target.label} : reste ${remainingOf(target.key)} ${target.unit}${isExceeded(target.key) ? ', objectif déjà dépassé' : ''}`"
          >{{ target.key === 'calories' ? '' : `${target.short} ` }}{{ remainingOf(target.key) }}{{ target.unit }}</span>
        </span>
      </span>
    </template>

    <template #body>
      <!-- En modes Stock et Recette, le corps ne défile pas : la liste prend la hauteur restante et défile seule. Sans hauteur minimale, pour qu'elle rétrécisse au lieu de passer sous le bandeau de stock quand la place manque. -->
      <!-- Toujours sur toute la hauteur du corps : le balayage entre onglets marche aussi dans la zone vide sous les champs. -->
      <div
        class="flex-1 flex flex-col"
        :class="hasOwnScroll ? 'min-h-0 gap-3' : 'gap-5'"
        @touchstart.passive="onTouchStart"
        @touchend.passive="onTouchEnd"
      >
        <UTabs
          v-model="mode"
          :items="tabs"
          :content="false"
          variant="pill"
          size="sm"
          class="w-full"
        />

        <UFormField
          v-if="mode === 'stock'"
          label="Plat du stock"
          :error="isInitialDishGone ? undefined : dishError"
          :hint="`${stockOptions.filter(o => !o.isPlanned).length} disponible${stockOptions.filter(o => !o.isPlanned).length > 1 ? 's' : ''}`"
          help="Déjà préparé : il ne compte ni dans « Cuisiner », ni dans la liste de courses."
          :ui="{ root: 'flex-1 min-h-0 flex flex-col', container: 'flex-1 min-h-0 flex flex-col' }"
        >
          <UAlert
            v-if="isInitialDishGone"
            color="neutral"
            variant="subtle"
            icon="i-lucide-archive-x"
            :title="`« ${initialStock?.label} » n'est plus dans le stock`"
            description="Le repas garde ses valeurs ; choisissez un autre plat pour le remplacer."
            class="mb-2"
          />
          <div
            role="radiogroup"
            aria-label="Plats du stock"
            class="flex-1 min-h-0 overflow-y-auto overscroll-contain rounded-lg border border-default divide-y divide-default"
          >
            <button
              v-for="option in stockOptions"
              :key="option.dish.id"
              type="button"
              role="radio"
              :aria-checked="dishId === option.dish.id"
              :disabled="option.isPlanned"
              class="w-full flex items-start gap-3 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:cursor-not-allowed"
              :class="dishId === option.dish.id && !option.isPlanned ? 'bg-primary/10' : option.isPlanned ? 'opacity-60' : 'hover:bg-elevated/60'"
              @click="selectDish(option.dish.id)"
            >
              <UIcon :name="option.storage.icon" class="mt-0.5 size-4 shrink-0" :class="dishId === option.dish.id && !option.isPlanned ? 'text-primary' : 'text-muted'" :title="option.storage.label" aria-hidden="true" />
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="flex items-center gap-2 min-w-0">
                  <span class="truncate text-sm font-medium" :class="dishId === option.dish.id && !option.isPlanned ? 'text-primary' : 'text-highlighted'">{{ option.dish.label }}</span>
                  <span class="sr-only">, {{ option.storage.label }}</span>
                  <span class="ml-auto flex items-center gap-1.5 shrink-0">
                    <span class="text-sm font-semibold text-highlighted tabular-nums">{{ option.kcal }}</span>
                    <span class="text-xs text-dimmed">kcal</span>
                    <MacroPie v-bind="option.macros" size-class="size-4" />
                  </span>
                </span>
                <span class="flex items-center gap-1.5 min-w-0 text-xs tabular-nums">
                  <span v-if="option.isPlanned" class="flex items-center gap-1 text-info">
                    <UIcon name="i-lucide-calendar-clock" class="size-3 shrink-0" aria-hidden="true" />
                    Prêt le {{ formatDishDay(option.dish.preparedOn) }}
                  </span>
                  <template v-else>
                    <span class="font-semibold text-muted">{{ formatParts(option.available) }}</span>
                    <span aria-hidden="true" class="text-dimmed">·</span>
                    <span class="text-dimmed">
                      {{ option.dish.thawedOn ? `décongelé le ${formatDishDay(option.dish.thawedOn)}` : `préparé le ${formatDishDay(option.dish.preparedOn)}` }}
                    </span>
                    <span v-if="option.isStale" class="flex items-center gap-0.5 text-warning">
                      <UIcon name="i-lucide-clock-alert" class="size-3 shrink-0" aria-hidden="true" />
                      à consommer vite
                    </span>
                  </template>
                </span>
                <span v-if="option.dish.comment" class="truncate text-xs text-muted">{{ option.dish.comment }}</span>
              </span>
            </button>
            <div v-if="!stockOptions.length" class="flex flex-col items-center gap-2 px-3 py-8 text-center">
              <UIcon name="i-lucide-archive" class="size-6 text-dimmed" aria-hidden="true" />
              <p class="text-sm text-muted">
                Aucun plat en stock.
              </p>
              <ULink to="/dashboard/stock" class="text-sm font-medium text-primary hover:underline">
                Ajouter un plat au stock
              </ULink>
            </div>
          </div>
        </UFormField>

        <template v-else-if="mode === 'recipe'">
          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between gap-3">
              <!-- En-tête cliquable : replie ou déplie le bloc des filtres (ouvert par défaut). -->
              <button
                type="button"
                class="flex items-center gap-1 text-sm font-medium text-default rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                :aria-expanded="filtersOpen"
                aria-controls="recipe-filters"
                @click="filtersOpen = !filtersOpen"
              >
                <UIcon name="i-lucide-chevron-down" class="size-4 shrink-0 transition-transform" :class="!filtersOpen && '-rotate-90'" aria-hidden="true" />
                Filtres
              </button>
              <!-- Toujours rendu, seulement masqué sans filtre actif : sa hauteur est réservée et la mise en page ne bouge pas quand il apparaît. -->
              <UTooltip text="Réinitialiser les filtres" :disabled="!hasRecipeFilters">
                <UButton
                  icon="i-lucide-funnel-x"
                  aria-label="Réinitialiser les filtres"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :class="!hasRecipeFilters && 'invisible'"
                  :disabled="!hasRecipeFilters"
                  :aria-hidden="!hasRecipeFilters"
                  @click="resetRecipeFilters"
                />
              </UTooltip>
            </div>
            <div v-show="filtersOpen" id="recipe-filters" class="flex flex-col gap-3">
              <!--
                Objectifs du jour puis types de plat, dans une même grille : une colonne d'icônes (cible, repas, ingrédients et tags),
                puis 4 colonnes qui prennent chacune la largeur de leur bouton le plus large (puis partagent le reste),
                pour que les deux rangées s'alignent verticalement. En mobile, boutons plus compacts pour tenir sur 343 px.
              -->
              <div class="grid grid-cols-[max-content_repeat(4,minmax(max-content,1fr))] gap-1 rounded-lg bg-elevated p-1">
                <!-- Un bouton par objectif, tous actifs par défaut ; chacun affiche ce qui reste dans la journée. -->
                <div v-if="dayBudget" role="group" aria-label="Rester dans les objectifs du jour" class="col-span-5 grid grid-cols-subgrid">
                  <span class="flex items-center justify-center px-0.5 text-muted" title="Cible"><UIcon name="i-lucide-crosshair" class="size-4" aria-hidden="true" /></span>
                  <UButton
                    v-for="target in TARGET_FILTERS"
                    :key="target.key"
                    :color="activeTargets.includes(target.key) ? 'primary' : 'neutral'"
                    :variant="activeTargets.includes(target.key) ? 'subtle' : 'outline'"
                    size="xs"
                    :aria-pressed="activeTargets.includes(target.key)"
                    :aria-label="`${target.label} : reste ${remainingOf(target.key)} ${target.unit}${isExceeded(target.key) ? ', objectif déjà dépassé' : ''}`"
                    class="h-8 justify-center gap-0.5 sm:gap-1 px-1 sm:px-1.5 text-[10px] sm:text-xs tabular-nums whitespace-nowrap"
                    @click="toggleTarget(target.key)"
                  >
                    <!-- Nom de la macro (les restes sont dans l'en-tête), précédé d'une alerte quand l'objectif est déjà dépassé. -->
                    <UIcon v-if="isExceeded(target.key)" name="i-lucide-triangle-alert" class="size-3 shrink-0 text-warning" aria-hidden="true" />
                    {{ target.label }}
                  </UButton>
                </div>
                <!-- Plusieurs types peuvent être actifs à la fois. -->
                <div role="group" aria-label="Filtrer par type de plat" class="col-span-5 grid grid-cols-subgrid">
                  <span class="flex items-center justify-center px-0.5 text-muted" title="Repas"><UIcon name="i-lucide-utensils" class="size-4" aria-hidden="true" /></span>
                  <UButton
                    v-for="option in recipeTypeFilterOptions"
                    :key="option.value"
                    :label="option.label"
                    :color="recipeTypeFilter.includes(option.value) ? 'primary' : 'neutral'"
                    :variant="recipeTypeFilter.includes(option.value) ? 'subtle' : 'outline'"
                    size="xs"
                    :aria-pressed="recipeTypeFilter.includes(option.value)"
                    class="h-8 justify-center px-1 sm:px-1.5 text-[10px] sm:text-xs whitespace-nowrap"
                    @click="toggleRecipeTypeFilter(option.value)"
                  />
                </div>
                <!-- Ingrédients et tags (un seul menu), puis saison : l'icône dans la colonne des libellés, le champ et la saison alignés sur les 4 colonnes de boutons.
                     Une recette doit contenir tous les ingrédients et porter tous les tags choisis. -->
                <div class="col-span-5 grid grid-cols-subgrid">
                  <span class="flex items-center justify-center px-0.5 text-muted" title="Ingrédients et tags"><UIcon name="i-lucide-list-filter" class="size-4" aria-hidden="true" /></span>
                  <div class="col-span-4 flex items-center gap-1">
                    <USelectMenu
                      v-model="recipeContentFilter"
                      :items="recipeContentFilterItems"
                      value-key="value"
                      multiple
                      placeholder="Tous les ingrédients et tags"
                      :search-input="{ ...SEARCH_INPUT_ATTRS, placeholder: 'Rechercher un ingrédient, une base ou un tag...' }"
                      aria-label="Filtrer par ingrédient, par base ou par tag"
                      class="flex-1 min-w-0"
                      @update:model-value="onRecipeFilterChange"
                    >
                      <template #item-trailing="{ item }">
                        <span v-if="(item as { count?: number }).count" class="text-xs text-dimmed tabular-nums">{{ (item as { count?: number }).count }}</span>
                      </template>
                    </USelectMenu>
                    <!-- Saison, actif par défaut : même bouton que sur la page Ingrédients. -->
                    <UTooltip text="Uniquement les recettes de saison">
                      <UButton
                        :color="seasonOnly ? 'primary' : 'neutral'"
                        :variant="seasonOnly ? 'subtle' : 'outline'"
                        icon="i-lucide-leaf"
                        aria-label="Uniquement les recettes sans aliment hors saison"
                        :aria-pressed="seasonOnly"
                        @click="toggleSeasonOnly"
                      />
                    </UTooltip>
                    <!-- Recettes de base, masquées par défaut. -->
                    <UTooltip v-if="hasAnyBase" text="Afficher aussi les recettes de base">
                      <UButton
                        :color="showBases ? 'primary' : 'neutral'"
                        :variant="showBases ? 'subtle' : 'outline'"
                        icon="i-lucide-cooking-pot"
                        aria-label="Afficher aussi les recettes de base"
                        :aria-pressed="showBases"
                        @click="toggleShowBases"
                      />
                    </UTooltip>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <UFormField
            label="Recette"
            :error="recipeError"
            :hint="`${recipeOptions.length} recette${recipeOptions.length > 1 ? 's' : ''}`"
            :ui="{ root: 'flex-1 min-h-0 flex flex-col', container: 'flex-1 min-h-0 flex flex-col' }"
          >
            <!-- Recherche textuelle seule (pas de liste déroulante), puis les résultats en liste, comme la vue liste des recettes. -->
            <div class="flex-1 min-h-0 flex flex-col gap-2">
              <div class="flex items-center gap-2">
                <UInput
                  v-model="recipeSearch"
                  type="search"
                  enterkeyhint="search"
                  autocomplete="off"
                  spellcheck="false"
                  data-form-type="other"
                  data-lpignore="true"
                  icon="i-lucide-search"
                  placeholder="Rechercher une recette..."
                  aria-label="Rechercher une recette"
                  size="md"
                  variant="outline"
                  class="flex-1 min-w-0"
                />
                <UTooltip text="Recette au hasard">
                  <UButton
                    color="neutral"
                    variant="outline"
                    size="md"
                    icon="i-lucide-dices"
                    aria-label="Choisir une recette au hasard parmi celles affichées"
                    :disabled="!recipeOptions.length"
                    @click="pickRandomRecipe"
                  />
                </UTooltip>
              </div>
              <div
                ref="recipeListEl"
                role="radiogroup"
                aria-label="Recettes"
                class="flex-1 min-h-0 overflow-y-auto overscroll-contain rounded-lg border border-default divide-y divide-default"
              >
                <button
                  v-for="option in recipeOptions"
                  :key="option.id"
                  :data-recipe-id="option.id"
                  type="button"
                  role="radio"
                  :aria-checked="recipeId === option.id"
                  class="w-full flex flex-col gap-1 px-3 py-2 text-left select-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  :class="recipeId === option.id ? 'bg-primary/10' : option.slightlyOver ? 'bg-warning/10 hover:bg-warning/15' : 'hover:bg-elevated/60'"
                  :aria-describedby="'recipe-row-hint'"
                  style="-webkit-touch-callout: none"
                  @click="onRowClick(option.id)"
                  @pointerdown="onRowPointerDown(option.id, $event)"
                  @pointermove="onRowPointerMove"
                  @pointerup="cancelPress"
                  @pointerleave="cancelPress"
                  @pointercancel="cancelPress"
                  @contextmenu.prevent="onRowContextMenu(option.id)"
                  @keydown.enter.shift.prevent="viewRecipe(option.id)"
                >
                  <span class="flex items-center gap-2 min-w-0">
                    <span class="truncate text-sm font-medium" :class="recipeId === option.id ? 'text-primary' : 'text-highlighted'">{{ option.label }}</span>
                    <span v-if="option.slightlyOver" class="sr-only">, dépasse légèrement un objectif du jour</span>
                    <!-- Déjà des parts prêtes dans le stock : pas besoin de la recuisiner. -->
                    <span
                      v-if="stockByRecipe.get(option.id)"
                      class="flex items-center gap-0.5 shrink-0 rounded-sm bg-primary/10 px-1 py-px text-xs font-semibold text-primary tabular-nums"
                      :title="`${formatParts(stockByRecipe.get(option.id)!.parts)} en stock`"
                    >
                      <UIcon name="i-lucide-archive" class="size-3 shrink-0" aria-hidden="true" />
                      {{ stockByRecipe.get(option.id)!.parts.toLocaleString('fr-FR') }}
                      <span class="sr-only">{{ stockByRecipe.get(option.id)!.parts > 1 ? 'parts' : 'part' }} en stock</span>
                    </span>
                    <span v-if="option.macros" class="ml-auto flex items-center gap-1.5 shrink-0">
                      <span class="text-sm font-semibold text-highlighted tabular-nums">{{ option.kcal }}</span>
                      <span class="text-xs text-dimmed">kcal<template v-if="option.isBase"> /100 g</template></span>
                      <MacroPie v-bind="option.macros" size-class="size-4" />
                    </span>
                  </span>
                  <span class="flex items-center gap-3 min-w-0 text-xs">
                    <span class="flex items-center gap-1.5 min-w-0 text-muted">
                      <span v-if="option.typeLabel" class="truncate">{{ option.typeLabel }}</span>
                      <template v-if="option.prepTime != null || option.cookTime != null">
                        <span v-if="option.typeLabel" aria-hidden="true" class="text-dimmed">·</span>
                        <template v-for="time in RECIPE_TIMES" :key="time.key">
                          <span v-if="option[time.key] != null" class="flex items-center gap-0.5 shrink-0 tabular-nums">
                            <UIcon :name="time.icon" class="size-3 shrink-0" aria-hidden="true" />
                            <span class="sr-only">{{ time.label }}</span>
                            {{ option[time.key] }} min
                          </span>
                        </template>
                      </template>
                    </span>
                    <span class="ml-auto flex items-center gap-2 shrink-0 text-muted">
                      <template v-if="option.macros">
                        <span v-for="macro in RECIPE_MACROS" :key="macro.key" class="flex items-center gap-1 tabular-nums">
                          <span class="size-1.5 rounded-full shrink-0" :class="macro.dot" />
                          <span class="sr-only">{{ macro.label }}</span>
                          <span aria-hidden="true">{{ macro.short }}</span>
                          {{ Math.round(option.macros[macro.key]) }}
                        </span>
                      </template>
                      <span v-else class="text-dimmed">Valeurs non renseignées</span>
                    </span>
                  </span>
                </button>
                <p id="recipe-row-hint" class="sr-only">Maj+Entrée pour afficher la fiche de la recette.</p>
                <p v-if="!recipeOptions.length" class="px-3 py-6 text-center text-sm text-muted">
                  Aucune recette ne correspond.
                </p>
              </div>
            </div>
          </UFormField>

          <!-- La recette choisie a des parts prêtes dans le stock : les prendre plutôt que la recuisiner. -->
          <!-- Bandeau compact sur une ligne, pour laisser le plus de hauteur possible à la liste. -->
          <div
            v-if="selectedRecipeStock"
            role="status"
            class="shrink-0 flex items-center gap-2 rounded-md bg-primary/10 ring ring-inset ring-primary/25 py-1.5 pl-2.5 pr-1.5 text-xs text-primary"
          >
            <UIcon name="i-lucide-archive" class="size-4 shrink-0" aria-hidden="true" />
            <span class="min-w-0 truncate">
              <span class="font-semibold">{{ formatParts(selectedRecipeStock.parts) }} en stock</span>
              · {{ selectedRecipeStock.dishes > 1 ? `${selectedRecipeStock.dishes} plats` : `préparé le ${formatDishDay(selectedRecipeStock.oldest.dish.preparedOn)}` }}
            </span>
            <UButton
              color="primary"
              variant="solid"
              size="xs"
              label="Prendre"
              aria-label="Prendre dans le stock"
              class="ml-auto shrink-0"
              @click="takeFromStock"
            />
          </div>

          <!--
            Bases du plat (pickles, sauce) : une ligne par base, toujours visible, avec la quantité prévue par la recette et
            celle réellement mangée ; le « + » de la première ligne ajoute une base absente de la recette.
          -->
          <section
            v-if="selectedRecipe && !isBaseSelected && (baseRows.length || hasAnyBase)"
            aria-label="Bases du repas"
            class="shrink-0 max-h-24 overflow-y-auto overscroll-contain rounded-md ring ring-inset ring-default divide-y divide-default"
          >
            <div
              v-for="row in baseRows"
              :key="row.recipeId"
              class="flex items-start gap-1.5 px-2 py-1"
            >
              <UIcon
                name="i-lucide-cooking-pot"
                class="mt-1 size-3.5 shrink-0"
                :class="row.edited ? 'text-primary' : 'text-muted'"
                aria-hidden="true"
              />
              <!-- La quantité prévue par la recette ne tient pas sur la ligne : elle reste au survol. -->
              <p
                class="min-w-0 flex-1 truncate pt-0.5 text-xs font-medium"
                :class="row.edited ? 'text-primary' : 'text-highlighted'"
                :title="row.plannedLabel ? `${row.label} : ${row.plannedLabel} prévu par la recette` : `${row.label} : ajoutée à ce repas`"
              >
                {{ row.label }}
              </p>
              <UFormField class="w-14 shrink-0" :error="baseQuantityError(row)" :ui="{ error: 'mt-0.5 text-xs' }">
                <UInput
                  :model-value="row.value.quantity"
                  type="search"
                  inputmode="decimal"
                  enterkeyhint="done"
                  autocomplete="off"
                  spellcheck="false"
                  data-form-type="other"
                  data-lpignore="true"
                  placeholder="qté"
                  :aria-label="`Quantité de ${row.label} mangée`"
                  size="xs"
                  variant="outline"
                  class="w-full"
                  :ui="{ base: `${NAME_FIELD_BASE} tabular-nums` }"
                  @update:model-value="(value) => setBaseValue(row, { quantity: String(value) })"
                />
              </UFormField>
              <USelectMenu
                v-if="row.unitOptions.length > 1"
                :model-value="row.value.unit"
                :items="row.unitOptions"
                value-key="value"
                :search-input="false"
                :aria-label="`Unité de ${row.label}`"
                size="xs"
                :content="{ align: 'end' }"
                :ui="{ content: 'w-max min-w-(--reka-combobox-trigger-width)' }"
                class="w-20 shrink-0"
                @update:model-value="(value) => setBaseValue(row, { unit: String(value) })"
              >
                <!-- Fermé, l'unité en court (« g », « part ») ; la liste ouverte garde le détail en grammes. -->
                <span class="truncate">{{ row.unitOptions.find(option => option.value === row.value.unit)?.short }}</span>
              </USelectMenu>
              <!-- Même largeur que le choix d'unité : les champs de quantité restent alignés d'une ligne à l'autre. -->
              <span v-else class="w-20 shrink-0 pt-0.5 text-xs text-dimmed">g</span>
              <!-- Colonne de 24 px, la même que le « + » de la dernière ligne : les icônes s'alignent. -->
              <div class="flex size-6 shrink-0 items-center justify-center">
                <UButton
                  :icon="row.planned ? 'i-lucide-undo-2' : 'i-lucide-x'"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :class="row.planned && !row.edited && 'invisible'"
                  :aria-label="row.planned ? `Revenir à la quantité de la recette pour ${row.label}` : `Retirer ${row.label} du repas`"
                  :title="row.planned ? 'Revenir à la recette' : 'Retirer'"
                  @click="resetBase(row)"
                />
              </div>
            </div>
            <!--
              Ajout d'une base absente de la recette, en dernière ligne : son « + » tombe dans la colonne des flèches
              « Revenir à la recette ». Sans base dans la recette, c'est la seule ligne.
            -->
            <div v-if="addableBases.length || !baseRows.length" class="flex items-start gap-1.5 px-2 py-1">
              <UIcon name="i-lucide-cooking-pot" class="mt-1 size-3.5 shrink-0 text-muted" aria-hidden="true" />
              <p class="min-w-0 flex-1 truncate pt-0.5 text-xs text-dimmed">
                <template v-if="baseRows.length">Ajouter une sauce, des pickles…</template>
                <template v-else><span class="font-medium text-highlighted">Bases</span> · ajouter une sauce, des pickles…</template>
              </p>
              <div v-if="addableBases.length" class="flex size-6 shrink-0 items-center justify-center">
                <USelectMenu
                  v-model="baseToAdd"
                  :items="addableBases"
                  value-key="id"
                  :search-input="{ ...SEARCH_INPUT_ATTRS, placeholder: 'Rechercher une base...' }"
                  icon="i-lucide-plus"
                  size="xs"
                  variant="ghost"
                  aria-label="Ajouter une base au repas"
                  title="Ajouter une base"
                  :content="{ align: 'end' }"
                  :ui="{ base: 'size-6 justify-center p-0', leading: 'static p-0', placeholder: 'hidden', trailing: 'hidden', content: 'w-max min-w-56' }"
                  class="size-6 shrink-0"
                  @update:model-value="addBase"
                />
              </div>
            </div>
          </section>
        </template>

        <template v-else-if="mode === 'ingredient'">
          <UFormField label="Catégorie">
            <USelectMenu
              v-model="ingredientCategoryFilter"
              :items="ingredientCategoryFilterOptions"
              value-key="value"
              :search-input="false"
              icon="i-lucide-shapes"
              class="w-full"
              @update:model-value="onIngredientCategoryFilterChange"
            />
          </UFormField>
          <UFormField label="Aliment" :error="ingredientError">
            <div class="flex gap-2">
              <USelectMenu
                v-model="ingredientId"
                :items="ingredientOptions"
                value-key="id"
                placeholder="Choisir un aliment..."
                :search-input="{ ...SEARCH_INPUT_ATTRS, placeholder: 'Rechercher...' }"
                icon="i-lucide-carrot"
                class="min-w-0 flex-1"
                @update:model-value="onIngredientChange"
              >
                <template #item-trailing="{ item }">
                  <span class="text-xs text-dimmed tabular-nums">{{ item.kcalLabel }}</span>
                  <MacroPie v-bind="item.macros" />
                </template>
              </USelectMenu>
              <!-- Saison, actif par défaut : même bouton que pour les recettes. -->
              <UTooltip text="Uniquement les aliments de saison">
                <UButton
                  :color="ingredientSeasonOnly ? 'primary' : 'neutral'"
                  :variant="ingredientSeasonOnly ? 'subtle' : 'outline'"
                  icon="i-lucide-leaf"
                  aria-label="Uniquement les aliments de saison"
                  :aria-pressed="ingredientSeasonOnly"
                  @click="toggleIngredientSeasonOnly"
                />
              </UTooltip>
            </div>
          </UFormField>
          <div class="grid grid-cols-2 gap-4">
            <UFormField label="Quantité" :error="quantityError">
              <UInput v-model="quantity" type="search" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" placeholder="100" size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
            </UFormField>
            <UFormField label="Unité">
              <USelectMenu
                v-model="unit"
                :items="unitOptions"
                value-key="value"
                :search-input="false"
                class="w-full"
                @update:model-value="onUnitChange"
              />
            </UFormField>
          </div>
        </template>

        <template v-else-if="product">
          <!-- Fiche figée du produit scanné : ses valeurs pour 100, base du calcul des macros. -->
          <div class="flex items-start gap-3 rounded-lg border border-default p-3">
            <!-- Fond blanc fixe, même en sombre : les photos Open Food Facts sont détourées sur blanc. -->
            <div v-if="product.imageUrl && !productImageFailed" class="grid size-14 shrink-0 place-items-center overflow-hidden rounded-md border border-default bg-white p-0.5">
              <img
                :src="product.imageUrl"
                alt=""
                class="max-h-full max-w-full object-contain"
                referrerpolicy="no-referrer"
                @error="productImageFailed = true"
              >
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <p class="line-clamp-2 text-sm font-semibold text-highlighted" :class="!product.name && 'text-dimmed'">
                {{ product.name || 'Nom non renseigné' }}
              </p>
              <p class="truncate text-xs text-muted tabular-nums">
                {{ [product.brand, `EAN ${product.ean}`].filter(Boolean).join(' · ') }}
              </p>
              <p class="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted tabular-nums">
                <span class="font-semibold text-highlighted">{{ product.per100.calories == null ? '—' : formatAmount(product.per100.calories) }} kcal</span>
                <span v-for="macro in RECIPE_MACROS" :key="macro.key" class="flex items-center gap-1">
                  <span class="size-1.5 rounded-full" :class="product.per100[macro.key] == null ? 'bg-accented' : macro.dot" />
                  <span class="sr-only">{{ macro.label }}</span>
                  <span aria-hidden="true">{{ macro.short }}</span>
                  {{ product.per100[macro.key] == null ? '—' : formatAmount(product.per100[macro.key]!) }}
                </span>
                <span class="text-dimmed">pour 100 {{ product.unit }}</span>
              </p>
            </div>
          </div>

          <UAlert
            v-if="productMissing.length"
            color="warning"
            variant="subtle"
            icon="i-lucide-circle-alert"
            :title="`Open Food Facts ne renseigne pas : ${productMissing.join(', ')}`"
            description="Complétez ces valeurs depuis l’étiquette pour ajouter ce produit."
            :actions="[{ label: 'Compléter à la main', color: 'warning', variant: 'outline', icon: 'i-lucide-pencil', onClick: detachProduct }]"
          />

          <UFormField label="Libellé" :error="labelError">
            <UInput v-model="label" type="search" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" autocapitalize="sentences" size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
          </UFormField>

          <UFormField label="Quantité mangée" :error="productQuantityError">
            <div class="flex flex-col gap-2">
              <div v-if="quantityShortcuts.length" class="flex flex-wrap gap-1.5">
                <UButton
                  v-for="shortcut in quantityShortcuts"
                  :key="shortcut.label"
                  size="xs"
                  color="neutral"
                  :variant="productQuantityValue === shortcut.value ? 'solid' : 'outline'"
                  class="tabular-nums"
                  :aria-pressed="productQuantityValue === shortcut.value"
                  @click="setProductQuantity(shortcut.value)"
                >
                  {{ shortcut.text }}
                </UButton>
              </div>
              <UInput
                v-model="productQuantity"
                type="search"
                inputmode="decimal"
                enterkeyhint="done"
                autocomplete="off"
                spellcheck="false"
                data-form-type="other"
                data-lpignore="true"
                placeholder="100"
                size="md"
                variant="outline"
                class="w-full"
                :ui="{ base: `${NAME_FIELD_BASE} tabular-nums`, trailing: 'pe-3' }"
              >
                <template #trailing>
                  <span class="text-sm text-muted">{{ product.unit }}</span>
                </template>
              </UInput>
            </div>
          </UFormField>
        </template>

        <template v-else>
          <ProductBarcodeLookup ref="productScan" @found="onProductFound" />
          <MealEstimateLookup @estimated="onMealEstimated" />
          <USeparator label="ou saisissez les valeurs" :ui="{ label: 'text-xs text-dimmed font-normal' }" />
          <p v-if="macrosEstimated" class="-mb-2 flex items-center gap-1.5 text-xs text-muted">
            <UIcon name="i-lucide-sparkles" class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            Estimation de Claude, indicative : ajustez les valeurs si besoin.
          </p>
          <UFormField label="Libellé" :error="labelError">
            <UInput v-model="label" type="search" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" autocapitalize="sentences" placeholder="ex : Restaurant, barre protéinée..." size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
          </UFormField>
          <UFormField label="Calories (kcal)" :error="kcalError">
            <UInput v-model="kcal" type="search" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" placeholder="ex : 450" size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
          </UFormField>
          <div class="grid grid-cols-3 gap-4">
            <UFormField label="Glucides (g)" :error="carbohydratesError">
              <UInput v-model="carbohydrates" type="search" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" placeholder="0" size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
            </UFormField>
            <UFormField label="Protéines (g)" :error="proteinError">
              <UInput v-model="protein" type="search" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" placeholder="0" size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
            </UFormField>
            <UFormField label="Lipides (g)" :error="fatError">
              <UInput v-model="fat" type="search" inputmode="decimal" enterkeyhint="done" autocomplete="off" spellcheck="false" data-form-type="other" data-lpignore="true" placeholder="0" size="md" variant="outline" class="w-full" :ui="{ base: NAME_FIELD_BASE }" />
            </UFormField>
          </div>
        </template>

        <div v-if="mode === 'macros' && product" class="flex flex-wrap items-center justify-center gap-x-1 text-xs text-muted">
          <UButton color="neutral" variant="link" size="xs" class="px-0.5 font-medium text-toned" @click="detachProduct">
            Saisir à la main
          </UButton>
          <span aria-hidden="true" class="text-dimmed">·</span>
          <UButton color="neutral" variant="link" size="xs" class="px-0.5 font-medium text-toned" @click="scanAnotherProduct">
            Scanner un autre produit
          </UButton>
        </div>
      </div>
    </template>

    <template #footer>
      <!-- Aperçu de ce qui sera ajouté (mode Macros saisi à la main : la saisie elle-même fait foi), sur la même ligne que les parts et l'ajout ; la fermeture passe par la croix de l'en-tête. -->
      <!--
        Sur deux lignes (kcal, puis macros) pour rester étroit et entièrement lisible à côté des parts et de l'ajout.
        Toujours rendu, seulement masqué sans aperçu, et de largeur fixe : la barre ne bouge pas quand il apparaît ou que les valeurs changent.
      -->
      <p
        class="w-28 shrink-0 flex flex-col rounded-md bg-elevated px-2 py-1 leading-tight whitespace-nowrap tabular-nums"
        :class="!showDraftPreview && 'invisible'"
        :aria-hidden="!showDraftPreview"
      >
        <span class="text-sm font-semibold text-highlighted">{{ draft?.kcal ?? 0 }} kcal</span>
        <MenuMacroLabels :carbohydrates="draft?.carbohydrates ?? 0" :protein="draft?.protein ?? 0" :fat="draft?.fat ?? 0" class="text-xs" />
      </p>
      <!-- Parts prises dans le plat du stock, sans dépasser ce qui reste. -->
      <div
        v-if="mode === 'stock' && selectedStock"
        role="group"
        aria-label="Nombre de parts"
        class="ml-auto shrink-0 flex items-center gap-1 rounded-md ring ring-inset ring-accented"
        :title="`Reste ${formatParts(selectedStock.available)} en stock`"
      >
        <UButton
          icon="i-lucide-minus"
          color="neutral"
          variant="link"
          size="md"
          aria-label="Retirer une demi-part"
          :disabled="stockParts <= PARTS_STEP"
          @click="stepStockParts(-1)"
        />
        <span class="w-18 text-center text-sm font-medium text-highlighted tabular-nums whitespace-nowrap" aria-live="polite">
          {{ formatParts(stockParts) }}
        </span>
        <UButton
          icon="i-lucide-plus"
          color="neutral"
          variant="link"
          size="md"
          aria-label="Ajouter une demi-part"
          :disabled="stockParts >= selectedStock.available - PARTS_EPSILON"
          @click="stepStockParts(1)"
        />
      </div>
      <!-- Base mangée seule : des grammes à saisir, à la place du nombre de parts. -->
      <UInput
        v-else-if="mode === 'recipe' && isBaseSelected"
        v-model="baseMealGrams"
        type="search"
        inputmode="decimal"
        enterkeyhint="done"
        autocomplete="off"
        spellcheck="false"
        data-form-type="other"
        data-lpignore="true"
        placeholder="100"
        aria-label="Quantité en grammes"
        :aria-invalid="isBaseGramsInvalid"
        :color="isBaseGramsInvalid ? 'error' : 'primary'"
        :highlight="isBaseGramsInvalid"
        size="md"
        variant="outline"
        class="ml-auto w-24 shrink-0"
        :ui="{ base: `${NAME_FIELD_BASE} tabular-nums`, trailing: 'pointer-events-none' }"
      >
        <template #trailing>
          <span class="text-sm text-dimmed">g</span>
        </template>
      </UInput>
      <!-- Nombre de parts (mode Recette, une fois la recette choisie), juste avant le bouton d'ajout ; sans champ de saisie, aucun clavier ne s'ouvre sur mobile. -->
      <div
        v-else-if="mode === 'recipe' && selectedRecipe"
        role="group"
        aria-label="Nombre de parts"
        class="ml-auto shrink-0 flex items-center gap-1 rounded-md ring ring-inset ring-accented"
        :title="`La recette fait ${selectedRecipe.persons ?? 1} part(s)`"
      >
        <UButton
          icon="i-lucide-minus"
          color="neutral"
          variant="link"
          size="md"
          aria-label="Retirer une demi-part"
          :disabled="parts <= PARTS_STEP"
          @click="stepParts(-1)"
        />
        <span class="w-18 text-center text-sm font-medium text-highlighted tabular-nums whitespace-nowrap" aria-live="polite">
          {{ parts.toLocaleString('fr-FR') }} part{{ parts > 1 ? 's' : '' }}
        </span>
        <UButton
          icon="i-lucide-plus"
          color="neutral"
          variant="link"
          size="md"
          aria-label="Ajouter une demi-part"
          @click="stepParts(1)"
        />
      </div>
      <UButton
        :label="isEditMode ? 'Enregistrer' : 'Ajouter'"
        color="primary"
        :icon="isEditMode ? 'i-lucide-check' : 'i-lucide-plus'"
        class="shrink-0"
        :class="!((mode === 'stock' && selectedStock) || (mode === 'recipe' && selectedRecipe)) && 'ml-auto'"
        @click="onSubmit"
      />
    </template>
  </USlideover>

  <!-- Fiche de la recette (appui prolongé), au-dessus de la modale ; ses quantités suivent les parts (ou les grammes d'une base) choisies. -->
  <RecipeDetailSlideover
    v-model:open="recipeDetailOpen"
    :recipe="viewedRecipe"
    :ingredients-by-id="ingredientsById"
    :parts="viewedParts"
    :base-adjustments="viewedRecipe?.id === recipeId ? baseAdjustments : null"
  />
</template>
