/**
 * The plan draft format Claude sends to `plan_rules` `save_draft` (spec 022), as a compact TS-like
 * string. The single source for the `importar-plano` prompt and the hint on `badShape` errors; the
 * strict parser (`server/plan-rules/parse.ts`) accepts exactly this. `estimated: true` marks a
 * value the plan does not print (ADR-037); printed values carry no marker.
 */
export const PLAN_DRAFT_SHAPE =
  '{groups:[{id:slug,name,equivalents:[{food,grams,measure?}]}], ' +
  'slots:[{kind:breakfast|midMorning|lunch|afternoonSnack|dinner|supper|preWorkout|postWorkout, ' +
  'dayTypes:[rest|training], exchanges:[{groupId,portions(×0.25)}], targets?:T, notes?}], ' +
  'daily:{rest:T, training?:T}, ' +
  'rules:[{kind:count,id,subject:{type:group|tag,id},per:day|week,min?,max?,text}|{kind:note,id,text}], ' +
  'tolerance?:{pct}, notes?}; ' +
  'T={kcal?,proteinG?,carbsG?,fatG?,fibreG?: {min,max,estimated?:true}} ' +
  '(point value: min = max; {} if not stated; estimated:true only for a value the plan does not print, as a range)';
