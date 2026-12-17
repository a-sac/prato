/**
 * Food name field with catalog suggestions (spec 026h): shadcn Combobox shape on React Aria. The
 * text is the row's name, always controlled by the caller; picking only sets that text, the
 * server links the food. Import it lazily (`React.lazy`): React Aria stays out of the entry chunk.
 */
import { CircleAlert } from 'lucide-react';
import { useContext, useEffect, useId, useState } from 'react';
import {
  ComboBox,
  ComboBoxStateContext,
  I18nProvider,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Text,
} from 'react-aria-components';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';

export interface ComboboxOption {
  id: string;
  name: string;
  /** Already-translated muted line under the name. */
  detail: string;
}

/**
 * Opens the menu once there is a suggestion for what was just typed. React Aria's own open check
 * runs against the options of the render before, so the first suggestion would not open it.
 */
function OpenWhenReady({ ready }: { ready: boolean }) {
  const state = useContext(ComboBoxStateContext);
  useEffect(() => {
    if (ready && state && !state.isOpen) state.open(null, 'input');
  });
  return null;
}

export function FoodCombobox({
  label,
  value,
  onChange,
  options,
  error,
  describedBy,
  className,
  dataField,
  listLabel,
  onPick,
  onEnter,
}: {
  label: string;
  value: string;
  onChange: (name: string) => void;
  options: readonly ComboboxOption[];
  error?: string | undefined;
  /** Id of an extra description (the catalog line), linked after the error. */
  describedBy?: string | undefined;
  className?: string;
  dataField?: string;
  /** Accessible name of the suggestion list; defaults to the recipe editor's. */
  listLabel?: string;
  /** When set, picking calls this with the option id instead of filling the text (spec 041d). */
  onPick?: (id: string) => void;
  /**
   * Enter with the menu open and no option focused (React Aria swallows it then, so the form
   * would not submit): lets a keyboard-only user commit the typed text (spec 041d).
   */
  onEnter?: () => void;
}) {
  const id = useId();
  // True from the user's typing until the menu is closed (Escape, pick, blur).
  // The menu is portalled next to the field, inside the page landmark (not to <body>).
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [wantsOpen, setWantsOpen] = useState(false);
  const errId = `${id}-erro`;
  const described = [error ? errId : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined;
  return (
    <I18nProvider locale="pt-PT">
      <div ref={setHost} className={cn('relative', className)}>
        <ComboBox
          className="flex flex-col gap-1.5"
          allowsCustomValue
          menuTrigger="input"
          items={options}
          inputValue={value}
          onOpenChange={setWantsOpen}
          onInputChange={(text) => {
            setWantsOpen(true);
            onChange(text);
          }}
          value={null}
          onChange={(key) => {
            const picked = options.find((o) => o.id === key);
            if (picked) {
              if (onPick) onPick(picked.id);
              else onChange(picked.name);
              setWantsOpen(false);
            }
          }}
        >
          <OpenWhenReady ready={wantsOpen && options.length > 0} />
          <Label className="font-semibold">{label}</Label>
          <Input
            data-field={dataField}
            autoComplete="off"
            aria-invalid={error ? true : undefined}
            aria-describedby={described}
            onKeyDown={(e) => {
              const input = e.currentTarget;
              if (
                onEnter &&
                e.key === 'Enter' &&
                input.getAttribute('aria-expanded') === 'true' &&
                !input.getAttribute('aria-activedescendant')
              ) {
                onEnter();
              }
            }}
            className="min-h-11 w-full rounded-input border border-field-border bg-surface px-3 text-base text-ink aria-invalid:border-2 aria-invalid:border-danger"
          />
          {error ? (
            <p id={errId} className="flex items-start gap-1.5 text-sm font-medium text-danger">
              <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {error}
            </p>
          ) : null}
          <Popover
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- UNSAFE_PortalProvider is not exported by react-aria-components; this keeps the menu inside the page landmark (axe `region`)
            {...(host ? { UNSTABLE_portalContainer: host } : {})}
            className="w-(--trigger-width) overflow-auto rounded-card border border-line bg-surface text-ink shadow-soft"
          >
            <ListBox
              aria-label={listLabel ?? t('screens.recipes.editor.ingredients.suggestions')}
              className="outline-none"
            >
              {(o: ComboboxOption) => (
                <ListBoxItem
                  id={o.id}
                  textValue={o.name}
                  className="flex min-h-11 cursor-pointer flex-col justify-center px-3 py-1.5 outline-none data-[focused]:bg-primary/15 data-[focused]:outline-solid data-[focused]:outline-2 data-[focused]:-outline-offset-2 data-[focused]:outline-primary data-[hovered]:bg-primary/10 data-[pressed]:bg-primary/20"
                >
                  <span className="font-semibold">{o.name}</span>
                  <Text slot="description" className="text-sm text-ink-muted">
                    {o.detail}
                  </Text>
                </ListBoxItem>
              )}
            </ListBox>
          </Popover>
        </ComboBox>
      </div>
    </I18nProvider>
  );
}
