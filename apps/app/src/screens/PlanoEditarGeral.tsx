import { t } from '@/i18n';
import { EditorFrame } from '@/plan/EditorFrame';
import { GeneralEditor } from '@/plan/GeneralEditor';

/** Editar o geral do plano (spec 023e): tolerance and notes. */
export function PlanoEditarGeral() {
  return (
    <EditorFrame title={t('screens.plan.editor.generalTitle')}>
      {(ctx) => <GeneralEditor ctx={ctx} />}
    </EditorFrame>
  );
}
