import { useParams } from '@tanstack/react-router';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import { EditorFrame } from '@/plan/EditorFrame';
import { GroupEditor } from '@/plan/GroupEditor';
import { resolveIndex } from '@/plan/item-index';

/** Editar um grupo de equivalentes (spec 023g): `nova` adds one. */
export function PlanoEditarGrupo() {
  const { index } = useParams({ from: '/_app/eu/plano/editar/grupo/$index' });
  return (
    <EditorFrame
      title={t(
        index === 'nova' ? 'screens.plan.editor.group.newTitle' : 'screens.plan.editor.group.title',
      )}
    >
      {(ctx) => {
        const at = resolveIndex(index, ctx.base.groups.length);
        if (at === 'gone')
          return <NoticeBox tone="warning">{t('screens.plan.editor.itemGone')}</NoticeBox>;
        return <GroupEditor ctx={ctx} index={at} />;
      }}
    </EditorFrame>
  );
}
