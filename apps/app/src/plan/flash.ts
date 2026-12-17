/** A one-shot notice handed from the editor to the review screen it returns to (spec 023e). */
import type { PlanNotice } from './ActivateSection';

let pending: PlanNotice | null = null;

export function setPlanFlash(notice: PlanNotice): void {
  pending = notice;
}

export function takePlanFlash(): PlanNotice | null {
  const n = pending;
  pending = null;
  return n;
}
