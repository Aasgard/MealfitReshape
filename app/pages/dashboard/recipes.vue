<script setup lang="ts">
import { useCollection, useFirestore, useCurrentUser } from 'vuefire'
import { collection, query, orderBy, addDoc, deleteDoc, doc, Timestamp } from 'firebase/firestore'
import type { Recipe, RecipeDraft, RecipeIngredientLine } from '~/types/recipe'
import type { Ingredient } from '~/types/ingredient'
import { RECIPE_TYPES, isBaseRecipe, recipeTypeIcon, recipeTypeLabel, type RecipeType } from '~/utils/recipeType'
import { baseKey, lineBaseId, lineSourceKey, refId } from '~/utils/recipeLineSource'
import { formatRecipeTitles } from '~/utils/recipeUsage'
import { matchesSearch } from '~/utils/search'
import { recipeTagKey, recipeTagVocabulary } from '~/utils/recipeTags'
import { macrosForRecipe } from '~/utils/recipeNutrition'
import { recipeBaseIds, recipeContents, recipeIngredientIds, recipesUsingBase, withRecipeBases } from '~/utils/recipeBases'
import type { IngredientMacros } from '~/utils/ingredientNutrition'
import { sortList, type SortState } from '~/utils/listSort'
import { DEFAULT_RECIPE_SORT, RECIPE_MENU_SORT_OPTIONS, recipeSortValue, type RecipeSortKey } from '~/utils/recipeSort'

useSeoMeta({
  title: 'Dashboard - Recettes - Mealfit',
  description: 'Dashboard - Recettes - Mealfit',
})

const db = useFirestore()
const user = useCurrentUser()
const toast = useToast()
const photos = useRecipePhotos()
const { canEdit } = useCatalogRights()

const recipes = useCollection<Recipe>(() => {
  const uid = user.value?.uid
  if (!uid) return null

  return query(
    collection(db, 'recipes'),
    // or(
    //   where('owner', '==', uid),
    //   where('owner', '==', null)
    // ),
    orderBy('title', 'asc')
  )
})
await recipes.promise.value

/** Vrai tant que l'utilisateur n'est pas résolu (requête non lancée) ou que la première lecture Firestore n'est pas revenue. */
const recipesLoading = computed(() => !user.value || recipes.pending.value)

/** Catalogue d'ingrédients pour résoudre les macros affichées sur les cartes et les lignes des fiches recette. */
const ingredients = useCollection<Ingredient>(() => {
  const uid = user.value?.uid
  if (!uid) return null

  return query(
    collection(db, 'ingredients'),
    // or(
    //   where('owner', '==', uid),
    //   where('owner', '==', null)
    // )
  )
})
/** Ingrédients, plus un ingrédient virtuel par recette de base : les lignes de base se résolvent comme les autres. */
const ingredientsById = computed(() => withRecipeBases(ingredients.value, recipes.value ?? []))
const recipesById = computed(() => new Map((recipes.value ?? []).map(r => [r.id, r])))

const searchQuery = ref('')

/** `shortLabel` : libellé des boutons sous sm, où les cinq types doivent tenir sur une ligne. */
const typeOptions = RECIPE_TYPES.map(t => ({
  value: t,
  label: recipeTypeLabel(t),
  shortLabel: t === 'BREAKFAST' ? 'Pet. Déj.' : recipeTypeLabel(t),
  icon: recipeTypeIcon(t) ?? undefined
}))
/** Une recette doit être de l'un des types sélectionnés ; aucun = tous les types. */
const selectedTypes = ref<RecipeType[]>([])

const toggleType = (type: RecipeType) => {
  selectedTypes.value = selectedTypes.value.includes(type)
    ? selectedTypes.value.filter(t => t !== type)
    : [...selectedTypes.value, type]
}

