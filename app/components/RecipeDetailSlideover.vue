<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { deleteField, doc, Timestamp, updateDoc, type DocumentReference } from 'firebase/firestore'
import type { Recipe, RecipeIngredientLine } from '~/types/recipe'
import type { Ingredient } from '~/types/ingredient'
import { isBaseRecipe, recipeTypeIcon, recipeTypeLabel } from '~/utils/recipeType'
import { baseIdOfKey, baseKey, lineBaseId, lineSourceKey } from '~/utils/recipeLineSource'
import type { MealBaseAdjustment } from '~/types/meal'
import { adjustmentsAfterBaseSwaps } from '~/utils/mealBaseAdjustments'
import { baseYield, basesContaining, linesGrams, recipesUsingBase } from '~/utils/recipeBases'
import { recipeDifficultyColor, recipeDifficultyLabel } from '~/utils/recipeDifficulty'
import { describeRecipeLine, macrosForRecipe } from '~/utils/recipeNutrition'
import { formatKitchenGrams, nearestUnitLabel, roundKitchenGrams, swapForLine } from '~/utils/ingredientSwap'
import { useDocument } from 'vuefire'
import type { Book } from '~/types/book'
import { bookAuthorsLabel, bookSourceLabel, formatBookPage } from '~/utils/books'

const props = defineProps<{
  recipe: Recipe | null
  /** Catalogue d'ingrédients (privés + publics) pour résoudre les noms, quantités et macros des lignes. */
  ingredientsById: Map<string, Ingredient>
  /** Parts à préparer (ex. celles d'un repas) : les quantités d'ingrédients sont recalculées. Absent = parts de la recette. */
  parts?: number | null
  /** Bases du repas mangées autrement que prévu (quantités pour `parts` parts) : affichées à la place des quantités de la recette. */
  baseAdjustments?: MealBaseAdjustment[] | null
  /** Enregistre sur le repas les bases remplacées par d'autres ; renvoie `true` si c'est fait. Absent = la fiche ne vient pas d'un repas. */
  saveBases?: (adjustments: MealBaseAdjustment[]) => Promise<boolean>
  /** Clic sur un tag (page Recettes : la fiche se ferme et la liste se filtre sur ce tag). Absent = tags non cliquables. */
  onSelectTag?: (tag: string) => void
}>()

const open = defineModel<boolean>('open', { default: false })
useOverlayBackClose(open)
// On cuisine avec la recette sous les yeux : l'écran ne doit pas se verrouiller.
useScreenWakeLock(open)

/** Recettes accessibles : la base affichée relue à jour, et celles qui l'utilisent. */
const { recipes: allRecipes } = useFoodCatalog()
/**
 * Bases ouvertes depuis la fiche (une ligne « pickles » ouvre leur recette) : la fiche affiche la dernière, avec un
 * retour vers la précédente. Le fil repart de la recette reçue à chaque ouverture.
 */
interface TrailStep {
  recipe: Recipe
  /** Parts (fournées d'une base) à l'ouverture : ce que demande la recette d'où l'on vient. `null` = celles de la recette. */
  parts: number | null
  /** Parts affichées sur la recette d'où l'on vient, retrouvées au retour. */
  returnParts: number
  /** Remplacements choisis sur la recette d'où l'on vient, retrouvés au retour. */
  returnSwaps: Record<number, string>
}
const trail = shallowRef<TrailStep[]>([])
/** Recette affichée, relue dans le catalogue pour suivre une modification faite pendant que la fiche est ouverte. */
const shown = computed(() => {
  const last = trail.value.at(-1)?.recipe
  return last ? allRecipes.value.find(r => r.id === last.id) ?? last : props.recipe
})
const previous = computed(() => (trail.value.length ? trail.value.at(-2)?.recipe ?? props.recipe : null))
watch([open, () => props.recipe?.id], () => { trail.value = [] })
const openRecipe = (recipe: Recipe, parts: number | null = null) => {
  if (recipe.id === shown.value?.id) return
  trail.value = [...trail.value, { recipe, parts, returnParts: displayedParts.value, returnSwaps: swaps.value }]
}
/** Parts à retrouver au retour, prises par le variateur quand la recette affichée change. */
let restoredParts: number | null = null
/** Remplacements à retrouver au retour, de la même façon. */
let restoredSwaps: Record<number, string> | null = null
const goBack = () => {
  restoredParts = trail.value.at(-1)?.returnParts ?? null
  restoredSwaps = trail.value.at(-1)?.returnSwaps ?? null
  trail.value = trail.value.slice(0, -1)
}

const isBase = computed(() => isBaseRecipe(shown.value))
const usedIn = computed(() => (isBase.value && shown.value
  ? recipesUsingBase(allRecipes.value, shown.value.id).sort((a, b) => a.title.localeCompare(b.title, 'fr'))
  : []))
const yieldGrams = computed(() => baseYield(shown.value))
/** Mise au stock de la base affichée. */
const baseStockOpen = ref(false)

/** Minuteurs de cuisine : lancés depuis l'en-tête, affichés en haut de la fiche tant qu'ils tournent. */
const { timers, openRecipeId, isRinging } = useKitchenTimers()
const timerLauncherOpen = ref(false)

/** Au-delà de deux minuteurs, les suivants se déplient à la demande : la recette garde la place. */
const TIMERS_SHOWN = 2
const timersExpanded = ref(false)
watch(() => timers.value.length, (count) => { if (count <= TIMERS_SHOWN) timersExpanded.value = false })
const shownTimers = computed(() => (timersExpanded.value ? timers.value : timers.value.slice(0, TIMERS_SHOWN)))
const hiddenTimers = computed(() => timers.value.length - TIMERS_SHOWN)
/** Minuteurs terminés parmi ceux repliés : signalés sur le bouton pour ne pas les rater. */
const hiddenRinging = computed(() => timers.value.slice(TIMERS_SHOWN).filter(isRinging).length)
watch([open, () => shown.value?.id], ([isOpen, id], [, previousId]) => {
  if (isOpen && id) openRecipeId.value = id
  else if (openRecipeId.value === (id ?? previousId)) openRecipeId.value = null
}, { immediate: true })
onBeforeUnmount(() => {
  if (open.value && openRecipeId.value === shown.value?.id) openRecipeId.value = null
})

const { formatDate } = useDateFormat()
const toast = useToast()

