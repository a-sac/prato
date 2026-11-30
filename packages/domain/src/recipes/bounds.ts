/** Plausibility limits for recipes (a net for model-provided numbers). Changing one needs an ADR. */
export const RECIPE_BOUNDS = {
  servings: { min: 1, max: 50 },
  minutes: { min: 0, max: 600 },
  ingredients: { min: 1, max: 60 },
  steps: { min: 1, max: 40 },
  tags: { max: 20 },
  qty: {
    mass: { min: 0, max: 5000 }, // g and ml, exclusive min
    unit: { min: 0, max: 100, step: 0.25 }, // exclusive min
  },
  gramsEach: { min: 1, max: 2000 },
  gramsMax: 5000,
  text: { name: 80, step: 600, notes: 1000, url: 300 },
  slug: /^[a-z0-9-]{1,40}$/,
} as const;
