import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { DelayedLoadingState, EmptyState } from '@/components/states';
import { t, type MessageKey } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';
import type { Store, StoresError } from '@/shopping/stores-api';
import { ShoppingSettingsSection } from '@/shopping/ShoppingSettingsSection';
import { storeListQuery, storesKey } from '@/shopping/stores-query';

const s = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.shopping.stores.${key}` as MessageKey, vars);

const NAME_MAX = 40;
const listClass = 'flex flex-col gap-3';
const buttonClass = `inline-flex min-h-11 min-w-11 items-center justify-center rounded-input px-4 font-semibold aria-disabled:opacity-50 ${nativeNeutralButtonClass}`;

/** The message for a failed save; a name clash or the store limit are specific, the rest generic. */
function errorText(error: StoresError): string {
  if (error === 'network') return s('needsConnection');
  if (error.code === 'STORE_NAME_TAKEN' || error.code === 'STORE_NAME_ARCHIVED') {
    return s('nameTaken');
  }
  if (error.code === 'STORE_LIMIT') return s('limit');
  return s('saveFailed');
}

/** Client-side checks that mirror the server; the server still decides. */
function checkName(raw: string): string {
  const name = raw.trim();
  if (name === '') return s('blank');
  if (Array.from(name).length > NAME_MAX) return s('tooLong');
  return '';
}

export function Lojas() {
  const { stores: api } = useRouter().options.context;
  const client = useQueryClient();
  const online = useOnline();
  const query = useQuery(storeListQuery(api));
  const [name, setName] = useState('');
  const [addError, setAddError] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [archived, setArchived] = useState<Store[]>([]);
  const [restored, setRestored] = useState('');
  const undoRefs = useRef(new Map<string, HTMLButtonElement>());
  const addRef = useRef<HTMLInputElement>(null);
  // Where the focus goes once the list shows the result of the last action.
  const pendingFocus = useRef<{ kind: 'rename' | 'archive'; id: string } | null>(null);
  const shown = useRef(0);
  // Requests in flight: a second tap or Enter while one is pending is ignored.
  const busy = useRef(new Set<string>());
  const lastArchived = archived[archived.length - 1]?.id;

  // "Desfazer" takes the focus right after archiving (the row, and its button, are gone).
  useEffect(() => {
    if (archived.length > shown.current && lastArchived)
      undoRefs.current.get(lastArchived)?.focus();
    shown.current = archived.length;
  }, [archived.length, lastArchived]);

  // Moves the focus to the pending target as soon as it is in the DOM; undo falls back to the add field.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    const target = document.querySelector<HTMLElement>(
      `[data-store-${pending.kind}="${pending.id}"]`,
    );
    if (target) {
      target.focus();
      pendingFocus.current = null;
    } else if (pending.kind === 'rename' && !query.isFetching) {
      addRef.current?.focus();
      pendingFocus.current = null;
    }
  });

  const refresh = () => client.invalidateQueries({ queryKey: storesKey });
  const stores = query.data ?? [];

  async function add() {
    const problem = checkName(name);
    setAddError(problem);
    if (problem || !online || busy.current.has('add')) return;
    busy.current.add('add');
    setError('');
    setRestored('');
    const res = await api.create(name.trim()).finally(() => busy.current.delete('add'));
    if (res.ok && !res.created && stores.some((x) => x.id === res.store.id)) {
      // Already a live store: nothing was added.
      setAddError(s('nameTaken'));
    } else if (res.ok) {
      setName('');
      setArchived((list) => list.filter((x) => x.id !== res.store.id));
      if (!res.created) setRestored(s('restored', { name: res.store.name }));
    } else setAddError(errorText(res.error));
    await refresh();
  }

  async function archive(store: Store) {
    if (!online || busy.current.has(store.id)) return;
    busy.current.add(store.id);
    setError('');
    // "Desfazer" mounts (and takes the focus) in the same render that removes the row.
    setArchived((list) => [...list.filter((x) => x.id !== store.id), store]);
    const res = await api.archive(store.id).finally(() => busy.current.delete(store.id));
    if (!res.ok) {
      setArchived((list) => list.filter((x) => x.id !== store.id));
      setError(errorText(res.error));
      pendingFocus.current = { kind: 'archive', id: store.id };
    }
    await refresh();
  }

  async function undo(store: Store) {
    if (!online || busy.current.has(store.id)) return;
    busy.current.add(store.id);
    setArchived((list) => list.filter((x) => x.id !== store.id));
    // Posting the same name restores the archived store with its products and prices.
    const res = await api.create(store.name).finally(() => busy.current.delete(store.id));
    if (!res.ok) {
      setArchived((list) => [...list, store]);
      setError(errorText(res.error));
    } else pendingFocus.current = { kind: 'rename', id: store.id };
    await refresh();
  }

  async function rename(store: Store, next: string): Promise<string> {
    const problem = checkName(next);
    if (problem) return problem;
    const res = await api.rename(store.id, next.trim());
    if (!res.ok) return errorText(res.error);
    setEditing(null);
    await refresh();
    return '';
  }

  return (
    <>
      <BackLink to="/compras" label={s('back')} />
      <Screen title={s('title')}>
        <p className="mt-1 text-ink-muted">{s('intro')}</p>
        <div className="mt-4">
          <ShoppingSettingsSection />
        </div>
        {online ? null : (
          <div className="mt-4">
            <NoticeBox tone="warning" icon={<WifiOff aria-hidden="true" className="size-5" />}>
              {s('needsConnection')}
            </NoticeBox>
          </div>
        )}
        {query.isError && query.data === undefined ? (
          <div className="mt-4 flex flex-col items-start gap-3">
            <Notice tone="danger">{s('loadFailed')}</Notice>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('states.error.retry')}
            </button>
          </div>
        ) : query.isPending ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            {query.isError ? <Notice tone="danger">{s('loadFailed')}</Notice> : null}
            <form
              noValidate
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void add();
              }}
            >
              <TextField
                label={s('name')}
                value={name}
                error={addError}
                disabled={!online}
                autoComplete="off"
                ref={addRef}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
              <Button type="submit" aria-disabled={!online} className="self-start">
                {s('add')}
              </Button>
            </form>
            <Notice tone="danger">{error}</Notice>
            <div role="status">
              {restored ? <p>{restored}</p> : null}
              {archived.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {archived.map((store) => (
                    <li key={store.id}>
                      <NoticeBox tone="success" className="flex-wrap items-center">
                        <span>{s('archived', { name: store.name })}</span>{' '}
                        <button
                          type="button"
                          ref={(el) => {
                            if (el) undoRefs.current.set(store.id, el);
                            else undoRefs.current.delete(store.id);
                          }}
                          className={`${buttonClass} ml-2`}
                          aria-disabled={!online}
                          onClick={() => void undo(store)}
                        >
                          {s('undo')}
                        </button>
                      </NoticeBox>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {stores.length === 0 ? (
              <EmptyState title={s('emptyTitle')} body={s('emptyBody')} />
            ) : (
              <>
                <h2 id="lojas-list" className="sr-only">
                  {s('listLabel')}
                </h2>
                <ul aria-labelledby="lojas-list" className={listClass}>
                  {stores.map((store) => (
                    <StoreRow
                      key={store.id}
                      store={store}
                      online={online}
                      editing={editing === store.id}
                      onEdit={() => {
                        setEditing(store.id);
                      }}
                      onCancel={() => {
                        setEditing(null);
                      }}
                      onSave={(next) => rename(store, next)}
                      onArchive={() => void archive(store)}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </Screen>
    </>
  );
}

function StoreRow({
  store,
  online,
  editing,
  onEdit,
  onCancel,
  onSave,
  onArchive,
}: {
  store: Store;
  online: boolean;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (name: string) => Promise<string>;
  onArchive: () => void;
}) {
  const [value, setValue] = useState(store.name);
  const [error, setError] = useState('');
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);

  // Leaving the edit form (save or cancel) returns the focus to "Mudar o nome".
  useEffect(() => {
    if (wasEditing.current && !editing) editRef.current?.focus();
    if (editing && !wasEditing.current) fieldRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (editing) {
    return (
      <li className="rounded-input border border-line bg-surface p-3">
        <form
          noValidate
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!online) return;
            void onSave(value).then(setError);
          }}
        >
          <TextField
            label={s('renameOf', { name: store.name })}
            value={value}
            error={error}
            disabled={!online}
            autoComplete="off"
            ref={fieldRef}
            onChange={(e) => {
              setValue(e.target.value);
            }}
          />
          <div className="flex gap-2">
            <Button type="submit" aria-disabled={!online}>
              {s('save')}
            </Button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setError('');
                setValue(store.name);
                onCancel();
              }}
            >
              {s('cancel')}
            </button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3">
      <h3 className="font-semibold">{store.name}</h3>
      <div className="flex flex-wrap gap-2">
        <Link to="/compras/lojas/$id" params={{ id: store.id }} className={buttonClass}>
          {s('viewPrices')} <span className="sr-only">{store.name}</span>
        </Link>
        <button
          type="button"
          ref={editRef}
          data-store-rename={store.id}
          className={buttonClass}
          aria-disabled={!online}
          onClick={() => {
            if (online) onEdit();
          }}
        >
          {s('rename')} <span className="sr-only">{store.name}</span>
        </button>
        <button
          type="button"
          data-store-archive={store.id}
          className={buttonClass}
          aria-disabled={!online}
          onClick={() => {
            if (online) onArchive();
          }}
        >
          {s('archive', { name: store.name })}
        </button>
      </div>
    </li>
  );
}
