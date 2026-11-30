import type { AiCallUsage } from '#shared/types/aiUsage'

/**
 * Tarifs Anthropic en dollars par million de tokens (entrée, écriture en cache, lecture en cache, sortie).
 * À mettre à jour quand un tarif change : le coût est figé dans chaque log au moment de l'appel, l'historique ne bouge pas.
 * Un modèle absent (repli inattendu) est compté au tarif d'Opus 5.5.
 */
const PRICES_PER_MTOK: Record<string, { input: number, cacheWrite: number, cacheRead: number, output: number }> = {
  'claude-opus-5-5': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  'claude-opus-5': { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
  'claude-opus-4-8': { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
  'claude-sonnet-5-5': { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
}
const DEFAULT_PRICE = PRICES_PER_MTOK['claude-opus-5-5']!

/** Sous-ensemble de `response.usage` dont le coût dépend. */
type Usage = {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

/**
 * Consommation d'un appel, renvoyée au navigateur avec la réponse (ou dans `data.usage` de l'erreur quand Claude a
 * répondu mais que la réponse est refusée) : c'est lui qui l'enregistre dans `aiUsage`. Le tarif reste ici.
 */
export function aiCallUsage(model: string, usage: Usage): AiCallUsage {
  const price = PRICES_PER_MTOK[model] ?? DEFAULT_PRICE
  const inputTokens = usage.input_tokens ?? 0
  const outputTokens = usage.output_tokens ?? 0
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0
  const costUsd = (
    inputTokens * price.input
    + cacheWriteTokens * price.cacheWrite
    + cacheReadTokens * price.cacheRead
    + outputTokens * price.output
  ) / 1_000_000
  return { model, inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens, costUsd }
}
