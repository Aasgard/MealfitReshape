/** Fonctionnalité de l'app qui appelle Claude (une route serveur facturée). */
export type AiFeature = 'estimate-macros' | 'read-recipe'

/** Consommation d'un appel, calculée par le serveur et renvoyée avec la réponse (champ `usage`). */
export type AiCallUsage = {
  /** Modèle qui a répondu (peut différer du modèle demandé si l'API a rejoué la requête ailleurs). */
  model: string
  inputTokens: number
  outputTokens: number
  cacheWriteTokens: number
  cacheReadTokens: number
  /** Coût estimé au tarif en vigueur le jour de l'appel, en dollars US. */
  costUsd: number
}

/**
 * Un appel facturé à Claude, document de la collection `aiUsage` (écrit par le navigateur de l'utilisateur).
 * Les pannes de l'API (rien de facturé) ne sont pas enregistrées.
 */
export type AiUsageEntry = AiCallUsage & {
  id: string
  uid: string
  feature: AiFeature
  /**
   * Claude a répondu mais la réponse n'a pas servi (refus, réponse illisible, photo sans recette) : facturée quand
   * même. Absent des premiers enregistrements, lus comme `false`.
   */
  refused: boolean
  /** Temps d'attente vu par l'utilisateur, réseau compris. */
  durationMs: number
  /** Nombre de photos envoyées. */
  photos: number
  /** ISO 8601. */
  createdAt: string
}

/** Compte qui apparaît dans le journal ; nom et avatar `null` si le document `users` n'existe plus. */
export type AiUsageUser = {
  uid: string
  fullName: string | null
  avatar: string | null
}