/** Livre d'où vient la recette : lu seul, la fiche s'ouvre partout (Accueil, Menus) sans charger la bibliothèque. */
const db = useFirestore()
const bookDoc = useDocument<Book>(() => (shown.value?.bookId ? doc(db, 'books', shown.value.bookId) : null))
const book = computed(() => (shown.value?.bookId && bookDoc.value?.id === shown.value.bookId ? bookDoc.value : null))
/** Source imprimée : « Titre, p. 42 », sinon le texte libre. */
const sourceLabel = computed(() => (book.value ? bookSourceLabel(book.value, shown.value?.bookPage) : shown.value?.source))

/** Une base se compte en fournées (son rendement) : une seule « part ». */
const persons = computed(() => (isBase.value ? 1 : shown.value?.persons ?? 1))
/** Parts à l'ouverture : celles du repas (ou de la fournée), sinon celles de la recette ; une base ouverte depuis une ligne, la quantité demandée. */
const initialParts = computed(() => (trail.value.length ? trail.value.at(-1)!.parts : props.parts) || persons.value)

/**
 * Variateur de parts de la fiche : ne fait que recalculer les quantités affichées (et imprimées). Il ne change ni le
 * repas, ni la recette, ni le stock ; il revient aux parts d'origine à chaque ouverture.
 */
const PARTS_STEP = 0.5
const displayedParts = ref(initialParts.value)
watch([open, initialParts, () => shown.value?.id], ([isOpen]) => {
  if (isOpen) displayedParts.value = restoredParts ?? initialParts.value
  restoredParts = null
})
const stepParts = (direction: 1 | -1) => {
  // Base ouverte sur la quantité d'un plat (60 g sur 450 g) : on rejoint la demi-fournée voisine plutôt que de garder l'écart.
  if (isBase.value) {
    const steps = displayedParts.value / PARTS_STEP
    const next = direction > 0 ? Math.floor(steps + 1e-6) + 1 : Math.ceil(steps - 1e-6) - 1
    displayedParts.value = Math.max(1, next) * PARTS_STEP
    return
  }
  displayedParts.value = Math.max(PARTS_STEP, displayedParts.value + direction * PARTS_STEP)
}
const resetParts = () => {
  displayedParts.value = initialParts.value
}
const isAdjusted = computed(() => Math.abs(displayedParts.value - initialParts.value) > 1e-6)
const isScaled = computed(() => displayedParts.value !== persons.value)

/** Parts d'un plat ; poids préparé d'une base (×2 = deux fois son rendement), ou le multiple sans rendement. */
const formatParts = (parts: number) => {
  if (isBase.value) {
    return yieldGrams.value
      ? `${Math.round(parts * yieldGrams.value).toLocaleString('fr-FR')} g`
      : `× ${parts.toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`
  }
  return `${parts.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} part${parts > 1 ? 's' : ''}`
}

const factor = computed(() => displayedParts.value / persons.value)

/**
 * Variantes de la fiche : index de ligne → ingrédient (ou base, clé `recipe:<id>`) remplaçant, pesé pour apporter les mêmes kcal. Comme le
 * variateur de parts, elles ne changent que l'affichage (et l'impression) et disparaissent à chaque ouverture.
 */
const swaps = ref<Record<number, string>>({})
watch(open, (isOpen) => {
  if (isOpen) swaps.value = {}
})
watch([() => shown.value?.id, () => shown.value?.ingredients], () => {
  swaps.value = restoredSwaps ?? {}
  restoredSwaps = null
})
const hasSwaps = computed(() => Object.keys(swaps.value).length > 0)

/** Remplacement résolu d'une ligne, `null` sans variante (ou si elle n'est plus calculable). */
const swapOf = (line: RecipeIngredientLine, idx: number) => {
  const replacementId = swaps.value[idx]
  const replacement = replacementId ? props.ingredientsById.get(replacementId) : undefined
  if (!replacement) return null
  const original = props.ingredientsById.get(lineSourceKey(line) ?? '')
  if (!original) return null
  const result = swapForLine(line, original, replacement)
  return result ? { replacement, ...result } : null
}

/**
 * Ajustements du repas, valables pour la recette reçue seulement (pas pour une base ouverte depuis la fiche).
 */
const adjustments = computed(() => (trail.value.length || !props.baseAdjustments?.length || !props.parts ? [] : props.baseAdjustments))
/** Remplacements à garder quand ceux d'une base viennent d'être enregistrés sur le repas. */
let keptSwaps: Record<number, string> | null = null
watch([() => props.baseAdjustments, () => props.parts], () => {
  swaps.value = keptSwaps ?? {}
  keptSwaps = null
})

/** Ligne à cuisiner, avant remplacement. */
interface SourceLine {
  /** Index dans la recette ; à la suite pour une base ajoutée au repas. */
  idx: number
  line: RecipeIngredientLine
  /** Base ajustée sur le repas : les lignes que prévoyait la recette, aucune pour une base ajoutée. */
  plannedLines?: RecipeIngredientLine[]
}

/**
 * Lignes de la recette, bases ajustées du repas comprises : la quantité mangée y remplace celle de la recette, une
 * seule fois même si la base est citée sur plusieurs lignes, puis viennent les bases ajoutées. Tout est ramené aux
 * parts de la recette (un ajustement est enregistré pour les parts du repas) : `factor` vaut pour chaque ligne.
 */
const sourceLines = computed<SourceLine[]>(() => {
  const recipeLines = shown.value?.ingredients ?? []
  const adjustedLine = (adjusted: MealBaseAdjustment): RecipeIngredientLine => ({
    recipeRef: { id: adjusted.recipeId } as DocumentReference,
    quantity: (adjusted.quantity * persons.value) / props.parts!,
    ...(adjusted.unit ? { unit: adjusted.unit } : {}),
  })
  const adjustedById = new Map(adjustments.value.map(a => [a.recipeId, a]))
  const seen = new Set<string>()
  const result = recipeLines.flatMap<SourceLine>((line, idx) => {
    const baseId = lineBaseId(line)
    const adjusted = baseId ? adjustedById.get(baseId) : undefined
    if (!baseId || !adjusted) return [{ idx, line }]
    if (seen.has(baseId)) return []
    seen.add(baseId)
    return [{ idx, line: adjustedLine(adjusted), plannedLines: recipeLines.filter(l => lineBaseId(l) === baseId) }]
  })
  adjustments.value.forEach((adjusted, i) => {
    if (!seen.has(adjusted.recipeId)) result.push({ idx: recipeLines.length + i, line: adjustedLine(adjusted), plannedLines: [] })
  })
  return result
})

