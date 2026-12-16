import { CONTEXT_BOUNDS, parseEuroCents } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import { useState } from 'react';
import { Button, SelectField, TextField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { householdContextQuery, useHouseholdContextWrite } from '@/context/query';
import type { StoredContext } from '@/context/api';
import { t, type MessageKey } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { storeListQuery, storesKey } from './stores-query';
import type { Store } from './stores-api';

const s = (key: string) => t(`screens.shopping.stores.settings.${key}` as MessageKey);

/** 2000 -> "20", 1850 -> "18,50" (the field's own format). */
function centsText(cents: number | null): string {
  if (cents === null) return '';
  const whole = Math.trunc(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(whole) : `${String(whole)},${String(rest).padStart(2, '0')}`;
}

type Saved = 'budgetSaved' | 'budgetRemoved' | 'mainStoreSaved';

function Form({ stored, stores }: { stored: StoredContext; stores: Store[] }) {
  const online = useOnline();
  const client = useQueryClient();
  const { context, save, notice } = useHouseholdContextWrite('shopping', stored);
  const settings = context.shopping ?? { budgetCents: null, mainStoreId: null };
  const serverText = centsText(stored.context.shopping?.budgetCents ?? null);
  const [text, setText] = useState(serverText);
  const [seen, setSeen] = useState(serverText);
  // A budget write lost to a conflict: show the server's value once the refetch lands.
  const [adoptServer, setAdoptServer] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const failure =
    notice.kind !== 'failed'
      ? null
      : notice.key === 'screens.routine.errors.conflict'
        ? s('conflict')
        : s('saveFailed');
  const conflict = notice.kind === 'failed' && notice.key === 'screens.routine.errors.conflict';
  // Follow the stored budget (another member, a refetch) unless the user has typed over it.
  if (serverText !== seen) {
    setSeen(serverText);
    if (text === seen || (adoptServer && conflict)) {
      setText(serverText);
      setAdoptServer(false);
    }
  }
  const live = stores.some((x) => x.id === settings.mainStoreId);

  async function run(ops: Parameters<typeof save>[0], saved: Saved) {
    if (!online) return;
    setMessage('');
    setAdoptServer(false);
    const ok = await save(ops);
    if (ok) {
      setMessage(s(saved));
      void client.invalidateQueries({ queryKey: storesKey });
      return;
    }
    // The hook already refetches the context. Only a lost budget write may replace the typed text.
    if (ops.some((o) => o.op === 'setBudget')) setAdoptServer(true);
  }

  function validate(): number | null | undefined {
    const trimmed = text.trim();
    const cents = parseEuroCents(trimmed, CONTEXT_BOUNDS.budgetCents);
    if (cents === null) {
      setError(s('badBudget'));
      return undefined;
    }
    setError('');
    return cents;
  }

  return (
    <div className="flex flex-col gap-4">
      {online ? null : (
        <NoticeBox tone="warning" icon={<WifiOff aria-hidden="true" className="size-5" />}>
          {s('needsConnection')}
        </NoticeBox>
      )}
      <form
        noValidate
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!online) return;
          const cents = validate();
          if (cents !== undefined) void run([{ op: 'setBudget', cents }], 'budgetSaved');
        }}
      >
        <TextField
          label={s('budget')}
          hint={s('budgetHint')}
          inputMode="decimal"
          autoComplete="off"
          value={text}
          error={error}
          disabled={!online}
          onChange={(e) => {
            setText(e.target.value);
          }}
          onBlur={() => {
            if (text.trim() !== '') validate();
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" aria-disabled={!online}>
            {s('saveBudget')}
          </Button>
          {settings.budgetCents !== null ? (
            <Button
              type="button"
              aria-disabled={!online}
              className="border border-line bg-surface text-ink"
              onClick={() => {
                if (!online) return;
                setError('');
                setText('');
                void run([{ op: 'setBudget', cents: null }], 'budgetRemoved');
              }}
            >
              {s('removeBudget')}
            </Button>
          ) : null}
        </div>
      </form>
      <SelectField
        label={s('mainStore')}
        hint={s('mainStoreHint')}
        value={live ? (settings.mainStoreId ?? '') : ''}
        disabled={!online}
        onChange={(e) => {
          const id = e.target.value;
          void run([{ op: 'setMainStore', storeId: id === '' ? null : id }], 'mainStoreSaved');
        }}
      >
        <option value="">{s('none')}</option>
        {stores.map((store) => (
          <option key={store.id} value={store.id}>
            {store.name}
          </option>
        ))}
      </SelectField>
      <div role="status">{message ? <p className="text-ink">{message}</p> : null}</div>
      <Notice tone="danger">{failure}</Notice>
    </div>
  );
}

/** Lojas → "Orçamento e loja principal" (spec 064d); also the body of the onboarding step. */
export function ShoppingSettingsSection() {
  const { context: contextApi, stores: storesApi } = useRouter().options.context;
  const ctx = useQuery(householdContextQuery(contextApi));
  const stores = useQuery(storeListQuery(storesApi));
  return (
    <section aria-labelledby="lojas-orcamento" className="flex flex-col gap-3">
      <h2 id="lojas-orcamento" className="text-xl">
        {s('title')}
      </h2>
      {ctx.data && stores.data ? (
        <Form stored={ctx.data} stores={stores.data} />
      ) : ctx.isError || stores.isError ? (
        <Notice tone="danger">{s('loadFailed')}</Notice>
      ) : null}
    </section>
  );
}

export default ShoppingSettingsSection;
