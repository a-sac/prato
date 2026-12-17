import { t } from '@/i18n';
import { RecipeForm } from '@/recipes/RecipeForm';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';

/** Adicionar receita (spec 026c): the minimal create flow over `POST /api/recipes`. */
export function ReceitaNova() {
  return (
    <>
      <BackLink to="/receitas" label={t('screens.recipes.back')} />
      <Screen title={t('screens.recipes.editor.title')}>
        <RecipeForm />
      </Screen>
    </>
  );
}