/** Lignes telles que cuisinées : un remplaçant compte pour son poids en grammes. */
const effectiveLines = computed<RecipeIngredientLine[]>(() =>
  sourceLines.value.map(({ line, idx }) => {
    const swap = swapOf(line, idx)
    if (!swap) return line
    const baseId = baseIdOfKey(swap.replacement.id)
    return baseId
      ? { recipeRef: { id: baseId } as DocumentReference, quantity: swap.grams }
      : { ingredientRef: { id: swap.replacement.id } as DocumentReference, quantity: swap.grams }
  })
)

/** Pour une part d'un plat (bases ajustées du repas comprises) ; pour 100 g d'une base (rien sans rendement). */
const macros = computed(() => {
  const total = macrosForRecipe(effectiveLines.value, props.ingredientsById, persons.value)
  if (!isBase.value) return total
  const grams = yieldGrams.value
  if (!grams) return { calories: 0, protein: 0, carbohydrates: 0, fat: 0 }
  const per100 = (n: number) => (n * 100) / grams
  return { calories: per100(total.calories), protein: per100(total.protein), carbohydrates: per100(total.carbohydrates), fat: per100(total.fat) }
})
const hasMacros = computed(() => {
  const m = macros.value
  return m.calories > 0 || m.protein > 0 || m.carbohydrates > 0 || m.fat > 0
})

/** Lignes d'ingrédients résolues (nom + quantité affichable), avec l'original d'une ligne remplacée. */
interface SheetLine {
  key: string
  idx: number
  label: string
  quantityLabel: string
  equivalentLabel?: string
  /** Base que la ligne ouvre (ligne de base). */
  base: Recipe | null
  /** Ingrédient d'origine d'une ligne remplacée sur la fiche. */
  original: null | { label: string, quantityLabel: string, equivalentLabel?: string, delta: { carbohydrates: number, protein: number, fat: number } }
  /** Base ajustée sur le repas : ce que prévoyait la recette, `null` pour une base ajoutée au repas. */
  planned?: string | null
  /** Base ajoutée au repas à la place d'une base de la recette : celle-ci et la quantité prévue. */
  insteadOf?: string
  /** Ligne de base remplaçable : il en faut une quantité. */
  swappable?: boolean
}

const plannedLabel = (plannedLines: RecipeIngredientLine[]) =>
  plannedLines.map(l => describeRecipeLine(l, props.ingredientsById, factor.value)?.quantityLabel ?? '').join(' + ')
/**
 * Base de la recette dont une base ajoutée a pris la place sur le repas, ex. « Mayonnaise 60 g ». Le repas ne note pas
 * laquelle remplace laquelle : on ne le dit que s'il y a une seule base retirée et une seule ajoutée.
 */
const replacedBaseLabel = computed(() => {
  const removed = sourceLines.value.filter(({ line, plannedLines }) => plannedLines?.length && line.quantity <= 0)
  const added = sourceLines.value.filter(({ line, plannedLines }) => plannedLines?.length === 0 && line.quantity > 0)
  const [only] = removed
  if (!only || removed.length !== 1 || added.length !== 1) return undefined
  const label = props.ingredientsById.get(lineSourceKey(only.line) ?? '')?.label
  return label ? `${label} ${plannedLabel(only.plannedLines!)}` : undefined
})

/** Une base retirée du repas (0 g) n'est pas à préparer : elle ne s'affiche pas. */
const lines = computed<SheetLine[]>(() => sourceLines.value.filter(({ line, plannedLines }) => !plannedLines || line.quantity > 0).map(({ line, idx, plannedLines }) => {
  const sourceKey = lineSourceKey(line)
  const isBaseSource = !!baseIdOfKey(sourceKey)
  const described = describeRecipeLine(line, props.ingredientsById, factor.value)
  const original = {
    label: described?.label ?? (isBaseSource ? 'Base introuvable' : 'Ingrédient introuvable'),
    quantityLabel: described?.quantityLabel ?? `${line.quantity}`,
    equivalentLabel: described?.equivalentLabel,
  }
  const key = `${sourceKey ?? 'unknown'}-${idx}`
  const swap = swapOf(line, idx)
  if (!swap) {
    return {
      key,
      idx,
      ...original,
      // Une ligne de base ouvre la recette de la base ; remplacée, elle s'affiche comme un ingrédient remplacé.
      base: props.ingredientsById.get(sourceKey ?? '')?.baseRecipe ?? null,
      original: null,
      swappable: line.quantity > 0,
      ...(plannedLines
        ? { planned: plannedLabel(plannedLines) || null, ...(plannedLines.length ? {} : { insteadOf: replacedBaseLabel.value }) }
        : {}),
    }
  }

  const grams = swap.grams * factor.value
  return {
    key,
    idx,
    // Remplacé par une base : la ligne ouvre sa préparation, comme une ligne de base.
    base: swap.replacement.baseRecipe ?? null,
    label: swap.replacement.label,
    quantityLabel: formatKitchenGrams(grams),
    equivalentLabel: nearestUnitLabel(swap.replacement, grams) ?? undefined,
    original: {
      ...original,
      delta: {
        carbohydrates: swap.delta.carbohydrates * factor.value,
        protein: swap.delta.protein * factor.value,
        fat: swap.delta.fat * factor.value,
      },
    },
    swappable: true,
  }
}))

/**
 * Ouvre une base sur la quantité que demande la fiche, aux parts affichées : toutes ses lignes réunies, ajustements du
 * repas et remplacements compris. Sans rendement ou sans poids connu, la base s'ouvre sur sa propre quantité.
 */
const openBase = (base: Recipe) => {
  const { grams, complete } = linesGrams(effectiveLines.value.filter(line => lineBaseId(line) === base.id), props.ingredientsById)
  const batchGrams = baseYield(base)
  openRecipe(base, batchGrams && complete && grams > 0 ? (grams * factor.value) / batchGrams : null)
}

const variantNote = computed(() => {
  const replaced = lines.value.filter(line => line.original)
  if (!replaced.length) return null
  return `Variante : ${replaced.map(line => `${line.label} au lieu de ${line.original!.label}`).join(' ; ')}`
})

const unswap = (idx: number) => {
  const { [idx]: _, ...rest } = swaps.value
  swaps.value = rest
}

/**
 * Bases remplacées par une autre base, enregistrables sur le repas dont vient la fiche. Un remplacement qui touche un
 * ingrédient reste un simple affichage : le repas n'a rien pour le noter.
 */
