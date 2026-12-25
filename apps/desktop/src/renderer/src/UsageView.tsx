import { useEffect, useState } from 'react';
import { type AppSettings, api } from './api.ts';
import { Icon } from './Icons.tsx';
import { type Lang, type T, useI18n } from './i18n.ts';
import { Field, PageHeader, ProgressBar, Segmented, useLoad } from './ui.tsx';

type Report = Awaited<ReturnType<typeof api.usageReport>>;
type Totals = Report['total'];
type Metric = 'cost' | 'requests' | 'chars';
const METRIC_LABEL = { cost: 'usageCost', requests: 'usageRequests', chars: 'usageChars' } as const;

/** An amount kept left to right inside Arabic sentences. */
export const dollars = (n: number | string) => `\u2066$${n}\u2069`;
/** Dollars for people: $12.30, $0.42, less than $0.01. */
export const usd = (n: number, t: T) =>
  n > 0 && n < 0.01 ? t('genUnderCent', { c: dollars('0.01') }) : dollars(n.toFixed(2));
const show = (m: Metric, n: number, t: T) => (m === 'cost' ? usd(n, t) : n.toLocaleString('en-US'));
const dayName = (day: string, lang: Lang) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(lang === 'ar' ? 'ar-EG-u-nu-latn' : undefined, {
    month: 'short',
    day: 'numeric',
  });

