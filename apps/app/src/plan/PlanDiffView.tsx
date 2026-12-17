import { toDigestLine } from '@prato/domain';
import type {
  DailyDiff,
  ExchangeGroup,
  FieldChange,
  ItemDiff,
  MacroKey,
  PlanDiff,
  PlanRulesContent,
  Rule,
  Slot,
  Target,
} from '@prato/domain';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { formatNumber, formatTarget, formatValue, isEstimate } from './format';
import type { Val } from './format';

const COLLAPSE_AFTER = 5;

type Names = ReadonlyMap<string, string>;

const BADGES: Record<ItemDiff<unknown>['kind'], MessageKey> = {
  added: 'screens.plan.diff.added',
  removed: 'screens.plan.diff.removed',
  changed: 'screens.plan.diff.changed',
};

function Estimate() {
  return (
    <>
      {' '}
      <span className="text-ink-muted">{t('screens.plan.diff.estimate')}</span>
    </>
  );
}

function Values({ vals, suffix }: { vals: readonly Val[]; suffix?: string }) {
  return (
    <>
      {vals.map((v, i) => (
        <span key={i}>
          {i > 0 ? ` ${t('screens.plan.diff.to')} ` : null}
          {v.text}
          {v.estimate ? <Estimate /> : null}
        </span>
      ))}
      {suffix ? ` ${suffix}` : null}
    </>
  );
}

function Line({ label, vals, suffix }: { label: string; vals: readonly Val[]; suffix?: string }) {
  return (
    <li className="[overflow-wrap:anywhere]">
      <span className="font-semibold">{label}</span>
      {t('screens.plan.diff.sep')} <Values vals={vals} {...(suffix ? { suffix } : {})} />
    </li>
  );
}

const portionsUnit = (n: number | null) =>
  t(n === 1 ? 'screens.plan.diff.portionsUnitOne' : 'screens.plan.diff.portionsUnit');

function NotesBlock({ text }: { text: string }) {
  return <p className="whitespace-pre-line [overflow-wrap:anywhere]">{text}</p>;
}

function NotesChange({ before, after }: { before: string | null; after: string | null }) {
  const none = t('screens.plan.diff.none');
  return (
    <div className="flex flex-col gap-1">
      <p className="font-semibold">{t('screens.plan.diff.notesChanged')}</p>
      <p className="text-ink-muted">{t('screens.plan.diff.notesBefore')}</p>
      {before === null ? <p className="text-ink-muted">{none}</p> : <NotesBlock text={before} />}
      <p className="text-ink-muted">{t('screens.plan.diff.notesNow')}</p>
      {after === null ? <p className="text-ink-muted">{none}</p> : <NotesBlock text={after} />}
    </div>
  );
}

function NotesAdded({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="font-semibold">{t('screens.plan.diff.notesTitle')}</p>
      <NotesBlock text={text} />
    </div>
  );
}

