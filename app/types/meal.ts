import type { Timestamp } from 'firebase/firestore'
import type { IngredientMacros } from '~/utils/ingredientNutrition'
import type { DishStorage } from './preparedDish'

/** Ligne du calendrier à laquelle appartient un repas, stockée telle quelle côté Firestore (`meals.mealType`). */
export type MealType = 'BREAKFAST' | 'LUNCH' | 'DINER' | 'SNACK' | 'EXCESS' | 'NOTCOUNT'

/** Nature de ce qui a été mangé, stockée telle quelle côté Firestore (`meals.category`). */
export type MealCategory = 'RECIPE' | 'INGREDIENT' | 'RAW' | 'STOCK'

/**
 * Quantité d'une recette de base (pickles, sauce) réellement mangée dans un repas, quand elle s'écarte de ce que prévoit
 * la recette du plat pour ses parts, ou quand la base n'est pas dans la recette (mayonnaise ajoutée aux frites).
 */
export type MealBaseAdjustment = {
  /** Recette de base (Firestore `recipes`, type `BASE`). */
  recipeId: string
  /** Quantité totale mangée dans ce repas, pas un écart : grammes si `unit` est absent, sinon nombre de fois l'unité. */
  quantity: number
  /** Id d'une portion de la base (clé de `recipe.units`) ; absent = grammes. */
  unit?: string
}

/** Une recette de la base, en nombre de parts. */
export type RecipeMealSource = {
  category: 'RECIPE'
  recipeId: string
  /** Nombre de parts mangées. */
  value: number
  /** Bases mangées en plus ou en moins que prévu ; absent quand tout est comme dans la recette. */
  baseAdjustments?: MealBaseAdjustment[]
}

/** Un ingrédient de la base, en grammes ou en nombre de fois l'une de ses unités. */
export type IngredientMealSource = {
  category: 'INGREDIENT'
  /** Id de l'aliment, ou clé `recipe:<id>` d'une recette de base mangée seule, toujours en grammes (voir `mealBaseId`). */
  ingredientId: string
  /** Id d'une unité de l'ingrédient (clé de `ingredient.units`) ; `null` = quantité en grammes. */
  unitId: string | null
  quantity: number
}

/**
 * Produit scanné (Open Food Facts) d'où un repas « Macros » tire ses valeurs, sans être enregistré comme ingrédient.
 * Copie figée au moment du scan : l'affichage ne dépend jamais d'Open Food Facts. Champs facultatifs omis plutôt
 * qu'`undefined` (refusé par Firestore).
 */
export type ScannedProduct = {
  ean: string
  name: string
  brand?: string
  imageUrl?: string
  /** Base des valeurs : pour 100 g, ou 100 ml pour une boisson. */
  unit: 'g' | 'ml'
  per100: IngredientMacros
  /** Une portion et l'emballage entier, en `unit`, quand Open Food Facts les donne : raccourcis de quantité. */
  serving?: number
  package?: number
  /** Quantité mangée, en `unit`. */
  quantity: number
}

/** Un repas saisi à la main : un libellé et des macros brutes, calculées depuis un produit scanné quand `product` est présent. */
export type RawMealSource = IngredientMacros & {
  category: 'RAW'
  label: string
  product?: ScannedProduct
}

/**
 * Des parts d'un plat du stock (Firestore `preparedDishes`) : ni à cuisiner, ni à acheter. Libellé, macros par part et
 * commentaire sont recopiés du plat au moment du choix : le repas s'affiche même si le plat est retiré du stock.
 */
export type StockMealSource = {
  category: 'STOCK'
  dishId: string
  /** Nombre de parts mangées, décomptées du plat. */
  value: number
  label: string
  /** Macros d'une part. */
  perPart: IngredientMacros
  storage: DishStorage
  /** Jour où ses parts sont passées du congélateur au frigo, `yyyy-MM-dd` (« Décongeler » de l'accueil). */
  thawedOn?: string
  /** Recette d'origine du plat, pour ouvrir sa fiche. */
  recipeId?: string
  comment?: string
}

/** Ce qui a été mangé, sans son contexte (jour, ligne du calendrier, utilisateur). */
export type MealSource = RecipeMealSource | IngredientMealSource | RawMealSource | StockMealSource

/**
 * Un repas de la collection Firestore `meals`.
 * En lecture depuis VueFire, chaque document a aussi un `id`.
 */
export type Meal = MealSource & {
  id: string
  /** Utilisateur auquel le repas est rattaché (uid, identifiant du document `users`). */
  user: string
  /** Jour du repas (minuit, heure locale). */
  date: Timestamp
  mealType: MealType
  /**
   * Recettes cochées « Cuisinée » pour ce repas : id de la recette ou d'une de ses bases → jour où elle l'a été
   * (`yyyy-MM-dd`). Par recette : changer celle du repas ne laisse pas la nouvelle cochée. Pas recopié avec le repas.
   */
  cooked?: Record<string, string>
  createdAt?: Timestamp
}