export function UsageView() {
  const { t } = useI18n();
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const [metric, setMetric] = useState<Metric>('cost');
  const [report, reload] = useLoad(() => api.usageReport(Number(days)), [days]);
  const [settings, setSettings] = useState<AppSettings>();
  useEffect(() => {
    api.getAppSettings().then(setSettings);
  }, []);
  const save = async (patch: Partial<AppSettings>) => {
    setSettings(await api.setAppSettings(patch));
    reload();
  };
  const month = report?.month;

  return (
    <div className="page usage-page">
      <PageHeader icon="chart" title={t('navUsage')} subtitle={t('usageSubtitle')}>
        <Segmented
          label={t('usagePerDay')}
          value={days}
          onChange={setDays}
          options={(['7', '30', '90'] as const).map((n) => ({ value: n, label: t('usageLast', { n }) }))}
        />
      </PageHeader>

      {report && (
        <>
          <div className="usage-tiles">
            <Tile label={t('usageCost')} value={usd(report.total.cost, t)} />
            <Tile label={t('usageRequests')} value={report.total.requests.toLocaleString('en-US')} />
            <Tile
              label={t('usageSaved')}
              value={report.total.requestsSaved.toLocaleString('en-US')}
              hint={t('usageSavedHint')}
            />
            <Tile
              label={t('usageMonth')}
              value={usd(month?.cost ?? 0, t)}
              hint={month?.budget ? t('usageOfBudget', { b: dollars(month.budget) }) : undefined}
            >
              {month?.budget ? (
                <ProgressBar
                  value={month.cost}
                  max={month.budget}
                  size="sm"
                  tone={month.cost >= month.budget ? 'danger' : month.cost > month.budget * 0.8 ? 'warn' : 'accent'}
                  label={t('usageMonth')}
                />
              ) : null}
            </Tile>
          </div>

          <section className="card">
            <div className="row chart-head">
              <h3 className="grow">{t('usagePerDay')}</h3>
              <Segmented
                label={t('usagePerDay')}
                value={metric}
                onChange={setMetric}
                options={(['cost', 'requests', 'chars'] as const).map((m) => ({ value: m, label: t(METRIC_LABEL[m]) }))}
              />
            </div>
            {report.total.requests ? (
              <DayChart days={report.byDay} metric={metric} />
            ) : (
              <p className="muted">{t('usageEmpty')}</p>
            )}
            {report.total.unpricedChars > 0 && (
              <p className="small muted">
                {t('usageUnpriced', { n: report.total.unpricedChars.toLocaleString('en-US') })}
              </p>
            )}
            <p className="small muted">{t('usageListPrice')}</p>
          </section>

          {report.quotas.length > 0 && (
            <section className="card">
              <h3>{t('usageQuotaToday')}</h3>
              <div className="quota-list">
                {report.quotas.map((q) => (
                  <div key={q.provider}>
                    <div className="row small">
                      <span className="grow">{q.label}</span>
                      <bdi className="mono">
                        {q.used}
                        {q.limit ? ` / ${q.limit}` : ''}
                      </bdi>
                      {!q.limit && <span className="muted">{t('usageNoLimit')}</span>}
                    </div>
                    {q.limit ? (
                      <ProgressBar
                        value={q.used}
                        max={q.limit}
                        size="sm"
                        tone={q.used >= q.limit ? 'danger' : q.used > q.limit * 0.8 ? 'warn' : 'accent'}
                        label={q.label}
                      />
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          )}

          {report.byModel.length > 0 && (
            <div className="usage-tables">
              <Breakdown
                title={t('usageByModel')}
                rows={report.byModel.map((r) => ({
                  ...r,
                  id: `${r.provider}/${r.model}`,
                  name: `${r.provider}${r.model ? ` · ${r.model}` : ''}`,
                }))}
              />
              <Breakdown
                title={t('usageByProject')}
                rows={report.byProject.map((r) => ({
                  ...r,
                  id: r.projectId ?? '-',
                  name: r.name ?? t('usageNoProject'),
                }))}
              />
            </div>
          )}
        </>
      )}

      {settings && <SpendLess settings={settings} save={save} />}
      {settings && <Billing settings={settings} save={save} />}
    </div>
  );
}

function Tile({
  label,
  value,
  hint,
  children,
}: {
  label: string;
  value: string;
  hint?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="card usage-tile">
      <span className="small muted">{label}</span>
      <bdi className="stat-num">{value}</bdi>
      {hint && <span className="small muted">{hint}</span>}
      {children}
    </div>
  );
}

/** One column per day for one measure, with the exact value on hover and focus, and a table of the same. */
function DayChart({ days, metric }: { days: Report['byDay']; metric: Metric }) {
  const { t, lang } = useI18n();
  const [at, setAt] = useState<number | null>(null);
  const max = Math.max(...days.map((d) => d[metric]), 0);
  const ticks = [0, Math.floor((days.length - 1) / 2), days.length - 1];
  const day = at === null ? null : days[at];
  return (
    <figure className="day-chart">
      <div className="day-readout small" aria-live="polite">
        {day ? (
          <>
            <span className="muted">{dayName(day.day, lang)}</span>{' '}
            <bdi className="strong">{show(metric, day[metric], t)}</bdi>
          </>
        ) : (
          <span className="muted">
            <bdi>{show(metric, max, t)}</bdi>
          </span>
        )}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: leaving the plot only clears the readout */}
      <div className="day-bars" onMouseLeave={() => setAt(null)}>
        {days.map((d, i) => (
          <button
            key={d.day}
            type="button"
            className="day-col"
            aria-label={`${dayName(d.day, lang)}: ${show(metric, d[metric], t)}`}
            onMouseEnter={() => setAt(i)}
            onFocus={() => setAt(i)}
            onBlur={() => setAt(null)}
          >
            <span
              className="day-bar"
              style={{ blockSize: d[metric] && max ? `max(3px, ${(d[metric] / max) * 100}%)` : 0 }}
            />
          </button>
        ))}
      </div>
      <div className="day-axis small muted" aria-hidden>
        {ticks.map((i) => (
          <span key={i}>{dayName(days[i]?.day ?? '', lang)}</span>
        ))}
      </div>
      <details>
        <summary className="small">{t('usageTable')}</summary>
        <div className="table-wrap short">
          <table className="lines">
            <thead>
              <tr>
                <th>{t('usageDay')}</th>
                <th>{t('usageCost')}</th>
                <th>{t('usageRequests')}</th>
                <th>{t('usageChars')}</th>
              </tr>
            </thead>
            <tbody>
              {days
                .filter((d) => d.requests)
                .reverse()
                .map((d) => (
                  <tr key={d.day}>
                    <td>{dayName(d.day, lang)}</td>
                    <td>
                      <bdi>{usd(d.cost, t)}</bdi>
                    </td>
                    <td>{d.requests.toLocaleString('en-US')}</td>
                    <td>{d.chars.toLocaleString('en-US')}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

function Breakdown({ title, rows }: { title: string; rows: (Totals & { id: string; name: string })[] }) {
  const { t } = useI18n();
  return (
    <section className="card">
      <h3>{title}</h3>
      <div className="table-wrap short">
        <table className="lines">
          <thead>
            <tr>
              <th>
                <span className="sr-only">{title}</span>
              </th>
              <th>{t('usageCost')}</th>
              <th>{t('usageRequests')}</th>
              <th>{t('usageChars')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <bdi>{r.name}</bdi>
                </td>
                <td>
                  <bdi>{r.chars && r.unpricedChars === r.chars ? '—' : usd(r.cost, t)}</bdi>
                </td>
                <td>{r.requests.toLocaleString('en-US')}</td>
                <td>{r.chars.toLocaleString('en-US')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface Editing {
  settings: AppSettings;
  save: (patch: Partial<AppSettings>) => void;
}

/** A number saved when the field is left, so typing "12" does not save "1" on the way. */
function NumberInput({
  value,
  onSave,
  label,
  min = 0,
  max,
  step,
  disabled,
}: {
  value: number | undefined;
  onSave: (v: number | undefined) => void;
  label?: string;
  min?: number;
  max?: number;
  step?: number | 'any';
  disabled?: boolean;
}) {
  return (
    <input
      key={value ?? ''}
      type="number"
      dir="ltr"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      defaultValue={value ?? ''}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      onBlur={(e) => {
        const n = e.target.value.trim() === '' ? undefined : Number(e.target.value);
        if (n !== undefined && (!Number.isFinite(n) || n < min || (max !== undefined && n > max))) {
          e.target.value = String(value ?? '');
          return;
        }
        if (n !== value) onSave(n);
      }}
    />
  );
}

function SpendLess({ settings, save }: Editing) {
  const { t } = useI18n();
  const mode = settings['batch.mode'];
  return (
    <section className="card">
      <h3>{t('saveTitle')}</h3>
      <div className="settings-rows">
        <div className="setting-row">
          <div className="grow">
            <div className="strong">{t('batchTitle')}</div>
            <div className="small muted">
              {t('batchHint')} {t('batchAutoHint')}
            </div>
            {mode !== 'off' && (
              <div className="grid2 batch-limits">
                <Field label={t('batchMaxLines')}>
                  <NumberInput
                    value={settings['batch.maxLines']}
                    min={2}
                    max={30}
                    onSave={(n) => save({ 'batch.maxLines': n ?? 10 })}
                  />
                </Field>
                <Field label={t('batchMaxChars')}>
                  <NumberInput
                    value={settings['batch.maxChars']}
                    min={100}
                    max={5000}
                    step={100}
                    onSave={(n) => save({ 'batch.maxChars': n ?? 1200 })}
                  />
                </Field>
              </div>
            )}
          </div>
          <Segmented
            label={t('batchTitle')}
            value={mode}
            onChange={(m) => save({ 'batch.mode': m })}
            options={(['auto', 'on', 'off'] as const).map((m) => ({ value: m, label: t(`batch_${m}`) }))}
          />
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="strong">{t('economyTitle')}</div>
            <div className="small muted">{t('economyHint')}</div>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={settings['generate.economy']}
              onChange={(e) => save({ 'generate.economy': e.target.checked })}
            />
            {t('economyOn')}
          </label>
        </div>
        <div className="setting-row">
          <div className="grow">
            <div className="strong">{t('budgetTitle')}</div>
            <div className="small muted">{t('budgetHint')}</div>
          </div>
          <NumberInput
            label={t('budgetTitle')}
            value={settings['budget.monthlyUsd'] || undefined}
            step="any"
            onSave={(n) => save({ 'budget.monthlyUsd': n ?? 0 })}
          />
        </div>
      </div>
    </section>
  );
}

const without = (r: Record<string, number>, id: string, v?: number) => {
  const { [id]: _, ...rest } = r;
  return v === undefined ? rest : { ...rest, [id]: v };
};

/** How each service charges: its default, or the user's price per request or per 1,000 characters. */
function Billing({ settings, save }: Editing) {
  const { t } = useI18n();
  const [providers] = useLoad(() => api.billing(), []);
  // A unit picked before its price is typed.
  const [picked, setPicked] = useState<Record<string, 'characters' | 'requests'>>({});
  const perReq = settings['pricing.perRequest'];
  const shown = providers?.filter((p) => p.unit !== 'free');
  return (
    <section className="card">
      <h3>{t('billingTitle')}</h3>
      <p className="small muted">{t('billingHint')}</p>
      <div className="callout">
        <Icon name="info" size={16} />
        <span className="grow">{t('billingGemini')}</span>
      </div>
      <div className="table-wrap">
        <table className="lines billing-table">
          <thead>
            <tr>
              <th>{t('billingService')}</th>
              <th>{t('billingBy')}</th>
              <th>{t('billingPrice')}</th>
              <th>{t('billingLimit')}</th>
            </tr>
          </thead>
          <tbody>
            {shown?.map((p) => {
              const unit =
                perReq[p.id] !== undefined
                  ? 'requests'
                  : settings.pricing[p.id] !== undefined
                    ? 'characters'
                    : (picked[p.id] ?? 'default');
              const price = unit === 'requests' ? perReq[p.id] : settings.pricing[p.id];
              return (
                <tr key={p.id}>
                  <td>
                    <bdi>{p.label}</bdi>
                  </td>
                  <td>
                    <select
                      aria-label={`${p.label}: ${t('billingBy')}`}
                      value={unit}
                      onChange={(e) => {
                        const u = e.target.value;
                        const { [p.id]: _, ...rest } = picked;
                        setPicked(u === 'default' ? rest : { ...rest, [p.id]: u as 'characters' | 'requests' });
                        if (price !== undefined)
                          save({
                            pricing: without(settings.pricing, p.id),
                            'pricing.perRequest': without(perReq, p.id),
                          });
                      }}
                    >
                      <option value="default">
                        {t('billing_default')} ({t(`billing_${p.unit}`)})
                      </option>
                      <option value="characters">{t('billing_characters')}</option>
                      <option value="requests">{t('billing_requests')}</option>
                    </select>
                  </td>
                  <td>
                    {unit === 'default' ? (
                      <span className="small muted">{t(p.hasPrice ? 'billingBuiltIn' : 'billingUnknown')}</span>
                    ) : (
                      <NumberInput
                        label={`${p.label}: ${t('billingPrice')}`}
                        value={price}
                        step="any"
                        onSave={(n) =>
                          save(
                            unit === 'requests'
                              ? { 'pricing.perRequest': without(perReq, p.id, n) }
                              : { pricing: without(settings.pricing, p.id, n) },
                          )
                        }
                      />
                    )}
                  </td>
                  <td>
                    <NumberInput
                      label={`${p.label}: ${t('billingLimit')}`}
                      value={settings['quota.requestsPerDay'][p.id]}
                      min={1}
                      onSave={(n) =>
                        save({ 'quota.requestsPerDay': without(settings['quota.requestsPerDay'], p.id, n) })
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
