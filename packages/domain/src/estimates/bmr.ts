import type { Sex } from './types';

/** Mifflin-St Jeor (1990), kcal/day. */
export function mifflinStJeor(sex: Sex, kg: number, cm: number, age: number): number {
  return 10 * kg + 6.25 * cm - 5 * age + (sex === 'male' ? 5 : -161);
}

/** ten Haaf & Weijs (2014) weight-based equation for recreational athletes, kcal/day. */
export function tenHaafWeijs(sex: Sex, kg: number, cm: number, age: number): number {
  return (
    11.936 * kg + 587.728 * (cm / 100) - 8.129 * age + 191.027 * (sex === 'male' ? 1 : 0) + 29.279
  );
}

/** Cunningham (1980) from fat-free mass, kcal/day. */
export function cunningham(kg: number, bodyFatPct: number): number {
  return 500 + 22 * kg * (1 - bodyFatPct / 100);
}