const savableIdxs = computed(() => new Set(
  !props.saveBases || !props.parts || trail.value.length || isBase.value
    ? []
    : sourceLines.value
        .filter(({ line, idx }) => lineBaseId(line) && swapOf(line, idx)?.replacement.baseRecipe)
        .map(({ idx }) => idx)
))
const hasUnsavableSwaps = computed(() => lines.value.some(line => line.original && !savableIdxs.value.has(line.idx)))
const isSavingBases = ref(false)
/** Quantités enregistrées pour les parts du repas, même si le variateur en affiche d'autres. */
const saveBaseSwaps = async () => {
  const recipe = shown.value
  if (!recipe || !props.saveBases || !props.parts || isSavingBases.value) return
  const scale = props.parts / persons.value
  const touched = new Set<string>()
  const mealLines = sourceLines.value.flatMap(({ line, idx }) => {
    const baseId = lineBaseId(line)
    if (!baseId) return []
    const swap = savableIdxs.value.has(idx) ? swapOf(line, idx) : null
    if (swap) {
      const replacementId = baseIdOfKey(swap.replacement.id)!
      touched.add(baseId).add(replacementId)
      return [{ baseId: replacementId, grams: roundKitchenGrams(swap.grams * scale) }]
    }
    const { grams, complete } = linesGrams([line], props.ingredientsById)
    return [{ baseId, grams: complete ? grams * scale : null }]
  })
  const next = adjustmentsAfterBaseSwaps(recipe, props.parts, adjustments.value, mealLines, touched, props.ingredientsById)
  if (!next) {
    toast.add({ title: 'Bases non enregistrées', description: 'Le poids d\'une des bases est inconnu : vérifie ses portions.', color: 'error' })
    return
  }
  // Les autres variantes de la fiche restent, sauf sur une base ajoutée au repas, dont la place peut changer.
  const recipeLineCount = recipe.ingredients?.length ?? 0
  keptSwaps = Object.fromEntries(Object.entries(swaps.value).filter(([idx]) => !savableIdxs.value.has(Number(idx)) && Number(idx) < recipeLineCount))
  isSavingBases.value = true
  try {
    await props.saveBases(next)
    await nextTick()
  } finally {
    keptSwaps = null
    isSavingBases.value = false
  }
}

/** Ligne dont on choisit le remplaçant. */
const swapIdx = ref<number | null>(null)
const swapOpen = ref(false)
const swapLine = computed(() => (swapIdx.value == null ? null : sourceLines.value.find(source => source.idx === swapIdx.value)?.line ?? null))
/** Dans une base, celles qui la contiennent (et elle-même) ne peuvent pas remplacer un de ses ingrédients. */
const excludedBaseKeys = computed(() => (isBase.value && shown.value
  ? new Set([...basesContaining(allRecipes.value, shown.value.id)].map(baseKey))
  : undefined))
const openSwap = (idx: number) => {
  swapIdx.value = idx
  swapOpen.value = true
}
const pickSwap = (ingredientId: string) => {
  if (swapIdx.value == null) return
  swaps.value = { ...swaps.value, [swapIdx.value]: ingredientId }
}

/**
 * Accès au remplacement : appui long au doigt (un simple toucher ne fait rien, on fait défiler la fiche), clic à la
 * souris, Entrée au clavier. Pendant l'appui, la ligne se remplit pour montrer que l'appui est pris en compte.
 * Sur une ligne de base, toucher ou cliquer ouvre sa recette : le remplacement passe par l'appui long au doigt, par un
 * bouton sur la ligne sinon. Une base ajustée sur le repas se remplace à partir de la quantité ajustée.
 */
const isTouch = useMediaQuery('(pointer: coarse)')
const LONG_PRESS_MS = 450
const pressedIdx = ref<number | null>(null)
let pressTimer: ReturnType<typeof setTimeout> | undefined
let pressOrigin: { x: number; y: number } | null = null
let lastPointerType: string | null = null
/** L'appui long vient d'ouvrir le remplacement : le clic émis au relâchement ne doit pas ouvrir la base. */
let longPressed = false

const canSwapBase = (line: SheetLine) => !!line.base && !!line.swappable
const hasSwappableBase = computed(() => lines.value.some(canSwapBase))
const hasLineButtons = (line: SheetLine) => !!line.original || (canSwapBase(line) && !isTouch.value)
/** Une ligne de base a des boutons : les autres lignes de base gardent leur place, pour que les chevrons s'alignent. */
const reservesLineButtons = computed(() => lines.value.some(line => line.base && hasLineButtons(line)))

const cancelPress = () => {
  clearTimeout(pressTimer)
  pressedIdx.value = null
  pressOrigin = null
}
const onLinePointerDown = (event: PointerEvent, idx: number) => {
  lastPointerType = event.pointerType
  longPressed = false
  if (event.pointerType !== 'touch') return
  cancelPress()
  pressedIdx.value = idx
  pressOrigin = { x: event.clientX, y: event.clientY }
  pressTimer = setTimeout(() => {
    pressedIdx.value = null
    longPressed = true
    navigator.vibrate?.(10)
    openSwap(idx)
  }, LONG_PRESS_MS)
}
const onLinePointerMove = (event: PointerEvent) => {
  if (pressOrigin && Math.hypot(event.clientX - pressOrigin.x, event.clientY - pressOrigin.y) > 10) cancelPress()
}
const onLineClick = (idx: number) => {
  const fromTouch = lastPointerType === 'touch'
  lastPointerType = null
  if (!fromTouch) openSwap(idx)
}
const onBaseClick = (event: MouseEvent, line: SheetLine) => {
  // `detail` vaut 0 pour un clic au clavier, qui ne suit jamais un appui long.
  const ignored = longPressed && event.detail !== 0
  longPressed = false
  if (!ignored && line.base) openBase(line.base)
}
onBeforeUnmount(cancelPress)

const scaledNote = computed(() =>
  isScaled.value ? `Quantités pour ${formatParts(displayedParts.value)} (recette prévue pour ${formatParts(persons.value)})` : null
)

/**
 * Export PDF : ouvre la boîte d'impression du navigateur ("Enregistrer en PDF") en n'imprimant
 * que `RecipePrintSheet`. Le titre du document sert de nom de fichier proposé.
 */
const printRecipe = async () => {
  const recipe = shown.value
  if (!recipe) return

  const root = document.documentElement
  const previousTitle = document.title
  root.classList.add('printing-recipe')
  document.title = recipe.title

  const cleanup = () => {
    root.classList.remove('printing-recipe')
    document.title = previousTitle
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup)

  // Laisse l'image se charger (au plus 3 s) pour qu'elle figure dans le PDF.
  const image = document.querySelector<HTMLImageElement>('#recipe-print img')
  if (image && !image.complete) {
    await Promise.race([
      new Promise((resolve) => {
        image.addEventListener('load', resolve, { once: true })
        image.addEventListener('error', resolve, { once: true })
      }),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ])
  }

  window.print()
}

