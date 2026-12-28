import type { MealBaseAdjustment, MealType } from './meal'
import type { DishStorage } from './preparedDish'

/** Macros en grammes : d'un jour, ou moyenne par jour d'une semaine. */
export interface MenuWeekMacroBalance {
  protein: number
  carbohydrates: number
  fat: number
  /** Calcium en mg, des seuls aliments où il est renseigné. */
  calcium?: number
}

/** Un jour affiché en en-tête de colonne du calendrier. */
export interface MenuDayHeader {
  /** Date ISO du jour (voir `dayKeyOf`). */
  key: string
  date: Date
  /** Ex: "Lun." */
  dayLabel: string
  /** Ex: "14" */
  dateLabel: string
  isSelected?: boolean
  /** Lundi : début d'une semaine, marqué quand le calendrier en enchaîne plusieurs. */
  isWeekStart?: boolean
}

/** Totaux d'un jour du compte connecté, avec les classes de couleur de leur statut par rapport à l'objectif. */
export interface MenuDayTotals {
  kcal: number
  statusClass: string
  /** Glucides, protéines, lipides : "G", "P", "L". */
  macroItems: { letter: string, value: number, statusClass: string }[]
}

/** Une ligne du calendrier (un type de repas : Petit déj, Déjeuner, ...). */
export interface MenuMealTypeRow {
  key: MealType
  /** Nom complet, lu au survol et par les lecteurs d'écran (la colonne n'affiche que l'icône). */
  label: string
  /** Icône affichée dans la première colonne du calendrier. Ex: "i-lucide-sun" */
  icon: string
  /** Sous-titre affiché sous le libellé. Ex: "Hors plan" */
  avgLabel?: string
}

/** Repas par jour (date ISO) puis par type de repas : entries[dayKey][mealTypeKey]. */
export type MenuWeekEntries = Record<string, Record<string, MenuEntry[]>>

/** Une personne du foyer, telle que le calendrier la montre (bande de son bloc, avatars des repas partagés). */
export interface MenuPerson {
  id: string
  name: string
  photoUrl?: string
}

/** Bloc d'un autre membre du foyer, sous celui du compte connecté : ses repas, dans les mêmes lignes du calendrier. */
export interface MenuMemberRow extends MenuPerson {
  entries: MenuWeekEntries
  /** Kcal du jour par date ISO, « Non compté » exclu. */
  kcalByDay: Record<string, number>
}

/** Un repas/aliment placé dans une case du calendrier. */
export interface MenuEntry {
  id: string
  /** Recette (Firestore `recipes`) dont provient ce repas ; sert à ouvrir sa fiche au clic. Absent pour un aliment ou des macros saisies à la main. */
  recipeId?: string
  /** Aliment (Firestore `ingredients`) dont provient ce repas ; sert à ouvrir sa fiche au clic. */
  ingredientId?: string
  label: string
  /** Quantité affichée sur la carte : "2 parts" pour une recette, "150 g" / "2 × tranche" pour un aliment. Absent pour des macros saisies à la main. */
  quantityLabel?: string
  /** Parts de la recette (ou du plat du stock) mangées dans ce repas ; absent pour un aliment ou des macros saisies à la main. */
  parts?: number
  /** Parts que fait la recette, donc cuisinées par défaut (affichées "1 part /4") ; absent pour un repas pris dans le stock, un aliment ou des macros. */
  recipeParts?: number
  /** Recette de base mangée seule : comptée en grammes, elle ne se met pas au stock en parts. */
  isBase?: boolean
  /** Repas pris dans le stock : où le plat était rangé (icône sur la carte). */
  storage?: DishStorage
  /** Commentaire du plat du stock. Ex : "Ajouter la crème au réchauffage". */
  comment?: string
  kcal: number
  /** Macros d'une part, en grammes arrondis (affichées "G62 P41 L15" : glucides, protéines, lipides). */
  carbohydrates: number
  protein: number
  fat: number
  /** Calcium en mg ; absent quand aucun aliment du repas ne le renseigne. */
  calcium?: number
  /** Bases mangées autrement que prévu par la recette, déjà comptées dans les macros. Ex : « Mayonnaise +20 g ». */
  baseAdjustmentLabel?: string
  /** Ces mêmes bases, telles qu'enregistrées sur le repas : la fiche de la recette les montre à la place des quantités prévues. */
  baseAdjustments?: MealBaseAdjustment[]
}
