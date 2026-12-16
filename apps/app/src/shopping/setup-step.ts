/**
 * Onboarding step descriptor for 028f (ADR-110, spec 064 AC11). 028f adds `'shopping'` to its
 * `OnboardingStep` and step list; until then nothing imports this.
 */
export const shoppingSetupStep = {
  id: 'shopping',
  scope: 'household',
  titleKey: 'screens.shopping.stores.settings.title',
  load: () => import('./ShoppingSettingsSection'),
} as const;
