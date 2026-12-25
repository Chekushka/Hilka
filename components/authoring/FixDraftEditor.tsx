'use client';

/**
 * A draft `fix` task: edit its fields (including `payload.broken`, what the
 * student will see), then run a reference AND `broken` in the browser and
 * publish. Like DraftTaskEditor, Publish always saves first, in sequence —
 * but this needs two clean runs, not one: `reference.code` must pass every
 * check, and `broken` must fail at least one (TASK_SCHEMA.md, "Reference
 * solutions" — a broken program that already passes is a bug in the task).
 */
import { useRevisionPublished } from './TaskRevision';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CodeEditor } from '@/components/editor/CodeEditor';
import { GridView } from '@/components/canvas/GridView';
import { TurtleCanvas } from '@/components/canvas/TurtleCanvas';
import { humanize, humanizeStop } from '@/lib/errors';
import { t } from '@/lib/i18n';
import { createRunner, type GridWorld, type PythonRunner, type RunResult } from '@/lib/runner';
import { DEFAULT_GRID_WORLD } from '@/lib/task/grid';
import { evaluateCasesAgainstOwnRuns, type Check, type CheckRunOutcome } from '@/lib/checker';
import type { FixPayload, RunCase, Surface } from '@/lib/task/types';
import {
  deliveryFormFromPayload,
  surfacePayloadFields,
  validateDeliveryForm,
  type DeliveryFormState
} from '@/lib/task/delivery-form';
import { FileDeliveryFields } from './FileDeliveryFields';
import { GridWorldField } from './GridWorldField';
import { lintForFileDelivery, type LintedSource } from './file-lint-gate';
import { FileLintReport } from './FileLintReport';
import { ChecksField } from './ChecksField';
import { CasesField } from './CasesField';
import { GradeTagsField, HintsField } from './HintsField';
import { checkKindsFor } from '@/lib/task/check-form';
import { parseCasesJson, parseChecksJson, parseGradeTags, parseHints, hasCasesText } from './task-form-utils';
import { FormSection } from './FormSection';

export interface DraftFixTask {
  id: string;
  title: string;
  payload: FixPayload;
  checks: Check[];
  cases?: RunCase[];
  hints: string[];
  difficulty: number;
  gradeTags: number[];
}

