import { useParams } from '@tanstack/react-router';
import { t } from '@/i18n';
import { EditorFrame } from '@/plan/EditorFrame';
import { SlotEditor } from '@/plan/SlotEditor';

/** Editar refeição (spec 023f): `nova` adds a slot, a number edits the slot at that index. */
export function PlanoEditarRefeicao() {
  const { index } = useParams({ from: '/_app/eu/plano/editar/refeicao/$index' });
  const slotIndex = index === 'nova' ? null : /^\d+$/.test(index) ? Number(index) : -1;
  return (
    <EditorFrame
      title={t(slotIndex === null ? 'screens.plan.slot.newTitle' : 'screens.plan.slot.title')}
    >
      {(ctx) => <SlotEditor key={index} ctx={ctx} index={slotIndex} />}
    </EditorFrame>
  );
}
