import { useEffect, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextAreaField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { moveStep, nextStepId } from './editor-form.ts';
import type { StepRow } from './editor-form.ts';

const secondaryButton = `self-start ${nativeNeutralButtonClass}`;
const S = 'screens.recipes.editor.steps.';

const ADD_STEP = 'add-step';

/**
 * A reorderable list of steps (spec 026f AC7): add, remove and move with Subir/Descer buttons (no
 * drag). Field ids are `{prefix}:{stepId}`; errors are keyed by those ids, so an error follows its
 * step when it moves. The parent owns the steps, the errors and where focus goes after an edit.
 */
export function StepsField({
  headingId,
  title,
  steps,
  prefix,
  errors,
  stepLabel,
  upLabel,
  downLabel,
  addLabel,
  removeLabel,
  idPrefix = 's',
  onChange,
  onEdit,
  onRemoved,
  requestFocus,
}: {
  headingId: string;
  title: string;
  steps: readonly StepRow[];
  prefix: string;
  errors: Readonly<Record<string, string>>;
  stepLabel: (n: number) => string;
  upLabel: (n: number) => string;
  downLabel: (n: number) => string;
  addLabel: string;
  removeLabel: string;
  /** New step ids are `{idPrefix}N`: `s` for the main steps, `b` for Bimby (026g). */
  idPrefix?: string;
  /** An updater, so two quick edits never overwrite each other. */
  onChange: (update: (prev: StepRow[]) => StepRow[]) => void;
  /** A step's text changed: the parent clears that field's error. */
  onEdit: (fieldId: string) => void;
  onRemoved: (fieldId: string) => void;
  /** Focus this field after the next render (the parent's focus mechanism). */
  requestFocus: (fieldId: string) => void;
}) {
  const [status, setStatus] = useState('');
  const announced = useRef(0);
  const section = useRef<HTMLElement>(null);
  const pendingMove = useRef<{ id: string; dir: 'up' | 'down' } | null>(null);
  const fieldId = (id: string) => `${prefix}:${id}`;

  useEffect(() => {
    const move = pendingMove.current;
    if (move === null) return;
    pendingMove.current = null;
    const find = (dir: string) =>
      section.current?.querySelector<HTMLElement>(`[data-move="${move.id}:${dir}"]`);
    (find(move.dir) ?? find(move.dir === 'up' ? 'down' : 'up'))?.focus();
  });

  const move = (idx: number, dir: -1 | 1) => {
    const step = steps[idx];
    if (step === undefined) return;
    pendingMove.current = { id: step.id, dir: dir === -1 ? 'up' : 'down' };
    // A trailing zero-width space on every other move makes the text differ, so a screen reader
    // announces a repeated message (two moves to the same position) again.
    announced.current += 1;
    setStatus(
      t(`${S}moved` as MessageKey, { n: idx + dir + 1 }) +
        (announced.current % 2 === 0 ? '\u200b' : ''),
    );
    onChange((prev) => {
      const at = prev.findIndex((x) => x.id === step.id);
      return at < 0 ? prev : moveStep(prev, at, dir);
    });
  };

  return (
    <section ref={section} aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-xl">
        {title}
      </h2>
      {steps.map((s, idx) => (
        <div key={s.id} className="flex flex-col gap-2">
          <TextAreaField
            data-field={fieldId(s.id)}
            label={stepLabel(idx + 1)}
            rows={3}
            value={s.text}
            onChange={(e) => {
              const text = e.target.value;
              onChange((prev) => prev.map((x) => (x.id === s.id ? { ...x, text } : x)));
              onEdit(fieldId(s.id));
            }}
            error={errors[fieldId(s.id)]}
          />
          {steps.length > 1 ? (
            <div className="flex flex-wrap gap-2">
              {idx > 0 ? (
                <Button
                  data-move={`${s.id}:up`}
                  aria-label={upLabel(idx + 1)}
                  className={nativeNeutralButtonClass}
                  onClick={() => {
                    move(idx, -1);
                  }}
                >
                  {t(`${S}up` as MessageKey)}
                </Button>
              ) : null}
              {idx < steps.length - 1 ? (
                <Button
                  data-move={`${s.id}:down`}
                  aria-label={downLabel(idx + 1)}
                  className={nativeNeutralButtonClass}
                  onClick={() => {
                    move(idx, 1);
                  }}
                >
                  {t(`${S}down` as MessageKey)}
                </Button>
              ) : null}
              <Button
                className={nativeNeutralButtonClass}
                onClick={() => {
                  const following = steps[idx + 1];
                  requestFocus(following ? fieldId(following.id) : `${prefix}-${ADD_STEP}`);
                  onRemoved(fieldId(s.id));
                  onChange((prev) => prev.filter((x) => x.id !== s.id));
                }}
              >
                {removeLabel}
              </Button>
            </div>
          ) : null}
        </div>
      ))}
      <Button
        data-field={`${prefix}-${ADD_STEP}`}
        className={secondaryButton}
        onClick={() => {
          requestFocus(
            fieldId(
              nextStepId(
                steps.map((s) => s.id),
                idPrefix,
              ),
            ),
          );
          onChange((prev) => [
            ...prev,
            {
              id: nextStepId(
                prev.map((s) => s.id),
                idPrefix,
              ),
              text: '',
            },
          ]);
        }}
      >
        {addLabel}
      </Button>
      <p role="status" className="sr-only">
        {status}
      </p>
    </section>
  );
}
