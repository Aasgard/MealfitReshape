import { doc } from 'firebase/firestore'
import { useCurrentUser, useDocument, useFirestore } from 'vuefire'
import type { UserDoc } from '~/types/user'

/**
 * Droits sur le catalogue (recettes et ingrédients). Tout le monde voit tout, crée et duplique ; un admin
 * (`users/{uid}.admin` à `true`) modifie et supprime tout, les autres seulement ce qu'ils ont créé (`owner`).
 * Un compte sans le champ n'est pas admin.
 *
 * Masquage d'interface seulement : les règles Firestore n'imposent rien. Tant que le document `users` n'est pas lu,
 * le compte est traité en non-admin (les actions sur ce qui n'est pas à lui apparaissent un instant après).
 */
export function useCatalogRights() {
  const db = useFirestore()
  const user = useCurrentUser()

  const userDoc = useDocument<UserDoc>(() => (user.value ? doc(db, 'users', user.value.uid) : null))
  const isAdmin = computed(() => userDoc.value?.admin === true)
  /**
   * Le document `users` du compte connecté a été lu au moins une fois : `isAdmin` est définitif (et plus seulement
   * « pas encore admin »). Suivi par la promesse de lecture, pas par `pending`, qui vaut `false` avant le premier
   * abonnement et laissait croire un instant à un compte non admin.
   */
  const readUid = ref<string | null>(null)
  watch(() => userDoc.promise.value, (promise) => {
    // Compte auquel appartient cette lecture : celle d'avant la connexion (source vide) ne compte pas.
    const uid = user.value?.uid ?? null
    const settle = () => { if (userDoc.promise.value === promise) readUid.value = uid }
    promise.then(settle, settle)
  }, { immediate: true })
  const rightsLoaded = computed(() => !!user.value && readUid.value === user.value.uid)

  /** Le compte connecté peut modifier ou supprimer cette recette ou cet ingrédient. */
  const canEdit = (item: { owner?: string | null }) =>
    isAdmin.value || (!!item.owner && item.owner === user.value?.uid)

  return { isAdmin, rightsLoaded, canEdit }
}