function Item({
  heading,
  kind,
  badges,
  children,
}: {
  heading: string;
  kind: ItemDiff<unknown>['kind'];
  badges: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-input border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-semibold [overflow-wrap:anywhere]">{heading}</p>
        {badges ? (
          <span className="rounded-input border border-line px-2 text-sm">{t(BADGES[kind])}</span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

const noNames: Names = new Map();

function macroOf(field: string): MacroKey {
  return field.slice('target:'.length) as MacroKey;
}

/** One changed leaf of a slot, group or rule. Notes are returned by the caller as blocks. */
function FieldLine({ change, names }: { change: FieldChange; names: Names }) {
  const { field, before, after } = change;
  const vals = (macro?: MacroKey) =>
    [before, after].map((v) => formatValue(v, { names, field, ...(macro ? { macro } : {}) }));
  if (field.startsWith('exchange:')) {
    const id = field.slice('exchange:'.length);
    const exchangeVals = [before, after].map((v): Val => ({
      text: v === null ? t('screens.plan.diff.noPortions') : formatNumber(Number(v)),
      estimate: false,
    }));
    return (
      <Line
        label={names.get(id) ?? id}
        vals={exchangeVals}
        {...(typeof after === 'number' ? { suffix: portionsUnit(after) } : {})}
      />
    );
  }
  if (field.startsWith('target:')) {
    const macro = macroOf(field);
    return <Line label={t(`screens.plan.macros.${macro}`)} vals={vals(macro)} />;
  }
  if (field.startsWith('equivalent:')) {
    return <Line label={field.slice('equivalent:'.length)} vals={vals()} />;
  }
  return <Line label={t(`screens.plan.diff.${field as 'name'}`)} vals={vals()} />;
}

function ChangedFields({ fields, names }: { fields: readonly FieldChange[]; names: Names }) {
  const notes = fields.find((f) => f.field === 'notes');
  const lines = fields.filter((f) => f.field !== 'notes');
  return (
    <>
      {lines.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {lines.map((f) => (
            <FieldLine key={f.field} change={f} names={names} />
          ))}
        </ul>
      ) : null}
      {notes ? (
        <NotesChange before={notes.before as string | null} after={notes.after as string | null} />
      ) : null}
    </>
  );
}

function slotHeading(s: Slot): string {
  return t('screens.plan.diff.slotItem', {
    refeicao: t(`screens.plan.kinds.${s.kind}`),
    dias: s.dayTypes.map((d) => t(`screens.plan.diff.dayTypes.${d}`)).join(', '),
  });
}

function SlotBody({ slot, names }: { slot: Slot; names: Names }) {
  const targets = Object.entries(slot.targets ?? {}) as [MacroKey, Target][];
  return (
    <>
      <ul className="flex flex-col gap-1">
        {slot.exchanges.map((e) => (
          <Line
            key={e.groupId}
            label={names.get(e.groupId) ?? e.groupId}
            vals={[{ text: formatNumber(e.portions), estimate: false }]}
            suffix={portionsUnit(e.portions)}
          />
        ))}
        {targets.map(([macro, target]) => (
          <Line
            key={macro}
            label={t(`screens.plan.macros.${macro}`)}
            vals={[{ text: formatTarget(target, macro), estimate: isEstimate(target) }]}
          />
        ))}
      </ul>
      {slot.notes ? <NotesAdded text={slot.notes} /> : null}
    </>
  );
}

function Equivalents({ group }: { group: ExchangeGroup }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const collapsible = group.equivalents.length > COLLAPSE_AFTER;
  const list = (
    <ul id={id} className="flex flex-col gap-1">
      {group.equivalents.map((e) => (
        <li key={e.food} className="[overflow-wrap:anywhere]">
          {e.measure === undefined
            ? t('screens.plan.diff.equivalent', { food: e.food, grams: formatNumber(e.grams) })
            : t('screens.plan.diff.equivalentMeasure', {
                food: e.food,
                grams: formatNumber(e.grams),
                measure: e.measure,
              })}
        </li>
      ))}
    </ul>
  );
  if (!collapsible) return list;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen((o) => !o);
        }}
        className="min-h-11 self-start rounded-input border border-line bg-surface px-3 font-semibold"
      >
        {open
          ? t('screens.plan.diff.hideEquivalents')
          : t('screens.plan.diff.showEquivalents', { n: group.equivalents.length })}
      </button>
      {open ? list : null}
    </>
  );
}

function RuleBody({ rule, names }: { rule: Rule; names: Names }) {
  if (rule.kind === 'note') return null;
  const v = (x: Parameters<typeof formatValue>[0], field?: string) => [
    formatValue(x, { names, ...(field ? { field } : {}) }),
  ];
  return (
    <ul className="flex flex-col gap-1">
      <Line label={t('screens.plan.diff.subject')} vals={v(rule.subject)} />
      <Line label={t('screens.plan.diff.per')} vals={v(rule.per, 'per')} />
      {rule.min === undefined ? null : (
        <Line label={t('screens.plan.diff.min')} vals={v(rule.min)} />
      )}
      {rule.max === undefined ? null : (
        <Line label={t('screens.plan.diff.max')} vals={v(rule.max)} />
      )}
    </ul>
  );
}

function Section({
  id,
  title,
  unchanged,
  empty,
  children,
}: {
  id: string;
  title: string;
  unchanged: number;
  empty?: boolean;
  children: ReactNode;
}) {
  if (empty && unchanged === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-lg">
        {title}
      </h3>
      {children}
      {unchanged > 0 ? (
        <p className="text-ink-muted">{t('screens.plan.diff.unchanged', { n: unchanged })}</p>
      ) : null}
    </section>
  );
}

function groupNames(...contents: (PlanRulesContent | null)[]): Names {
  const names = new Map<string, string>();
  for (const c of contents) for (const g of c?.groups ?? []) names.set(g.id, g.name);
  return names;
}

function dailyHeading(d: DailyDiff): string {
  return t('screens.plan.diff.dailyItem', {
    dia: t(`screens.plan.diff.dayTypes.${d.dayType}`),
    macro: t(`screens.plan.macros.${d.macro}`),
  });
}

