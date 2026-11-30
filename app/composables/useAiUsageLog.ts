import { addDoc, collection, serverTimestamp } from 'firebase/firestore'
import { useCurrentUser, useFirestore } from 'vuefire'
import type { AiCallUsage, AiFeature } from '#shared/types/aiUsage'

/** Consommation jointe par le serveur à une réponse refusée (`createError({ data: { usage } })`). */
function usageFromError(cause: unknown): AiCallUsage | undefined {
  const usage = (cause as { data?: { data?: { usage?: AiCallUsage } } }).data?.data?.usage
  return usage && typeof usage.costUsd === 'number' ? usage : undefined
}

/**
 * Journal des appels à Claude (collection `aiUsage`), lu par la page admin Consommation IA. Seuls les appels facturés
 * sont comptés : le serveur calcule la consommation et la renvoie avec sa réponse (ou avec l'erreur d'une réponse
 * refusée), le navigateur de l'utilisateur l'enregistre ici. Un enregistrement raté ne gêne jamais l'utilisateur.
 */
export function useAiUsageLog() {
  const db = useFirestore()
  const user = useCurrentUser()

  function write(feature: AiFeature, usage: AiCallUsage | undefined, refused: boolean, photos: number, startedAt: number) {
    if (!user.value || !usage) return
    // Pas d'await : hors ligne, l'écriture part à la synchronisation suivante.
    addDoc(collection(db, 'aiUsage'), {
      uid: user.value.uid,
      feature,
      model: usage.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      costUsd: usage.costUsd,
      durationMs: Date.now() - startedAt,
      refused,
      photos,
      createdAt: serverTimestamp(),
    }).catch(error => console.error('Journalisation de la consommation IA impossible :', error))
  }

  /** Appel réussi : `usage` vient de la réponse du serveur. */
  function logCall(feature: AiFeature, usage: AiCallUsage | undefined, photos: number, startedAt: number) {
    write(feature, usage, false, photos, startedAt)
  }

  /**
   * Appel en échec : enregistré seulement si Claude a répondu (consommation jointe à l'erreur). Une panne de l'API,
   * une saisie rejetée par le serveur ou une coupure réseau ne coûtent rien et n'apparaissent pas.
   */
  function logFailure(feature: AiFeature, cause: unknown, photos: number, startedAt: number) {
    write(feature, usageFromError(cause), true, photos, startedAt)
  }

  return { logCall, logFailure }
}
