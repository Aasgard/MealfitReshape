/**
 * En-tête des fenêtres et panneaux : la croix est dans le flux, et non posée par-dessus (défaut de Nuxt UI), pour
 * qu'un titre long passe à la ligne au lieu de glisser dessous.
 */
const DIALOG_HEADER_SLOTS = {
  wrapper: 'min-w-0 flex-1 wrap-break-word',
  close: 'static shrink-0 self-start',
}

export default defineAppConfig({
  app: {
    name: 'Mealfit',
    logoPath: '/logo.jpg'
  },
  ui: {
    colors: {
      primary: 'indigo',
      neutral: 'neutral'
    },
    modal: { slots: DIALOG_HEADER_SLOTS },
    slideover: { slots: DIALOG_HEADER_SLOTS }
  }
})