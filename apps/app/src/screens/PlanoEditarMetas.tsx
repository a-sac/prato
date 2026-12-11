import { t } from '@/i18n';
import { DailyEditor } from '@/plan/DailyEditor';
import { EditorFrame } from '@/plan/EditorFrame';

/** Editar metas diárias (spec 023e): one `PlanEdit` of kind `daily` over `/api/me/plan`. */
export function PlanoEditarMetas() {
  return (
    <EditorFrame title={t('screens.plan.editor.dailyTitle')}>
      {(ctx) => <DailyEditor ctx={ctx} />}
    </EditorFrame>
  );
}
