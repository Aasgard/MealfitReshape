import type { AiCallUsage } from './aiUsage'

/** Estimation d'un repas renvoyée par `POST /api/estimate-macros`, en kcal et en grammes. */
export type MacroEstimate = {
  /** Consommation de l'appel, que le navigateur enregistre dans `aiUsage`. */
  usage?: AiCallUsage
  /** Nom court du repas reconnu par Claude. */
  description: string
  /** Détail : aliments et poids estimés, hypothèses de cuisson et de matières grasses. */
  longDescription: string
  kcal: number
  proteines: number
  glucides: number
  lipides: number
}