function DailyItem({ d, badges }: { d: DailyDiff; badges: boolean }) {
  const val = (x: Target): Val => ({ text: formatTarget(x, d.macro), estimate: isEstimate(x) });
  const vals =
    d.kind === 'added'
      ? [val(d.after)]
      : d.kind === 'removed'
        ? [val(d.before)]
        : [val(d.before), val(d.after)];
  return (
    <Item heading={dailyHeading(d)} kind={d.kind} badges={badges}>
      <ul>
        <Line label={t('screens.plan.diff.target')} vals={vals} />
      </ul>
    </Item>
  );
}

/**
 * The diff of a plan against the one in force (spec 023c): sections of items, each with a text
 * badge (never colour alone, DR-15). With `badges` off (the active plan alone) the same sections
 * read as the plan itself. Notes are always their own block, never inside a change line (ADR-027).
 */
export function PlanDiffView({
  diff,
  base,
  next,
  badges,
}: {
  diff: PlanDiff;
  base: PlanRulesContent | null;
  next: PlanRulesContent;
  badges: boolean;
}) {
  const names = groupNames(base, next);
  const slotItem = (d: ItemDiff<Slot>) => {
    const slot = d.kind === 'removed' ? d.before : d.after;
    return (
      <Item key={d.key} heading={slotHeading(slot)} kind={d.kind} badges={badges}>
        {d.kind === 'changed' ? (
          <ChangedFields fields={d.fields} names={names} />
        ) : (
          <SlotBody slot={slot} names={names} />
        )}
      </Item>
    );
  };
  const groupItem = (d: ItemDiff<ExchangeGroup>) => {
    const group = d.kind === 'removed' ? d.before : d.after;
    return (
      <Item key={d.key} heading={group.name} kind={d.kind} badges={badges}>
        {d.kind === 'changed' ? (
          <ChangedFields fields={d.fields} names={noNames} />
        ) : (
          <Equivalents group={group} />
        )}
      </Item>
    );
  };
  const ruleItem = (d: ItemDiff<Rule>) => {
    const rule = d.kind === 'removed' ? d.before : d.after;
    return (
      <Item key={d.key} heading={toDigestLine(rule.text)} kind={d.kind} badges={badges}>
        {d.kind === 'changed' ? (
          <ChangedFields fields={d.fields} names={names} />
        ) : (
          <RuleBody rule={rule} names={names} />
        )}
      </Item>
    );
  };
  const general = diff.tolerance !== null || diff.notes !== null;
  const toleranceVals = (c: NonNullable<PlanDiff['tolerance']>): Val[] =>
    [c.before, c.after]
      .filter((x, i) => i === 1 || x !== null)
      .map((x) => ({
        text:
          x === null
            ? t('screens.plan.diff.none')
            : t('screens.plan.diff.percent', { n: formatNumber(x) }),
        estimate: false,
      }));
  return (
    <div className="flex flex-col gap-4">
      <Section
        id="plan-daily"
        title={t('screens.plan.diff.daily')}
        unchanged={diff.unchanged.daily}
        empty={diff.daily.length === 0}
      >
        {diff.daily.map((d) => (
          <DailyItem key={`${d.dayType}:${d.macro}`} d={d} badges={badges} />
        ))}
      </Section>
      <Section
        id="plan-slots"
        title={t('screens.plan.diff.slots')}
        unchanged={diff.unchanged.slots}
        empty={diff.slots.length === 0}
      >
        {diff.slots.map(slotItem)}
      </Section>
      <Section
        id="plan-groups"
        title={t('screens.plan.diff.groups')}
        unchanged={diff.unchanged.groups}
        empty={diff.groups.length === 0}
      >
        {diff.groups.map(groupItem)}
      </Section>
      <Section
        id="plan-rules"
        title={t('screens.plan.diff.rules')}
        unchanged={diff.unchanged.rules}
        empty={diff.rules.length === 0}
      >
        {diff.rules.map(ruleItem)}
      </Section>
      {general || badges ? (
        <Section id="plan-general" title={t('screens.plan.diff.general')} unchanged={0}>
          {general ? (
            <>
              {diff.tolerance ? (
                <ul>
                  <Line
                    label={t('screens.plan.diff.tolerance')}
                    vals={toleranceVals(diff.tolerance)}
                  />
                </ul>
              ) : null}
              {diff.notes ? (
                diff.notes.before === null ? (
                  <NotesAdded text={diff.notes.after ?? ''} />
                ) : (
                  <NotesChange before={diff.notes.before} after={diff.notes.after} />
                )
              ) : null}
            </>
          ) : (
            <p className="text-ink-muted">{t('screens.plan.diff.generalNone')}</p>
          )}
        </Section>
      ) : null}
    </div>
  );
}
