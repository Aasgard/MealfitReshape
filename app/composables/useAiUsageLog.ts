import { addDoc, collection, serverTimestamp } from 'firebase/firestore'
import { useCurrentUser, useFirestore } from 'vuefire'
import type { AiCallUsage, AiFeature } from '#shared/types/aiUsage'

/**
 * Journal des appels à Claude (collection `aiUsage`), lu par la page admin Consommation IA. Seuls les appels menés
 * à bien sont comptés : le serveur calcule la consommation et la renvoie avec sa réponse, le navigateur de
 * l'utilisateur l'enregistre ici. Un enregistrement raté ne gêne jamais l'utilisateur : il est signalé en console.
 */
export function useAiUsageLog() {
  const db = useFirestore()
  const user = useCurrentUser()

  function logCall(feature: AiFeature, usage: AiCallUsage | undefined, photos: number, startedAt: number) {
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
      photos,
      createdAt: serverTimestamp(),
    }).catch(error => console.error('Journalisation de la consommation IA impossible :', error))
  }

  return { logCall }
}
