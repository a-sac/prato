import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { meKey } from '@/auth/session';
import type { Me } from '@/auth/api';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { renameFailure } from './errors.ts';
import { householdKey, updateHousehold } from './query.ts';

const FAILED: MessageKey = 'screens.household.rename.errors.failed';

/**
 * Owner rename (spec 012e AC15). A blank name saves `null` ("A tua casa"). The typed name is kept
 * on every failure (DR-26); a second submit while one is pending is ignored.
 */
export function RenameForm({
  name: initial,
  onError,
}: {
  name: string | null;
  /** The danger outcome lives in the parent: a refetch can unmount this form. */
  onError: (key: MessageKey | null) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { household } = router.options.context;
  const nameRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [name, setName] = useState(initial ?? '');
  const [nameError, setNameError] = useState<MessageKey | null>(null);
  const setFormError = onError;
  const [saved, setSaved] = useState(false);

  function unlock() {
    pendingRef.current = false;
    setPending(false);
  }

  async function save() {
    setNameError(null);
    setFormError(null);
    setSaved(false);
    if (!onlineManager.isOnline()) {
      setFormError(FAILED);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const res = await household.rename(name.trim() === '' ? null : name);
    unlock();
    if (res.ok) {
      const next = res.household;
      setName(next.name ?? '');
      updateHousehold(queryClient, (v) => ({ ...v, household: next }));
      queryClient.setQueryData<Me | null>(meKey, (me) =>
        me?.household ? { ...me, household: { ...me.household, name: next.name } } : me,
      );
      setSaved(true);
      return;
    }
    const failure = renameFailure(res.error);
    if (failure.kind === 'field') {
      setNameError(failure.key);
      nameRef.current?.focus();
      return;
    }
    setFormError(failure.key);
    if (failure.kind === 'refetch') void queryClient.invalidateQueries({ queryKey: householdKey });
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pendingRef.current) return;
    save().catch(() => {
      unlock();
      setFormError(FAILED);
    });
  }

  return (
    <form method="post" noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
      <TextField
        ref={nameRef}
        label={t('screens.household.rename.label')}
        name="household-name"
        autoComplete="off"
        hint={t('screens.household.rename.hint')}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setSaved(false);
        }}
        error={nameError ? t(nameError) : undefined}
      />
      <Notice tone="success">{saved ? t('screens.household.rename.saved') : null}</Notice>
      <Button
        type="submit"
        aria-disabled={pending || undefined}
        className={`self-start ${nativeNeutralButtonClass}`}
      >
        {pending ? t('screens.household.rename.saving') : t('screens.household.rename.save')}
      </Button>
    </form>
  );
}