/**
 * Édition depuis la fiche, quelle que soit la page qui l'a ouverte : la fiche se ferme et le formulaire s'ouvre à sa
 * place, comme « Modifier » sur la page Recettes. Le formulaire n'est monté qu'à la première édition.
 */
const editedRecipe = ref<Recipe | null>(null)
const formOpen = ref(false)
const { canEdit } = useCatalogRights()

/** Relu dans le catalogue : la recette reçue peut dater de l'ouverture de la fiche. */
const cookDayBefore = computed(() => !!(allRecipes.value.find(r => r.id === shown.value?.id) ?? shown.value)?.cookDayBefore)

/** Enregistré tout de suite, pour tous ceux qui ont la recette à leur menu. */
const setCookDayBefore = (value: boolean) => {
  const recipe = shown.value
  if (!recipe) return
  // Pas d'attente : l'écriture se voit aussitôt, et hors ligne la promesse n'aboutit qu'à la synchronisation.
  updateDoc(doc(db, 'recipes', recipe.id), { cookDayBefore: value ? true : deleteField(), updatedAt: Timestamp.now() })
    .catch((error: any) => {
      toast.add({ title: 'Erreur', description: `« ${recipe.title} » n'a pas pu être modifiée : ${error.message || 'une erreur est survenue'}.`, color: 'error' })
    })
}

const editRecipe = async () => {
  if (!shown.value) return
  editedRecipe.value = shown.value
  open.value = false
  // Le formulaire se remplit en passant de fermé à ouvert : il doit être monté fermé avant de s'ouvrir.
  await nextTick()
  formOpen.value = true
}
</script>