interface FixDraftEditorProps {
  task: DraftFixTask;
  /** The live reference solution, when editing a published task's revision; a draft starts without one. */
  initialReferenceCode?: string;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type PublishState =
  | { kind: 'idle' }
  | { kind: 'publishing' }
  | { kind: 'success'; version: number }
  | { kind: 'run_failed' }
  | { kind: 'checks_failed'; failures: string[] }
  | { kind: 'broken_passes' }
  | { kind: 'error'; message: string };

export function FixDraftEditor({ task, initialReferenceCode }: FixDraftEditorProps) {
  const onPublished = useRevisionPublished();
  const [title, setTitle] = useState(task.title);
  const [surface, setSurface] = useState<Surface>(task.payload.surface);
  const [grid, setGrid] = useState<GridWorld>(task.payload.grid ?? DEFAULT_GRID_WORLD);
  const runGrid = surface === 'grid' ? grid : undefined;
  const [prompt, setPrompt] = useState(task.payload.prompt);
  const [broken, setBroken] = useState(task.payload.broken);
  const [checksText, setChecksText] = useState(JSON.stringify(task.checks, null, 2));
  const [casesText, setCasesText] = useState(JSON.stringify(task.cases ?? [], null, 2));
  const [hintsText, setHintsText] = useState(task.hints.join('\n'));
  const [difficulty, setDifficulty] = useState(task.difficulty);
  const [gradeTagsText, setGradeTagsText] = useState(task.gradeTags.join(', '));
  const [delivery, setDelivery] = useState<DeliveryFormState>(() => deliveryFormFromPayload(task.payload));
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [referenceCode, setReferenceCode] = useState(initialReferenceCode ?? '');
  const [running, setRunning] = useState(false);
  // One run per case (docs/TASK_SCHEMA.md, "Run cases"); a task with no
  // cases is a single-element array with no stdin, so `run` (case 0) and the
  // rest of this component's single-result assumptions still hold.
  const [caseResults, setCaseResults] = useState<RunResult[] | null>(null);
  const [casesRun, setCasesRun] = useState<RunCase[]>([]);
  const [casesError, setCasesError] = useState<string | null>(null);
  const [checksError, setChecksError] = useState<string | null>(null);
  // The reference judged against the checks and cases as they stood at the
  // run — the same evaluation POST /api/tasks/[id]/publish repeats. Without
  // it, Publish enabled on any clean run, however wrong its output.
  const [referenceOutcome, setReferenceOutcome] = useState<CheckRunOutcome | null>(null);
  const run = caseResults?.[0] ?? null;

  const [runningBroken, setRunningBroken] = useState(false);
  const [brokenRun, setBrokenRun] = useState<RunResult | null>(null);

  const [publishState, setPublishState] = useState<PublishState>({ kind: 'idle' });
  // The file-upload linter's verdict on this task's own programs, taken at
  // the last reference run; `undefined` until a run happens with file
  // delivery on (components/authoring/file-lint-gate.ts).
  const [fileLint, setFileLint] = useState<LintedSource[] | null | undefined>(undefined);
  const fileLintBlocks = delivery.enabled && (fileLint === undefined || fileLint === null || fileLint.length > 0);

  const runnerRef = useRef<PythonRunner | null>(null);
  useEffect(() => {
    const runner = createRunner();
    runnerRef.current = runner;
    runner.warmUp().catch(() => {});
    return () => {
      runner.dispose();
      runnerRef.current = null;
    };
  }, []);

  /** Saves the form's current fields, returning them for the caller (Publish chains off this) rather than re-reading state that might race a later keystroke. */
  async function save(): Promise<{ ok: true; checks: Check[]; cases: RunCase[] } | { ok: false }> {
    const parsedChecks = parseChecksJson(checksText);
    if (!parsedChecks.ok) {
      setSaveState('error');
      setSaveError(t('authoring.checksInvalidJson'));
      return { ok: false };
    }
    const parsedCases = parseCasesJson(casesText);
    if (!parsedCases.ok) {
      setSaveState('error');
      setSaveError(t('authoring.casesInvalidJson'));
      return { ok: false };
    }
    if (broken.trim().length === 0) {
      setSaveState('error');
      setSaveError(t('authoring.brokenCodeEmpty'));
      return { ok: false };
    }
    const deliveryError = validateDeliveryForm(delivery);
    if (deliveryError) {
      setSaveState('error');
      setSaveError(
        t(deliveryError === 'filename' ? 'authoring.deliveryFilenameInvalid' : 'authoring.deliveryMaxKbInvalid')
      );
      return { ok: false };
    }
    setSaveState('saving');
    setSaveError(null);
    const response = await fetch(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        payload: { type: 'fix', surface, prompt, broken, ...surfacePayloadFields(surface, grid, delivery) },
        checks: parsedChecks.checks,
        cases: parsedCases.cases,
        hints: parseHints(hintsText),
        difficulty,
        gradeTags: parseGradeTags(gradeTagsText)
      })
    });
    if (!response.ok) {
      setSaveState('error');
      setSaveError(t('authoring.saveError'));
      return { ok: false };
    }
    setSaveState('saved');
    return { ok: true, checks: parsedChecks.checks, cases: parsedCases.cases };
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    await save();
  }

  async function handleRunReference() {
    const runner = runnerRef.current;
    if (!runner) return;
    const parsedChecks = parseChecksJson(checksText);
    setChecksError(parsedChecks.ok ? null : t('authoring.checksInvalidJson'));
    const parsedCases = parseCasesJson(casesText);
    setCasesError(parsedCases.ok ? null : t('authoring.casesInvalidJson'));
    if (!parsedChecks.ok || !parsedCases.ok) return;
    const cases = parsedCases.cases.length > 0 ? parsedCases.cases : [{ stdin: [] as string[] }];
    setRunning(true);
    setCaseResults(null);
    setReferenceOutcome(null);
    setCasesRun(cases);
    setPublishState({ kind: 'idle' });
    const results: RunResult[] = [];
    for (const runCase of cases) {
      results.push(await runner.run(referenceCode, { mode: 'headless', stdin: runCase.stdin, grid: runGrid }));
    }
    setCaseResults(results);
    setReferenceOutcome(evaluateCasesAgainstOwnRuns(referenceCode, parsedChecks.checks, cases, results));
    setFileLint(
      delivery.enabled
        ? await lintForFileDelivery(runner, [
            { source: 'reference', code: referenceCode },
            { source: 'broken', code: broken }
          ])
        : undefined
    );
    setRunning(false);
  }

  const casesFailed = caseResults?.some((result) => result.error !== null || result.timedOut) ?? false;
  const referenceFailsChecks = referenceOutcome !== null && !referenceOutcome.passed;
  // The server's verdict once Publish was pressed, else the editor's own from the last run.
  const checkFailures =
    publishState.kind === 'checks_failed'
      ? publishState.failures
      : referenceFailsChecks && referenceOutcome.ranCleanly
        ? referenceOutcome.failures
        : null;

  async function handleRunBroken() {
    const runner = runnerRef.current;
    if (!runner) return;
    setRunningBroken(true);
    setBrokenRun(null);
    setPublishState({ kind: 'idle' });
    const result = await runner.run(broken, { mode: 'headless', grid: runGrid });
    setBrokenRun(result);
    setRunningBroken(false);
  }

  async function handlePublish() {
    if (!run || !caseResults || casesFailed || referenceFailsChecks || !brokenRun || fileLintBlocks) return;
    setPublishState({ kind: 'publishing' });
    const saved = await save();
    if (!saved.ok) {
      setPublishState({ kind: 'idle' });
      return;
    }
    const response = await fetch(`/api/tasks/${task.id}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        referenceCode,
        run,
        brokenRun,
        ...(saved.cases.length > 0 ? { caseRuns: caseResults } : {})
      })
    });
    const body: { error?: string; failures?: string[]; version?: number } = await response.json().catch(() => ({}));
    if (response.ok) {
      setPublishState({ kind: 'success', version: body.version ?? 1 });
      onPublished();
      return;
    }
    if (body.error === 'reference_run_failed') {
      setPublishState({ kind: 'run_failed' });
    } else if (body.error === 'reference_fails_checks') {
      setPublishState({ kind: 'checks_failed', failures: body.failures ?? [] });
    } else if (body.error === 'broken_passes_checks') {
      setPublishState({ kind: 'broken_passes' });
    } else if (body.error === 'not_a_draft') {
      setPublishState({ kind: 'error', message: t('authoring.alreadyPublished') });
    } else if (body.error === 'publish_race') {
      setPublishState({ kind: 'error', message: t('authoring.publishRace') });
    } else {
      setPublishState({ kind: 'error', message: t('authoring.saveError') });
    }
  }

  if (publishState.kind === 'success') {
    return (
      <section className="mt-6 rounded-md border-l-4 border-growth bg-surface p-4">
        <h2 className="font-semibold text-growth">
          {t('authoring.publishSuccess', { version: publishState.version })}
        </h2>
      </section>
    );
  }

  return (
    <div className="mt-6 flex flex-col gap-8">
      <form onSubmit={handleSave} className="flex flex-col gap-5">
        <FormSection title={t('authoring.sectionAbout')}>
          <div className="flex flex-col gap-1.5">
            <label className="text-sm text-ink-muted" htmlFor="title">
              {t('authoring.titleLabel')}
            </label>
            <input
              id="title"
              required
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="rounded-md border border-line bg-surface px-3 py-2 text-ink"
            />
          </div>

          <div className="flex flex-wrap gap-5">
            <div className="flex flex-col gap-1.5">
              <label className="text-sm text-ink-muted" htmlFor="difficulty">
                {t('authoring.difficultyLabel')}
              </label>
              <input
                id="difficulty"
                type="number"
                min={1}
                max={5}
                value={difficulty}
                onChange={(event) => setDifficulty(Number(event.target.value))}
                className="w-24 rounded-md border border-line bg-surface px-3 py-2 text-ink"
              />
            </div>
            <GradeTagsField value={gradeTagsText} onChange={setGradeTagsText} />
          </div>
        </FormSection>

        <FormSection title={t('authoring.sectionStudent')}>
          <div className="flex flex-col gap-1.5">
            <label className="text-sm text-ink-muted" htmlFor="surface">
              {t('authoring.surfaceLabel')}
            </label>
            <select
              id="surface"
              value={surface}
              onChange={(event) => setSurface(event.target.value as Surface)}
              className="rounded-md border border-line bg-surface px-3 py-2 text-ink"
            >
              <option value="turtle">{t('authoring.surfaceTurtle')}</option>
              <option value="console">{t('authoring.surfaceConsole')}</option>
              <option value="grid">{t('authoring.surfaceGrid')}</option>
            </select>
          </div>

          {surface === 'grid' && <GridWorldField value={grid} onChange={setGrid} />}

          <div className="flex flex-col gap-1.5">
            <label className="text-sm text-ink-muted" htmlFor="prompt">
              {t('authoring.promptLabel')}
            </label>
            <textarea
              id="prompt"
              required
              rows={3}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              className="rounded-md border border-line bg-surface px-3 py-2 text-ink"
            />
            <p className="text-xs text-ink-muted">{t('authoring.promptHint')}</p>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-sm text-ink-muted" htmlFor="broken">
              {t('authoring.brokenCodeLabel')}
            </label>
            <CodeEditor value={broken} onChange={setBroken} ariaLabel={t('authoring.brokenCodeLabel')} />
            <p className="text-xs text-ink-muted">{t('authoring.brokenCodeHint')}</p>
          </div>

          {surface === 'grid' ? (
            <p className="text-sm text-ink-muted">{t('authoring.gridNoFile')}</p>
          ) : (
            <FileDeliveryFields
              value={delivery}
              onChange={(next) => {
                if (next.enabled !== delivery.enabled) setFileLint(undefined);
                setDelivery(next);
              }}
            />
          )}
        </FormSection>

        <FormSection title={t('authoring.sectionChecking')}>
          <ChecksField
            id="checks"
            value={checksText}
            onChange={setChecksText}
            kinds={checkKindsFor('fix')}
            hasCases={hasCasesText(casesText)}
            label={t('authoring.checksLabel')}
            jsonLabel={t('authoring.checksJsonLabel')}
            jsonHint={t('authoring.checksHint')}
            error={checksError}
          />

          <CasesField
            id="cases"
            value={casesText}
            onChange={setCasesText}
            kinds={checkKindsFor('fix')}
            error={casesError}
          />
        </FormSection>

        <FormSection>
          <HintsField value={hintsText} onChange={setHintsText} />
        </FormSection>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={saveState === 'saving'}
            className="self-start rounded-md border border-accent px-4 py-2 text-sm text-accent disabled:opacity-50"
          >
            {saveState === 'saving' ? t('authoring.saving') : t('authoring.save')}
          </button>
          {saveState === 'saved' && <span className="text-sm text-growth">{t('authoring.saved')}</span>}
          {saveState === 'error' && saveError && <span className="text-sm text-attention">{saveError}</span>}
        </div>
      </form>

      <section className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t('authoring.referenceTitle')}</h2>
          <p className="mt-1 text-sm text-ink-muted">{t('authoring.referenceNote')}</p>
        </div>

        <CodeEditor
          value={referenceCode}
          onChange={setReferenceCode}
          errorLine={caseResults?.find((result) => result.error)?.error?.line ?? null}
          ariaLabel={t('authoring.referenceEditorLabel')}
        />

        <button
          type="button"
          onClick={handleRunReference}
          disabled={running}
          className="self-start rounded-md border border-accent px-4 py-2 text-sm text-accent disabled:opacity-50"
        >
          {running ? t('authoring.runningReference') : t('authoring.runReference')}
        </button>

        {caseResults?.map((result, index) => (
          <div key={index} className="flex flex-col gap-2">
            {caseResults.length > 1 && (
              <p className="text-xs uppercase tracking-wide text-ink-muted">
                {casesRun[index]?.label ?? t('workspace.caseLabel', { n: index + 1 })}
              </p>
            )}
            <div className="flex flex-wrap gap-4">
              {surface === 'turtle' && <TurtleCanvas drawing={result.drawing} label={t('workspace.yourDrawing')} />}
              {surface === 'grid' && <GridView world={grid} steps={result.grid?.steps ?? []} />}
              {surface === 'console' && (
                <pre className="min-w-[220px] flex-1 whitespace-pre-wrap rounded-md border border-line bg-code-bg p-3 font-mono text-sm text-ink">
                  {result.stdout || t('workspace.outputEmpty')}
                </pre>
              )}
            </div>
            {result.error && (
              <p className="text-sm text-attention">{humanize(result.error, referenceCode).explanation}</p>
            )}
            {result.timedOut && <p className="text-sm text-attention">{humanizeStop(result.stopReason).explanation}</p>}
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5">
        <div>
          <h2 className="text-lg font-semibold text-ink">{t('authoring.brokenRunTitle')}</h2>
          <p className="mt-1 text-sm text-ink-muted">{t('authoring.brokenRunNote')}</p>
        </div>

        <button
          type="button"
          onClick={handleRunBroken}
          disabled={runningBroken}
          className="self-start rounded-md border border-accent px-4 py-2 text-sm text-accent disabled:opacity-50"
        >
          {runningBroken ? t('authoring.runningReference') : t('authoring.runBroken')}
        </button>

        {brokenRun && (
          <div className="flex flex-wrap gap-4">
            {surface === 'turtle' && <TurtleCanvas drawing={brokenRun.drawing} label={t('workspace.yourDrawing')} />}
            {surface === 'grid' && <GridView world={grid} steps={brokenRun.grid?.steps ?? []} />}
            {surface === 'console' && (
              <pre className="min-w-[220px] flex-1 whitespace-pre-wrap rounded-md border border-line bg-code-bg p-3 font-mono text-sm text-ink">
                {brokenRun.stdout || t('workspace.outputEmpty')}
              </pre>
            )}
          </div>
        )}
        {brokenRun?.error && <p className="text-sm text-ink-muted">{humanize(brokenRun.error, broken).explanation}</p>}
        {brokenRun?.timedOut && <p className="text-sm text-ink-muted">{humanizeStop(brokenRun.stopReason).explanation}</p>}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-5">
        {delivery.enabled && caseResults && fileLint !== undefined && <FileLintReport result={fileLint} />}
        {delivery.enabled && caseResults && fileLint === undefined && (
          <p className="text-xs text-ink-muted">{t('authoring.deliveryLintNeedsRun')}</p>
        )}

        <button
          type="button"
          onClick={handlePublish}
          disabled={
            !caseResults ||
            casesFailed ||
            referenceFailsChecks ||
            !brokenRun ||
            fileLintBlocks ||
            publishState.kind === 'publishing'
          }
          className="self-start rounded-md bg-accent px-4 py-2 text-sm text-surface disabled:opacity-50"
        >
          {publishState.kind === 'publishing' ? t('authoring.publishing') : t('authoring.publish')}
        </button>
        {(!caseResults || !brokenRun) && (
          <p className="text-xs text-ink-muted">{t('authoring.publishNeedsBothRuns')}</p>
        )}

        {publishState.kind === 'run_failed' && (
          <p className="text-sm text-attention">{t('authoring.publishRunFailed')}</p>
        )}
        {checkFailures && (
          <div className="text-sm text-attention">
            <p>{t('authoring.publishChecksFailed')}</p>
            <ul className="mt-1 list-disc pl-5">
              {checkFailures.map((failure, index) => (
                <li key={index}>{failure}</li>
              ))}
            </ul>
          </div>
        )}
        {publishState.kind === 'broken_passes' && (
          <p className="text-sm text-attention">{t('authoring.publishBrokenPasses')}</p>
        )}
        {publishState.kind === 'error' && <p className="text-sm text-attention">{publishState.message}</p>}
      </section>
    </div>
  );
}