/** Ingrédients présents dans au moins une recette, pour ne proposer que des filtres utiles. */
const ingredientOptions = computed(() => {
  const usedIds = new Set<string>()
  for (const r of recipes.value ?? []) {
    for (const id of recipeIngredientIds(r, recipesById.value)) usedIds.add(id)
  }
  return [...usedIds]
    .map(id => ingredientsById.value.get(id))
    .filter((i): i is Ingredient => !!i)
    .map(i => ({ id: i.id, label: i.label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'fr'))
})
/** Bases utilisées par au moins une recette, imbriquées comprises, sous leur clé `recipe:<id>`. */
const baseOptions = computed(() => {
  const usedIds = new Set((recipes.value ?? []).flatMap(r => [...recipeBaseIds(r, recipesById.value)]))
  return [...usedIds]
    .map(id => ({ id: baseKey(id), label: recipesById.value.get(id)!.title }))
    .sort((a, b) => a.label.localeCompare(b.label, 'fr'))
})
/** Menu des ingrédients, suivis des bases maison ; sans base utilisée, un seul groupe sans titre. */
const contentOptions = computed(() => (baseOptions.value.length
  ? [
      [{ type: 'label' as const, label: 'Ingrédients' }, ...ingredientOptions.value.map(i => ({ ...i, icon: 'i-lucide-carrot' }))],
      [{ type: 'label' as const, label: 'Bases maison' }, ...baseOptions.value.map(b => ({ ...b, icon: 'i-lucide-cooking-pot' }))],
    ]
  : [ingredientOptions.value]))
/** Une recette doit contenir tous les ingrédients et toutes les bases (clés `recipe:<id>`) sélectionnés. */
const selectedIngredientIds = ref<string[]>([])

/** Tags du foyer, du plus utilisé au moins utilisé ; le filtre n'apparaît que s'il y en a. */
const tagOptions = computed(() => recipeTagVocabulary(recipes.value ?? []).map(t => ({ id: t.key, label: t.label, count: t.count })))
/** Clés des tags sélectionnés : une recette doit les porter tous. */
const selectedTagKeys = ref<string[]>([])

/** Depuis la fiche d'une recette : la liste ne montre plus que ce tag (les autres filtres restent). */
const filterByTag = (tag: string) => {
  selectedTagKeys.value = [recipeTagKey(tag)]
}

// Un tag renommé ou retiré de toutes les recettes quitte la sélection : sinon il masquerait toute la liste.
watch(tagOptions, (options) => {
  const known = new Set(options.map(o => o.id))
  if (selectedTagKeys.value.some(key => !known.has(key))) selectedTagKeys.value = selectedTagKeys.value.filter(key => known.has(key))
})

/** Livres de cuisine qui ont au moins une recette : le filtre n'apparaît que s'il y en a. */
const { booksById } = useBooks()
const bookOptions = computed(() => {
  const counts = new Map<string, number>()
  for (const r of recipes.value ?? []) {
    if (r.bookId && booksById.value.has(r.bookId)) counts.set(r.bookId, (counts.get(r.bookId) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, label: booksById.value.get(id)!.title, count }))
    .sort((a, b) => a.label.localeCompare(b.label, 'fr'))
})
/** Une recette doit venir de l'un des livres sélectionnés. */
const selectedBookIds = ref<string[]>([])

// Depuis la bibliothèque (« Voir dans Recettes ») : `?livre=<id>` filtre la liste sur ce livre.
const route = useRoute()
const router = useRouter()
watch(() => route.query.livre, (id) => {
  if (typeof id !== 'string') return
  selectedBookIds.value = [id]
  router.replace({ query: { ...route.query, livre: undefined } })
}, { immediate: true })

/** Recettes masquées immédiatement pendant le délai d'annulation d'une suppression (voir confirmDeleteRecipe). */
const pendingDeleteIds = ref(new Set<string>())

const filteredRecipes = computed(() => {
  const list = (recipes.value ?? []).filter(r => !pendingDeleteIds.value.has(r.id)).filter((r) => {
    // La recherche porte sur le titre, les tags et le livre : « batch » trouve les recettes taguées batch,
    // « simplissime » celles de ce livre.
    const book = r.bookId ? booksById.value.get(r.bookId) : undefined
    const matchesQuery = matchesSearch(r.title, searchQuery.value)
      || (r.tags ?? []).some(t => matchesSearch(t, searchQuery.value))
      || (!!book && matchesSearch(book.title, searchQuery.value))
    const matchesBook = selectedBookIds.value.length === 0 || (!!r.bookId && selectedBookIds.value.includes(r.bookId))
    const matchesType = selectedTypes.value.length === 0 || (!!r.type && selectedTypes.value.includes(r.type))
    const matchesIngredients = selectedIngredientIds.value.length === 0 || (() => {
      // Les ingrédients des bases comptent : un plat aux pickles d'oignons « contient » de l'oignon.
      const ids = new Set([
        ...recipeIngredientIds(r, recipesById.value),
        ...[...recipeBaseIds(r, recipesById.value)].map(baseKey),
      ])
      return selectedIngredientIds.value.every(id => ids.has(id))
    })()
    const matchesTags = selectedTagKeys.value.length === 0 || (() => {
      const recipeTagKeys = new Set((r.tags ?? []).map(recipeTagKey))
      return selectedTagKeys.value.every(key => recipeTagKeys.has(key))
    })()
    return matchesQuery && matchesType && matchesIngredients && matchesTags && matchesBook
  })

  return sortList(list, r => recipeSortValue(r, sort.value.key, recipeMacrosById.value.get(r.id) ?? null, recipeContentsById.value.get(r.id)?.ingredientCount ?? 0), sort.value.direction, r => r.title)
})

const viewMode = useViewMode('recipes')


/** Tri commun aux deux vues (non mémorisé) : en-têtes de colonnes en vue liste desktop, champ « Trier par » ailleurs. */
const sort = ref<SortState<RecipeSortKey>>({ ...DEFAULT_RECIPE_SORT })

/**
 * Critères du champ « Trier par » (les mêmes dans les deux vues). Un tri posé depuis un en-tête absent du menu
 * (type, en vue liste desktop) repasse au tri par nom en revenant aux cartes, pour que le menu affiche un critère connu.
 */
const sortOptions = RECIPE_MENU_SORT_OPTIONS
watch(viewMode, () => {
  if (!sortOptions.some(o => o.key === sort.value.key)) sort.value = { ...DEFAULT_RECIPE_SORT }
})

/**
 * Macros par part de chaque recette (pour 100 g d'une base), pour le tri et la vue liste ; `null` quand rien n'est
 * calculable.
 */
const recipeMacrosById = computed(() => new Map<string, IngredientMacros | null>(
  (recipes.value ?? []).map((r) => {
    const macros = isBaseRecipe(r)
      ? ingredientsById.value.get(baseKey(r.id))?.valuesBy100 ?? { calories: 0, protein: 0, carbohydrates: 0, fat: 0 }
      : macrosForRecipe(r.ingredients, ingredientsById.value, r.persons ?? 1)
    const hasMacros = macros.calories > 0 || macros.protein > 0 || macros.carbohydrates > 0 || macros.fat > 0
    return [r.id, hasMacros ? macros : null]
  })
))

/** Nombre d'ingrédients (bases dépliées) et bases de chaque recette, pour le tri et les deux vues. */
const recipeContentsById = computed(() => new Map(
  (recipes.value ?? []).map(r => [r.id, recipeContents(r, recipesById.value)])
))

const recipeListHeaderLabel = computed(() => {
  const n = filteredRecipes.value.length
  const q = searchQuery.value.trim()
  if (n === 0) return q ? 'Aucun résultat' : 'Aucune recette'
  if (n === 1) return '1 Recette'
  return `${n} Recettes`
})

const hasActiveFilters = computed(() =>
  !!searchQuery.value.trim()
  || selectedTypes.value.length > 0
  || selectedIngredientIds.value.length > 0
  || selectedTagKeys.value.length > 0
  || selectedBookIds.value.length > 0
)

const resetFilters = () => {
  searchQuery.value = ''
  selectedTypes.value = []
  selectedIngredientIds.value = []
  selectedTagKeys.value = []
  selectedBookIds.value = []
}

const formOpen = ref(false)
const editingRecipe = ref<Recipe | null>(null)

/** Brouillon lu sur des photos, qui pré-remplit le formulaire de création ; vidé pour une saisie manuelle. */
const recipeDraft = shallowRef<RecipeDraft | null>(null)
const photoReaderOpen = ref(false)

const addRecipe = () => {
  editingRecipe.value = null
  recipeDraft.value = null
  formOpen.value = true
}

const addRecipeFromPhoto = () => {
  photoReaderOpen.value = true
}

const onRecipeRead = (draft: RecipeDraft) => {
  editingRecipe.value = null
  recipeDraft.value = draft
  formOpen.value = true
}

const editRecipe = (recipe: Recipe) => {
  slideoverOpen.value = false
  editingRecipe.value = recipe
  formOpen.value = true
}

/** Crée une copie privée de la recette (y compris une recette publique), suffixée par « (copie) ». */
const duplicateRecipe = async (recipe: Recipe) => {
  if (!user.value) return

  // La copie affiche la même photo sans en devenir propriétaire (pas de `imagePath`) : la supprimer ne retire pas le fichier.
  const { id: _id, isPublic: _isPublic, owner: _owner, createdAt: _createdAt, updatedAt: _updatedAt, imagePath: _imagePath, ingredients, ...rest } = recipe
  const title = `${recipe.title} (copie)`
  const now = Timestamp.now()

  // VueFire résout les références : on reconstruit de vraies DocumentReference à partir des ids.
  const ingredientLines: RecipeIngredientLine[] = (ingredients ?? [])
    .filter(line => lineSourceKey(line))
    .map((line) => {
      const ingredientId = refId(line.ingredientRef)
      const copy: RecipeIngredientLine = ingredientId
        ? { ingredientRef: doc(db, 'ingredients', ingredientId), quantity: line.quantity }
        : { recipeRef: doc(db, 'recipes', lineBaseId(line)!), quantity: line.quantity }
      if (line.unit) copy.unit = line.unit
      return copy
    })

  try {
    const created = await addDoc(collection(db, 'recipes'), {
      ...rest,
      title,
      ingredients: ingredientLines,
      owner: user.value.uid,
      createdAt: now,
      updatedAt: now,
    })
    toast.add({
      title: 'Recette dupliquée',
      description: `« ${title} » a été ajoutée à vos recettes`,
      color: 'success',
      actions: [{
        label: 'Modifier',
        color: 'neutral',
        variant: 'outline',
        onClick: () => {
          const copy = recipes.value.find(r => r.id === created.id)
          if (copy) editRecipe(copy)
        }
      }]
    })
  } catch (error: any) {
    console.error('Erreur lors de la duplication:', error)
    toast.add({
      title: 'Erreur',
      description: `« ${recipe.title} » n'a pas pu être dupliquée : ${error.message || 'une erreur est survenue'}.`,
      color: 'error'
    })
  }
}

const slideoverOpen = ref(false)
const selectedRecipe = ref<Recipe | null>(null)

const selectRecipe = (recipe: Recipe) => {
  selectedRecipe.value = recipe
  slideoverOpen.value = true
}

const recipeToDelete = ref<Recipe | null>(null)
const deleteDialogOpen = ref(false)

/** Une base utilisée par des recettes ne se supprime pas : ces recettes perdraient une partie de leurs ingrédients. */
const askDeleteRecipe = (recipe: Recipe) => {
  const usedIn = recipesUsingBase(recipes.value ?? [], recipe.id)
  if (usedIn.length) {
    toast.add({
      title: 'Suppression impossible',
      description: `« ${recipe.title} » est utilisée dans ${usedIn.length > 1 ? `${usedIn.length} recettes` : 'la recette'} ${formatRecipeTitles(usedIn)}. Retirez-la de ces recettes avant de la supprimer.`,
      color: 'warning',
      icon: 'i-lucide-link',
    })
    return
  }
  recipeToDelete.value = recipe
  deleteDialogOpen.value = true
}

const deleteConfirmDescription = computed(() => {
  const title = recipeToDelete.value?.title
  return title
    ? `« ${title} » sera supprimée après un court délai, le temps d'annuler si besoin.`
    : undefined
})

const DELETE_GRACE_PERIOD_MS = 6000
/** Handles des suppressions programmées mais pas encore exécutées (délai d'annulation en cours), par id de recette. */
const pendingDeleteTimeouts = new Map<string, ReturnType<typeof setTimeout>>()

const performDelete = async (recipe: Recipe) => {
  const { id, title } = recipe
  try {
    await deleteDoc(doc(db, 'recipes', id))
  } catch (error: any) {
    console.error('Erreur lors de la suppression:', error)
    // La suppression a échoué : on réaffiche la carte, masquée depuis le clic sur « Supprimer ».
    pendingDeleteIds.value.delete(id)
    toast.add({
      title: 'Erreur',
      description: `« ${title} » n'a pas pu être supprimée : ${error.message || 'une erreur est survenue'}.`,
      color: 'error'
    })
    return
  }
  pendingDeleteIds.value.delete(id)
  photos.removeIfUnused(recipe)
}

const confirmDeleteRecipe = () => {
  const recipe = recipeToDelete.value
  if (!recipe) return

  deleteDialogOpen.value = false
  recipeToDelete.value = null

  const { id, title } = recipe
  pendingDeleteIds.value.add(id)

  const timeout = setTimeout(() => {
    pendingDeleteTimeouts.delete(id)
    performDelete(recipe)
  }, DELETE_GRACE_PERIOD_MS)
  pendingDeleteTimeouts.set(id, timeout)

  toast.add({
    title: 'Recette supprimée',
    description: `« ${title} » sera définitivement supprimée.`,
    color: 'neutral',
    actions: [{
      label: 'Annuler',
      color: 'neutral',
      variant: 'outline',
      onClick: () => {
        const pending = pendingDeleteTimeouts.get(id)
        if (!pending) return
        clearTimeout(pending)
        pendingDeleteTimeouts.delete(id)
        pendingDeleteIds.value.delete(id)
        toast.add({ title: 'Suppression annulée', description: `« ${title} » a été conservée`, color: 'success' })
      }
    }]
  })
}
</script>

<template>
  <UDashboardPanel id="recipes" :ui="{ body: 'p-0 sm:p-0 gap-0 sm:gap-0 lg:overflow-hidden' }">
    <template #header>
      <UDashboardNavbar title="Recettes">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>

        <template #right>
          <!-- Sur téléphone, icône seule : les deux boutons tiennent à côté du titre. -->
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-scan-text"
            aria-label="Ajouter une recette depuis une photo"
            :ui="{ label: 'hidden sm:inline' }"
            label="Depuis une photo"
            @click="addRecipeFromPhoto"
          />
          <UButton color="primary" @click="addRecipe">
            <UIcon name="i-lucide-plus" class="size-5 shrink-0" />
            Ajouter une recette
          </UButton>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <!-- À partir de lg, la barre de filtres reste fixe et seule la zone de liste défile ; les deux réservent la même gouttière
           de barre de défilement pour garder le même alignement gauche/droite en vue cartes et en vue liste. -->
      <div class="flex flex-col lg:flex-1 lg:min-h-0">
        <div class="flex flex-col gap-3 shrink-0 px-4 sm:px-6 pt-4 pb-4 lg:overflow-y-hidden lg:[scrollbar-gutter:stable]">
          <!-- Recherche, types, ingrédients et tags sur une ligne à partir de 2xl ; en dessous, la recherche garde sa propre ligne. -->
          <div class="flex flex-col 2xl:flex-row 2xl:items-center gap-3">
            <UInput
              v-model="searchQuery"
              type="search"
              enterkeyhint="search"
              autocomplete="off"
              spellcheck="false"
              data-form-type="other"
              data-lpignore="true"
              icon="i-lucide-search"
              size="md"
              variant="outline"
              placeholder="Rechercher une recette..."
              class="w-full 2xl:flex-1 2xl:min-w-0"
              :ui="{ base: NAME_FIELD_BASE }"
            />
            <!-- Types puis menus ingrédients et tags : sur une ligne à partir de lg ; en dessous, les deux menus partagent la leur (dès sm). -->
            <div class="flex flex-col lg:flex-row lg:items-center gap-3 2xl:shrink-0">
              <!-- Boutons bascule, comme dans la fenêtre d'ajout d'un repas ; plusieurs types peuvent être actifs à la fois. -->
              <!-- p-0.5 : boutons sm (28 px) + 4 px = 32 px, la hauteur des champs ; les lignes de filtres et de tri tombent ainsi au même endroit que sur la page Ingrédients. -->
              <!-- Une seule ligne partout : sous sm, icônes et libellés complets ne tiennent pas, les boutons n'y gardent qu'un libellé court (« Pet. Déj. »). -->
              <div role="group" aria-label="Filtrer par type de plat" class="flex flex-nowrap gap-1 rounded-lg bg-elevated p-0.5 lg:shrink-0">
                <UButton
                  v-for="option in typeOptions"
                  :key="option.value"
                  :color="selectedTypes.includes(option.value) ? 'primary' : 'neutral'"
                  :variant="selectedTypes.includes(option.value) ? 'solid' : 'outline'"
                  size="sm"
                  :aria-label="option.label"
                  :title="option.label"
                  :aria-pressed="selectedTypes.includes(option.value)"
                  class="flex-1 min-w-0 justify-center px-1.5 sm:px-2.5 lg:flex-none"
                  @click="toggleType(option.value)"
                >
                  <UIcon v-if="option.icon" :name="option.icon" class="hidden sm:inline-flex size-4 shrink-0" aria-hidden="true" />
                  <span class="truncate sm:hidden">{{ option.shortLabel }}</span>
                  <span class="hidden sm:inline truncate">{{ option.label }}</span>
                </UButton>
              </div>
              <div class="flex flex-col sm:flex-row gap-3 lg:min-w-0 lg:flex-1 2xl:flex-none">
                <USelectMenu
                  v-model="selectedIngredientIds"
                  :items="contentOptions"
                  value-key="id"
                  multiple
                  placeholder="Tous les ingrédients"
                  :search-input="{ placeholder: baseOptions.length ? 'Rechercher un ingrédient ou une base...' : 'Rechercher un ingrédient...' }"
                  icon="i-lucide-carrot"
                  class="w-full sm:min-w-0 sm:flex-1 2xl:w-64 2xl:flex-none"
                />
                <USelectMenu
                  v-if="tagOptions.length"
                  v-model="selectedTagKeys"
                  :items="tagOptions"
                  value-key="id"
                  multiple
                  placeholder="Tous les tags"
                  :search-input="{ placeholder: 'Rechercher un tag...' }"
                  icon="i-lucide-tag"
                  aria-label="Filtrer par tag"
                  class="w-full sm:min-w-0 sm:flex-1 2xl:w-56 2xl:flex-none"
                >
                  <template #item-trailing="{ item }">
                    <span class="text-xs text-dimmed tabular-nums">{{ item.count }}</span>
                  </template>
                </USelectMenu>
                <USelectMenu
                  v-if="bookOptions.length || selectedBookIds.length"
                  v-model="selectedBookIds"
                  :items="bookOptions"
                  value-key="id"
                  multiple
                  placeholder="Tous les livres"
                  :search-input="{ placeholder: 'Rechercher un livre...' }"
                  icon="i-lucide-book-open"
                  aria-label="Filtrer par livre"
                  class="w-full sm:min-w-0 sm:flex-1 2xl:w-56 2xl:flex-none"
                >
                  <template #item-trailing="{ item }">
                    <span class="text-xs text-dimmed tabular-nums">{{ item.count }}</span>
                  </template>
                </USelectMenu>
              </div>
            </div>
          </div>
          <!-- Sous les filtres : résultat, tri et choix de la vue, toujours sur une seule ligne (contrôles condensés en mobile). -->
          <div class="flex items-center gap-2 sm:gap-3">
            <div class="flex items-center gap-2 sm:gap-3 min-w-0">
              <p class="text-sm font-medium text-highlighted whitespace-nowrap">
                {{ recipeListHeaderLabel }}
              </p>
              <UButton
                v-if="hasActiveFilters"
                aria-label="Réinitialiser les filtres"
                icon="i-lucide-funnel-x"
                color="neutral"
                variant="link"
                size="xs"
                class="p-0"
                @click="resetFilters"
              >
                <span class="hidden sm:inline">Réinitialiser les filtres</span>
              </UButton>
            </div>
            <div class="flex items-center gap-2 ml-auto">
              <!-- En vue liste desktop, ce sont les en-têtes de colonnes qui trient. -->
              <SortControl v-model="sort" :options="sortOptions" :class="viewMode === 'list' && 'lg:hidden'" />
              <ViewModeToggle v-model="viewMode" />
            </div>
          </div>
        </div>

        <!-- Zone qui défile (à partir de lg) : la liste est rognée sous la barre, rien ne passe derrière.
             En vue liste, c'est le cadre du tableau qui défile : la zone ne défile pas mais garde sa gouttière (même alignement). -->
        <div
          class="flex flex-col gap-4 px-4 sm:px-6 pb-6 lg:flex-1 lg:min-h-0 lg:[scrollbar-gutter:stable]"
          :class="viewMode === 'list' ? 'lg:overflow-y-hidden' : 'lg:overflow-y-auto'"
        >
          <UEmpty
            v-if="!recipesLoading && recipes.length === 0"
            class="py-12"
            icon="i-lucide-chef-hat"
            title="Aucune recette"
            description="Ajoutez votre première recette pour la retrouver ici."
            :actions="[
              { label: 'Ajouter une recette', icon: 'i-lucide-plus', onClick: addRecipe },
              { label: 'Depuis une photo', icon: 'i-lucide-scan-text', color: 'neutral', variant: 'outline', onClick: addRecipeFromPhoto },
            ]"
          />
          <UEmpty
            v-else-if="!recipesLoading && filteredRecipes.length === 0"
            class="py-12"
            icon="i-lucide-search-x"
            title="Aucune recette trouvée"
            description="Essayez un autre terme de recherche ou ajoutez une nouvelle recette."
            :actions="hasActiveFilters ? [{ label: 'Réinitialiser les filtres', icon: 'i-lucide-funnel-x', color: 'neutral', variant: 'outline', onClick: resetFilters }] : undefined"
          />
          <RecipeList
            v-else-if="viewMode === 'list'"
            v-model:sort="sort"
            :recipes="filteredRecipes"
            :macros-by-id="recipeMacrosById"
            :contents-by-id="recipeContentsById"
            :can-edit="canEdit"
            :loading="recipesLoading"
            @select="selectRecipe"
            @edit="editRecipe"
            @duplicate="duplicateRecipe"
            @delete="askDeleteRecipe"
          />
          <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <template v-if="recipesLoading">
              <div
                v-for="i in 8"
                :key="`skeleton-${i}`"
                class="rounded-xl border border-default bg-default overflow-hidden flex flex-col"
              >
                <USkeleton class="w-full h-36 rounded-none" />
                <div class="p-4 flex flex-col gap-2 flex-1">
                  <div class="flex items-start justify-between gap-2">
                    <USkeleton class="h-5 w-2/3" />
                    <USkeleton class="size-5 rounded-full shrink-0" />
                  </div>
                  <USkeleton class="h-4 w-32 mt-1" />
                  <div class="flex items-center gap-2 mt-auto pt-2 border-t border-default">
                    <USkeleton class="h-5 w-24 rounded-full" />
                    <USkeleton class="h-5 w-20 rounded-full" />
                  </div>
                </div>
              </div>
            </template>
            <template v-else>
              <RecipeCard
                v-for="recipe in filteredRecipes"
                :key="recipe.id"
                :recipe="recipe"
                :contents="recipeContentsById.get(recipe.id)!"
                :ingredients-by-id="ingredientsById"
                :editable="canEdit(recipe)"
                @select="selectRecipe(recipe)"
                @edit="editRecipe(recipe)"
                @duplicate="duplicateRecipe(recipe)"
                @delete="askDeleteRecipe(recipe)"
              />
            </template>
          </div>
        </div>
      </div>
    </template>
  </UDashboardPanel>

  <RecipeDetailSlideover
    v-model:open="slideoverOpen"
    :recipe="selectedRecipe"
    :ingredients-by-id="ingredientsById"
    @select-tag="filterByTag"
  />

  <RecipeFormSlideover
    v-model:open="formOpen"
    :recipe="editingRecipe"
    :draft="recipeDraft"
  />

  <RecipePhotoReaderSlideover
    v-model:open="photoReaderOpen"
    :ingredients="ingredients"
    @read="onRecipeRead"
  />

  <ConfirmDialog
    v-model:open="deleteDialogOpen"
    title="Supprimer cette recette ?"
    :description="deleteConfirmDescription"
    confirm-label="Supprimer"
    confirm-color="error"
    confirm-icon="i-lucide-trash-2"
    @confirm="confirmDeleteRecipe"
  />
</template>