<template>
  <USlideover
    v-model:open="open"
    :title="shown?.title"
    :close="false"
    :ui="{
      content: 'sm:max-w-xl',
      wrapper: 'min-w-0 flex-1',
      title: 'line-clamp-2',
    }"
  >
    <template #actions>
      <!-- Actions et croix dans un même groupe cerné d'un liseret ; dans le flux, un titre long passe à la ligne. -->
      <div class="flex shrink-0 items-center rounded-md ring ring-inset ring-default">
        <UPopover v-if="shown" v-model:open="timerLauncherOpen" :content="{ align: 'end', sideOffset: 6 }">
          <!-- Le nombre de minuteurs en cours suit l'icône. -->
          <UButton
            icon="i-lucide-timer"
            :label="timers.length ? String(timers.length) : undefined"
            :color="timers.length ? 'primary' : 'neutral'"
            variant="ghost"
            aria-label="Lancer un minuteur"
            title="Lancer un minuteur"
            class="shrink-0 tabular-nums"
          />
          <template #content>
            <div class="w-[min(20rem,calc(100vw-2rem))] p-4">
              <KitchenTimerLauncher
                eggs
                :recipe="{ id: shown.id, title: shown.title, parts: displayedParts }"
                @started="timerLauncherOpen = false"
              />
            </div>
          </template>
        </UPopover>
        <UButton
          v-if="shown && canEdit(shown)"
          icon="i-lucide-pencil"
          color="neutral"
          variant="ghost"
          aria-label="Modifier la recette"
          title="Modifier la recette"
          class="shrink-0"
          @click="editRecipe"
        />
        <!-- Base : la ranger au stock, en grammes (son rendement proposé). -->
        <UButton
          v-if="shown && isBase"
          icon="i-lucide-archive"
          color="neutral"
          variant="ghost"
          aria-label="Mettre au stock"
          title="Mettre au stock"
          class="shrink-0"
          @click="() => { baseStockOpen = true }"
        />
        <UButton
          v-if="shown"
          icon="i-lucide-file-down"
          color="neutral"
          variant="ghost"
          aria-label="Exporter en PDF"
          title="Exporter en PDF"
          class="shrink-0"
          @click="printRecipe"
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          aria-label="Fermer"
          title="Fermer"
          class="shrink-0"
          @click="() => { open = false }"
        />
      </div>
    </template>

    <template #body>
      <RecipePrintSheet
        v-if="open && shown"
        :recipe="shown"
        :lines="lines"
        :macros="hasMacros ? macros : null"
        :parts-label="formatParts(displayedParts)"
        :scaled-note="scaledNote"
        :variant-note="variantNote"
        :source-label="sourceLabel"
      />

      <div class="flex flex-col gap-6">
        <!-- Minuteurs en cours, toujours visibles pendant qu'on fait défiler la recette. -->
        <section
          v-if="timers.length"
          aria-label="Minuteurs en cours"
          class="sticky -top-4 sm:-top-6 z-10 -mx-4 -mt-4 sm:-mx-6 sm:-mt-6 max-h-[45dvh] overflow-y-auto overscroll-contain border-b border-default bg-default"
        >
          <ul id="recipe-timers" class="divide-y divide-default">
            <li v-for="timer in shownTimers" :key="timer.id">
              <KitchenTimerRow :timer="timer" inset />
            </li>
          </ul>
          <button
            v-if="hiddenTimers > 0"
            type="button"
            class="flex min-h-11 w-full items-center justify-center gap-1.5 border-t border-default px-4 text-sm font-medium transition-colors hover:bg-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            :class="!timersExpanded && hiddenRinging ? 'bg-inverted text-inverted hover:bg-inverted/90' : 'text-muted'"
            aria-controls="recipe-timers"
            :aria-expanded="timersExpanded"
            @click="timersExpanded = !timersExpanded"
          >
            <template v-if="timersExpanded">Replier</template>
            <template v-else>
              {{ hiddenTimers }} autre{{ hiddenTimers > 1 ? 's' : '' }} minuteur{{ hiddenTimers > 1 ? 's' : '' }}
              <template v-if="hiddenRinging">· {{ hiddenRinging }} terminé{{ hiddenRinging > 1 ? 's' : '' }}</template>
            </template>
            <UIcon
              name="i-lucide-chevron-down"
              class="size-4 shrink-0 transition-transform motion-reduce:transition-none"
              :class="timersExpanded && 'rotate-180'"
            />
          </button>
        </section>

        <!-- Base ouverte depuis une ligne : retour à la recette d'où l'on vient. -->
        <UButton
          v-if="previous"
          icon="i-lucide-arrow-left"
          :label="previous.title"
          color="neutral"
          variant="link"
          size="sm"
          class="-my-2 -ms-2.5 self-start max-w-full"
          :ui="{ label: 'truncate' }"
          :aria-label="`Revenir à ${previous.title}`"
          @click="goBack"
        />

        <img
          v-if="shown?.imageUrl"
          :src="shown.imageUrl"
          :alt="shown.title"
          class="w-full h-40 object-cover rounded-lg"
        />

        <!-- Repas / difficulté / parts / temps : une seule ligne étirée sur toute la largeur ; un libellé trop long se tronque.
             Le badge des parts part d'une base fixe pour que le variateur ne décale pas ses voisins. -->
        <div class="flex items-center gap-1.5 *:min-w-0 *:grow *:justify-center">
          <UBadge
            v-if="shown?.type"
            :icon="isBase ? recipeTypeIcon(shown.type)! : 'i-lucide-utensils'"
            :label="recipeTypeLabel(shown.type)"
            :title="recipeTypeLabel(shown.type)"
            color="neutral"
            variant="subtle"
            size="sm"
          />
          <UBadge
            icon="i-lucide-gauge"
            :label="recipeDifficultyLabel(shown?.difficulty)"
            :title="recipeDifficultyLabel(shown?.difficulty)"
            :color="recipeDifficultyColor(shown?.difficulty)"
            variant="subtle"
            size="sm"
          />
          <UBadge
            :icon="isBase ? 'i-lucide-weight' : 'i-lucide-users'"
            :label="formatParts(displayedParts)"
            :title="isBase ? (isScaled ? 'Quantité à préparer' : 'Rendement') : undefined"
            :color="isScaled ? 'primary' : 'neutral'"
            variant="subtle"
            size="sm"
            class="basis-22 shrink-0 tabular-nums"
          />
          <UBadge
            v-if="shown?.prepTime != null"
            icon="i-lucide-clock"
            :label="`${shown.prepTime} min`"
            :title="`Préparation : ${shown.prepTime} min`"
            :aria-label="`Préparation : ${shown.prepTime} min`"
            color="neutral"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-if="shown?.cookTime != null"
            icon="i-lucide-cooking-pot"
            :label="`${shown.cookTime} min`"
            :title="`Cuisson : ${shown.cookTime} min`"
            :aria-label="`Cuisson : ${shown.cookTime} min`"
            color="neutral"
            variant="subtle"
            size="sm"
          />
        </div>

        <!-- Cuisiner la veille : réglage de la recette pour qui peut la modifier, simple mention pour les autres. -->
        <USwitch
          v-if="shown && canEdit(shown)"
          :model-value="cookDayBefore"
          label="À cuisiner la veille"
          :description="isBase ? 'Sur l\'accueil, à préparer un jour avant d\'en avoir besoin.' : 'Sur l\'accueil, à cuisiner un jour avant son premier repas.'"
          :ui="{ root: 'flex-row-reverse justify-between gap-3', wrapper: 'ms-0' }"
          @update:model-value="setCookDayBefore"
        />
        <p v-else-if="cookDayBefore" class="flex items-center gap-1.5 text-sm text-muted">
          <UIcon name="i-lucide-calendar-arrow-down" class="size-4 shrink-0" aria-hidden="true" />
          À cuisiner la veille
        </p>

        <!-- Valeurs nutritionnelles -->
        <div v-if="hasMacros">
          <p class="text-xs text-dimmed mb-2">
            Valeurs nutritionnelles {{ isBase ? 'pour 100 g' : 'pour une part' }}<span v-if="hasSwaps" class="font-medium text-primary"> · avec variante</span><span v-if="adjustments.length && !isBase" class="font-medium text-primary"> · bases du repas</span>
          </p>
          <IngredientMacroSummary :macros="macros" />
        </div>
        <p v-if="!hasMacros" class="flex items-center gap-1.5 text-xs text-dimmed">
          <UIcon name="i-lucide-circle-slash" class="size-3.5 shrink-0" />
          {{ isBase && !yieldGrams ? 'Rendement à compléter pour calculer les valeurs' : 'Valeurs non renseignées' }}
        </p>

        <!-- Ingrédients -->
        <div>
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-3">
            <div class="flex items-center gap-2">
              <UIcon name="i-lucide-list" class="size-3.5 text-muted shrink-0" />
              <p class="text-xs text-dimmed font-medium uppercase tracking-wide">Ingrédients</p>
            </div>
            <!-- Recalcule seulement les quantités affichées : le repas, la recette et le stock ne changent pas.
                 Le lien de retour garde sa place une fois masqué pour que le variateur ne bouge pas sous le doigt. -->
            <div class="flex items-center gap-2">
              <UButton
                :label="`Revenir à ${formatParts(initialParts)}`"
                color="neutral"
                variant="link"
                size="xs"
                class="tabular-nums"
                :class="{ invisible: !isAdjusted }"
                @click="resetParts"
              />
              <div role="group" :aria-label="isBase ? 'Quantité préparée pour le calcul des ingrédients' : 'Parts pour le calcul des quantités'" class="flex items-center rounded-md ring ring-inset ring-accented">
                <UButton
                  icon="i-lucide-minus"
                  color="neutral"
                  variant="link"
                  size="sm"
                  :aria-label="isBase ? 'Retirer une demi-fournée' : 'Retirer une demi-part'"
                  :disabled="displayedParts <= PARTS_STEP"
                  @click="stepParts(-1)"
                />
                <span class="w-20 text-center text-sm font-semibold text-highlighted tabular-nums" aria-live="polite">
                  {{ formatParts(displayedParts) }}
                </span>
                <UButton
                  icon="i-lucide-plus"
                  color="neutral"
                  variant="link"
                  size="sm"
                  :aria-label="isBase ? 'Ajouter une demi-fournée' : 'Ajouter une demi-part'"
                  @click="stepParts(1)"
                />
              </div>
            </div>
          </div>
          <p v-if="lines.length" class="-mt-1 mb-2 text-xs text-dimmed">
            <template v-if="!hasSwappableBase">{{ isTouch ? 'Appui long' : 'Clic' }} sur un ingrédient pour le remplacer à kcal égales.</template>
            <template v-else-if="isTouch">Appui long sur un ingrédient ou une base pour le remplacer à kcal égales.</template>
            <template v-else>Clic sur un ingrédient, ou sur <UIcon name="i-lucide-arrow-left-right" class="inline-block size-3 align-middle" aria-label="le bouton Remplacer" /> pour une base, pour le remplacer à kcal égales.</template>
          </p>
          <ul v-if="lines.length" class="rounded-lg border border-default bg-elevated overflow-hidden">
            <li
              v-for="line in lines"
              :key="line.key"
              class="flex items-stretch border-b border-default last:border-b-0"
            >
              <!--
                Ligne de base : un simple toucher ouvre sa recette dans la fiche (retour en tête), un appui long la remplace.
                Une base choisie comme remplaçante s'ouvre pareil, avec l'original barré en dessous.
                Ajustée sur le repas : la quantité mangée en indigo, avec ce que prévoyait la recette en dessous.
              -->
              <button
                v-if="line.base || line.planned !== undefined"
                type="button"
                class="group relative flex min-w-0 flex-1 select-none flex-col gap-0.5 overflow-hidden [-webkit-touch-callout:none] px-3 py-2.5 text-start transition-colors hover:bg-accented/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                :aria-label="`Ouvrir la base ${line.label}, ${line.quantityLabel}${line.planned ? `, prévu ${line.planned}` : line.insteadOf ? `, à la place de ${line.insteadOf}` : line.planned === null ? ', ajoutée au repas' : ''}${line.original ? `, à la place de ${line.original.label}` : ''}`"
                :disabled="!line.base"
                @pointerdown="canSwapBase(line) && onLinePointerDown($event, line.idx)"
                @pointermove="onLinePointerMove"
                @pointerup="cancelPress"
                @pointercancel="cancelPress"
                @pointerleave="cancelPress"
                @contextmenu.prevent
                @click="onBaseClick($event, line)"
              >
                <span
                  v-if="canSwapBase(line)"
                  aria-hidden="true"
                  class="pointer-events-none absolute inset-0 origin-left bg-primary/10 motion-reduce:transition-none"
                  :class="pressedIdx === line.idx
                    ? 'scale-x-100 transition-transform duration-[450ms] ease-linear'
                    : 'scale-x-0 transition-none'"
                />
                <span class="relative flex items-center justify-between gap-3">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <UIcon name="i-lucide-cooking-pot" class="size-3.5 shrink-0 group-hover:text-primary" :class="line.planned !== undefined || line.original ? 'text-primary' : 'text-muted'" aria-hidden="true" />
                    <span class="text-sm font-medium text-highlighted truncate group-hover:text-primary">{{ line.label }}</span>
                  </span>
                  <span class="flex shrink-0 items-center gap-1.5">
                    <span class="text-sm tabular-nums" :class="line.planned !== undefined ? 'font-semibold text-primary' : line.original ? 'font-semibold text-highlighted' : 'text-muted'">
                      {{ line.quantityLabel }}
                      <span v-if="line.equivalentLabel" class="font-normal text-dimmed">{{ line.equivalentLabel }}</span>
                    </span>
                    <UIcon v-if="line.base" name="i-lucide-chevron-right" class="size-4 text-dimmed" aria-hidden="true" />
                  </span>
                </span>
                <span v-if="line.original" class="relative flex items-center justify-between gap-3 text-xs">
                  <span class="min-w-0 truncate text-dimmed line-through">
                    {{ line.original.label }} {{ line.original.quantityLabel }}
                  </span>
                  <MacroDeltaLabels :delta="line.original.delta" class="shrink-0" />
                </span>
                <span v-if="line.insteadOf" class="relative truncate text-xs tabular-nums text-dimmed line-through">{{ line.insteadOf }}</span>
                <span v-else-if="line.planned !== undefined" class="relative ps-5 text-xs tabular-nums text-dimmed">
                  {{ line.planned ? `Ajustée sur ce repas · la recette prévoit ${line.planned}` : 'Ajoutée à ce repas' }}
                </span>
              </button>
              <!-- Appui long au doigt, clic à la souris : pas de bouton dédié sur la ligne. -->
              <button
                v-else
                type="button"
                class="relative flex min-w-0 flex-1 cursor-pointer select-none flex-col gap-0.5 overflow-hidden px-3 py-2.5 text-start transition-colors [-webkit-touch-callout:none] hover:bg-accented/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                :aria-label="`Remplacer ${line.label}`"
                :aria-haspopup="'dialog'"
                @pointerdown="onLinePointerDown($event, line.idx)"
                @pointermove="onLinePointerMove"
                @pointerup="cancelPress"
                @pointercancel="cancelPress"
                @pointerleave="cancelPress"
                @contextmenu.prevent
                @click="onLineClick(line.idx)"
              >
                <span
                  aria-hidden="true"
                  class="pointer-events-none absolute inset-0 origin-left bg-primary/10 motion-reduce:transition-none"
                  :class="pressedIdx === line.idx
                    ? 'scale-x-100 transition-transform duration-[450ms] ease-linear'
                    : 'scale-x-0 transition-none'"
                />
                <span class="relative flex items-center justify-between gap-3">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <UIcon v-if="line.original" name="i-lucide-arrow-left-right" class="size-3.5 shrink-0 text-primary" />
                    <span class="text-sm font-medium text-highlighted truncate">{{ line.label }}</span>
                  </span>
                  <span class="text-sm tabular-nums shrink-0" :class="line.original ? 'font-semibold text-highlighted' : 'text-muted'">
                    {{ line.quantityLabel }}
                    <span v-if="line.equivalentLabel" class="font-normal text-dimmed">{{ line.equivalentLabel }}</span>
                  </span>
                </span>
                <span v-if="line.original" class="relative flex items-center justify-between gap-3 text-xs">
                  <span class="min-w-0 truncate text-dimmed line-through">
                    {{ line.original.label }} {{ line.original.quantityLabel }}
                  </span>
                  <MacroDeltaLabels :delta="line.original.delta" class="shrink-0" />
                </span>
              </button>
              <!-- Remplacer reste en face du nom, au même endroit sur chaque ligne ; revenir à l'original se place dessous, en face de l'original barré. -->
              <div v-if="hasLineButtons(line) || (line.base && reservesLineButtons)" class="me-1 flex w-6 shrink-0 flex-col items-center" :class="canSwapBase(line) && !isTouch ? 'pt-2' : 'justify-center'">
                <UButton
                  v-if="canSwapBase(line) && !isTouch"
                  icon="i-lucide-arrow-left-right"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :aria-label="`Remplacer ${line.label}`"
                  :title="`Remplacer ${line.label}`"
                  aria-haspopup="dialog"
                  class="shrink-0"
                  @click="openSwap(line.idx)"
                />
                <UButton
                  v-if="line.original"
                  icon="i-lucide-undo-2"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :aria-label="`Revenir à ${line.original.label}`"
                  :title="`Revenir à ${line.original.label}`"
                  class="shrink-0"
                  @click="unswap(line.idx)"
                />
              </div>
            </li>
          </ul>
          <p v-else class="flex items-center gap-1.5 text-xs text-dimmed">
            <UIcon name="i-lucide-circle-slash" class="size-3.5 shrink-0" />
            Aucun ingrédient
          </p>
          <!-- Fiche ouverte depuis un repas : une base remplacée par une autre peut y être enregistrée. -->
          <div v-if="savableIdxs.size && parts" class="mt-3 flex flex-col items-start gap-1.5">
            <UButton
              icon="i-lucide-save"
              label="Enregistrer sur ce repas"
              variant="soft"
              :loading="isSavingBases"
              @click="saveBaseSwaps"
            />
            <p class="text-xs text-dimmed">
              Change {{ savableIdxs.size > 1 ? 'les bases' : 'la base' }} de ce repas seulement ({{ formatParts(parts) }}), pas la recette.
              <template v-if="hasUnsavableSwaps">Les remplacements qui touchent un ingrédient ne sont pas enregistrés.</template>
            </p>
          </div>
        </div>

        <!-- Instructions -->
        <div v-if="shown?.instructions">
          <div class="flex items-center gap-2 mb-3">
            <UIcon name="i-lucide-list-ordered" class="size-3.5 text-muted shrink-0" />
            <p class="text-xs text-dimmed font-medium uppercase tracking-wide">Instructions</p>
          </div>
          <p class="text-sm text-muted whitespace-pre-line">{{ shown.instructions }}</p>
        </div>

        <!-- Base : les plats qui la prennent, à ouvrir dans la fiche. -->
        <div v-if="isBase">
          <div class="flex items-center gap-2 mb-3">
            <UIcon name="i-lucide-link" class="size-3.5 text-muted shrink-0" />
            <p class="text-xs text-dimmed font-medium uppercase tracking-wide">
              Utilisée dans <span v-if="usedIn.length" class="tabular-nums">{{ usedIn.length }} recette{{ usedIn.length > 1 ? 's' : '' }}</span>
            </p>
          </div>
          <ul v-if="usedIn.length" class="rounded-lg border border-default overflow-hidden">
            <li v-for="using in usedIn" :key="using.id" class="border-b border-default last:border-b-0">
              <button
                type="button"
                class="group flex w-full min-w-0 items-center justify-between gap-3 px-3 py-2.5 text-start transition-colors hover:bg-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                @click="openRecipe(using)"
              >
                <span class="flex min-w-0 items-center gap-1.5">
                  <UIcon v-if="recipeTypeIcon(using.type)" :name="recipeTypeIcon(using.type)!" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                  <span class="text-sm font-medium text-highlighted truncate group-hover:text-primary">{{ using.title }}</span>
                </span>
                <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
              </button>
            </li>
          </ul>
          <p v-else class="text-xs text-dimmed text-pretty">
            Aucune recette pour l'instant. Ajoutez-la comme ingrédient d'un plat, sous « Bases maison ».
          </p>
        </div>

        <!-- Tags -->
        <div v-if="shown?.tags?.length">
          <div class="flex items-center gap-2 mb-3">
            <UIcon name="i-lucide-tag" class="size-3.5 text-muted shrink-0" />
            <p class="text-xs text-dimmed font-medium uppercase tracking-wide">Tags</p>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <template v-if="onSelectTag">
              <UButton
                v-for="tag in shown.tags"
                :key="tag"
                :label="tag"
                color="neutral"
                variant="subtle"
                size="xs"
                :aria-label="`Voir les recettes « ${tag} »`"
                :title="`Voir les recettes « ${tag} »`"
                @click="() => { open = false; onSelectTag?.(tag) }"
              />
            </template>
            <template v-else>
              <UBadge
                v-for="tag in shown.tags"
                :key="tag"
                :label="tag"
                color="neutral"
                variant="subtle"
                size="sm"
              />
            </template>
          </div>
        </div>

        <!-- Description -->
        <div v-if="shown?.description">
          <div class="flex items-center gap-2 mb-3">
            <UIcon name="i-lucide-text" class="size-3.5 text-muted shrink-0" />
            <p class="text-xs text-dimmed font-medium uppercase tracking-wide">Description</p>
          </div>
          <p class="text-sm text-muted whitespace-pre-line">{{ shown.description }}</p>
        </div>

        <!-- Source : le livre (vers sa fiche dans la bibliothèque), sinon le texte libre -->
        <div v-if="book">
          <p class="text-xs text-dimmed mb-1.5">Source</p>
          <NuxtLink
            :to="{ path: '/dashboard/bibliotheque', query: { livre: book.id } }"
            class="group -mx-1.5 flex items-center gap-3 rounded-md p-1.5 transition-colors hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
            @click="open = false"
          >
            <div class="w-9 shrink-0">
              <BookCover :book="book" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium text-highlighted group-hover:text-primary">{{ book.title }}</p>
              <p class="truncate text-xs text-muted">
                <template v-if="shown?.bookPage"><span class="tabular-nums">{{ formatBookPage(shown.bookPage) }}</span></template>
                <template v-if="shown?.bookPage && book.authors.length"> · </template>
                {{ bookAuthorsLabel(book) }}
              </p>
            </div>
            <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
          </NuxtLink>
        </div>
        <div v-else-if="shown?.source">
          <p class="text-xs text-dimmed mb-1">Source</p>
          <p class="text-sm text-muted">{{ shown.source }}</p>
        </div>

        <!-- Modifiée le -->
        <div v-if="shown">
          <p class="text-xs text-dimmed mb-1">Modifiée le</p>
          <p class="text-sm text-muted">{{ formatDate(shown.updatedAt) }}</p>
        </div>
      </div>
    </template>
  </USlideover>

  <RecipeIngredientSwapModal
    v-model:open="swapOpen"
    :line="swapLine"
    :ingredients-by-id="ingredientsById"
    :factor="factor"
    :current-id="swapIdx == null ? undefined : swaps[swapIdx]"
    :excluded-base-keys="excludedBaseKeys"
    @pick="pickSwap"
  />

  <RecipeFormSlideover v-if="editedRecipe" v-model:open="formOpen" :recipe="editedRecipe" />

  <BaseStockModal v-if="isBase" v-model:open="baseStockOpen" :base="shown" />
</template>
