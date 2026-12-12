import { useParams } from '@tanstack/react-router';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import { EditorFrame } from '@/plan/EditorFrame';
import { resolveIndex } from '@/plan/item-index';
import { RuleEditor } from '@/plan/RuleEditor';

/** Editar uma regra (spec 023g): `nova` adds one. */
export function PlanoEditarRegra() {
  const { index } = useParams({ from: '/_app/eu/plano/editar/regra/$index' });
  return (
    <EditorFrame
      title={t(
        index === 'nova' ? 'screens.plan.editor.rule.newTitle' : 'screens.plan.editor.rule.title',
      )}
    >
      {(ctx) => {
        const at = resolveIndex(index, ctx.base.rules.length);
        if (at === 'gone')
          return <NoticeBox tone="warning">{t('screens.plan.editor.itemGone')}</NoticeBox>;
        return <RuleEditor ctx={ctx} index={at} />;
      }}
    </EditorFrame>
  );
}
