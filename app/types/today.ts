import type { MealBaseAdjustment, MealType } from './meal'
import type { MenuEntry } from './menu'
import type { DishStorage } from './preparedDish'

/** Un repas de la journée : sa ligne du calendrier des menus et son objectif éventuel. */
export type MealSlot = {
  mealType: MealType
  label: string
  /** Objectif kcal du repas ; absent pour les lignes hors plan ("En plus", "Non compté"). */
  targetKcal?: number
  /** Précision affichée pour les lignes hors plan. Ex : "Hors totaux". */
  note?: string
}

/** Un repas de la liste "Manger" de l'accueil, avec ce qui a été enregistré dedans. */
export type TodayMealRow = MealSlot & {
  kcal: number
  entries: MenuEntry[]
}

/** Un récipient à remplir pour une recette de la liste "Cuisiner" : les parts d'un repas. */
export type TodayCookingPortion = {
  key: string
  /** Repas, seulement quand la recette revient à plusieurs repas ce jour-là (sinon le jour suffit). */
  meal?: { label: string, icon: string }
  parts: number
}

/** Les récipients d'un même jour, écrits derrière un seul libellé. Ex : "Auj. ☀ 1 🌇 0,5". */
export type TodayCookingDay = {
  key: string
  /** Jour abrégé. Ex : "Auj.", "Dem.", "Ven.". */
  label: string
  portions: TodayCookingPortion[]
  /** "Décongeler" : jour déjà arrivé alors que ses parts sont encore au congélateur. */
  isLate?: boolean
}

/** Une recette de la liste "Cuisiner" de l'accueil, à préparer en une fois. */
export type TodayCookingRecipe = {
  recipeId: string
  /** Jour où elle se cuisine, `yyyy-MM-dd`. */
  cookDay: string
  title: string
  /** Photo de la recette, affichée à la place de l'icône. */
  imageUrl?: string
  /** Durées de préparation et de cuisson de la recette, en minutes. */
  prepTime?: number
  cookTime?: number
  /** Répartition des parts par jour puis par repas, pour savoir comment la conditionner. */
  days: TodayCookingDay[]
  /** Somme des parts de ces repas, surplus pour le stock compris. */
  parts: number
  /** Parts que fait la recette : alerte quand `parts` n'en fait pas un nombre entier. */
  persons?: number
  /** Parts cuisinées en plus pour le stock, et où elles seront rangées. */
  surplus?: { parts: number, storage: DishStorage }
  /**
   * Version de la fournée, quand des repas prennent d'autres bases que la recette : ce qui change, et les bases à montrer
   * dans la fiche. Une fournée a une ligne par version.
   */
  version?: { key: string, label?: string, baseAdjustments: MealBaseAdjustment[] }
  /** Parts de toute la fournée, toutes versions comprises ; absent = `parts`. */
  batchParts?: number
  /** Autre version d'une fournée déjà listée : le surplus et l'alerte de recette entière sont sur la première ligne. */
  isExtraVersion?: boolean
  /**
   * Recette de base (pickles, sauce) à préparer avant les plats qui l'utilisent, faute d'assez en stock : grammes à
   * préparer et plats qui l'attendent. `parts` vaut alors ces grammes rapportés au rendement (pour la fiche).
   */
  base?: { grams: number, for: string[] }
  /** Cochée « Cuisinée » pour tous ses repas (et son surplus) ; un repas ajouté depuis la décoche. */
  isCooked: boolean
  /** Prévue la veille du jour affiché et pas cochée, alors que des repas l'attendent encore. */
  isLate?: boolean
  /** Ce que cocher la ligne marque : ses repas, tout le foyer compris, et le plat du stock de son surplus. */
  cookedTargets: { mealIds: string[], dishId?: string }
}

/** Un repas d'un plat à sortir du congélateur, tel que listé dans la confirmation. */
export type TodayThawMeal = {
  mealId: string
  /** Ex : "Demain · Déjeuner". */
  label: string
  parts: number
  /** Membre du foyer à qui est ce repas ; absent pour le compte connecté. */
  memberName?: string
}

/** Un plat de la liste "Décongeler" de l'accueil : ses repas encore au congélateur, à sortir la veille. */
export type TodayThawDish = {
  dishId: string
  title: string
  /** Recette d'origine, pour ouvrir sa fiche ; photo affichée à la place de l'icône. */
  recipeId?: string
  imageUrl?: string
  /** Répartition des parts par jour puis par repas, écrite comme dans "Cuisiner". */
  days: TodayCookingDay[]
  /** Somme des parts de ces repas. */
  parts: number
  /** Un repas du jour même est encore au congélateur : il aurait dû sortir la veille. */
  isLate: boolean
  meals: TodayThawMeal[]
}
