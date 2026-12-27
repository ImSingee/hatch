/**
 * The input of a task, and Run. Not a `Form`: that keeps a draft over the
 * task's own defaults, and refuses an empty text the task may take. The
 * fields start over when the task takes another input than before.
 */
import { computed, signal, untracked } from 'nsh';
import { t } from 'nsh/i18n';
import {
  Button,
  Checkbox,
  Each,
  IconPlayerPlay,
  If,
  NumberField,
  Row,
  Select,
  Stack,
  Text,
  TextArea,
  TextField,
} from '@hatch/ui';
import {
  choicesOf,
  firstValues,
  rawInput,
  runFields,
  runInput,
  textOf,
} from '../core/run-form';
import type {
  JsonSchema,
  RunField,
  RunFormError,
  RunValues,
} from '../core/run-form';

type Props = {
  schema: () => JsonSchema | null;
  busy: () => boolean;
  onRun: (input: Record<string, unknown>) => void;
};

function problemText(problem: RunFormError): string {
  switch (problem.kind) {
    case 'required':
      return t('tasks.form.required');
    case 'invalidJson':
      return t('tasks.form.invalidJson');
    case 'noObject':
      return t('tasks.form.noObject');
  }
}

export function TaskInput(props: Props) {
  const written = computed(() => JSON.stringify(props.schema()));
  return (
    <Each of={[written()]}>{() => untracked(() => <Fields {...props} />)}</Each>
  );
}

function Fields(props: Props) {
  const fields = runFields(props.schema());
  const values = signal<RunValues>(fields ? firstValues(fields) : {});
  const edited = signal<ReadonlySet<string>>(new Set());
  const written = signal('');
  const problem = signal<RunFormError | null>(null);

  const change = (key: string, value: unknown) => {
    values.set({ ...untracked(values), [key]: value });
    edited.set(new Set([...untracked(edited), key]));
    if (untracked(problem)?.field === key) problem.set(null);
  };
  const run = () => {
    const made = fields
      ? runInput(fields, untracked(values), untracked(edited))
      : rawInput(untracked(written));
    problem.set('error' in made ? made.error : null);
    if ('input' in made) props.onRun(made.input);
  };
  const errorOf = (key?: string) => {
    const now = problem();
    return now && now.field === key ? problemText(now) : undefined;
  };

  /** The field that is wrong and why, where there are several. */
  const wrong = () => {
    const now = problem();
    const field = fields?.find(({ key }) => key === now?.field);
    return now && field && fields!.length > 1
      ? t('tasks.form.wrong', { field: field.label, why: problemText(now) })
      : null;
  };

  const control = (field: RunField) => {
    const { key, schema, kind, label, required } = field;
    const common = { label, description: schema.description, required };
    const placeholder = schema['x-hatch-placeholder'];
    const text = () => textOf(values()[key]);
    switch (kind) {
      case 'boolean':
        return (
          <Checkbox
            label={label}
            description={schema.description}
            checked={values()[key] === true}
            onChange={(checked) => change(key, checked)}
          />
        );
      case 'enum':
        return (
          <Select
            {...common}
            options={choicesOf(field)}
            value={text() || valueOf(values()[key])}
            onChange={(value) => change(key, value ?? '')}
            clearable={!required}
          />
        );
      case 'number':
        return (
          <NumberField
            {...common}
            value={numberOf(values()[key])}
            onChange={(value) => change(key, value ?? '')}
            min={schema.minimum}
            max={schema.maximum}
            placeholder={placeholder}
          />
        );
      case 'json':
        return (
          <TextArea
            {...common}
            description={[schema.description, t('tasks.form.asJson')]
              .filter((part) => part)
              .join(' · ')}
            error={errorOf(key)}
            kind="code"
            value={text()}
            onChange={(value) => change(key, value)}
            placeholder={placeholder}
          />
        );
      case 'string':
        return schema['x-hatch-multiline'] ? (
          <TextArea
            {...common}
            value={text()}
            onChange={(value) => change(key, value)}
            placeholder={placeholder}
          />
        ) : (
          <TextField
            {...common}
            value={text()}
            onChange={(value) => change(key, value)}
            placeholder={placeholder}
          />
        );
    }
  };

  return (
    <Stack gap="lg" align="stretch">
      {fields === null ? (
        <TextArea
          label={t('tasks.form.raw')}
          description={t('tasks.form.rawDescription')}
          rows={5}
          kind="code"
          placeholder="{}"
          error={errorOf()}
          value={written()}
          onChange={(value) => {
            written.set(value);
            problem.set(null);
          }}
        />
      ) : fields.length === 0 ? (
        <Text size="sm" tone="muted">
          {t('tasks.form.none')}
        </Text>
      ) : (
        fields.map(control)
      )}
      {/* Its field may be out of sight. */}
      <If when={wrong()}>
        {(text) => (
          <Text size="sm" tone="danger">
            {text()}
          </Text>
        )}
      </If>
      <Row justify="end">
        <Button
          kind="primary"
          icon={IconPlayerPlay}
          label={t('tasks.runNow')}
          loading={props.busy()}
          onPress={run}
        />
      </Row>
    </Stack>
  );
}

const valueOf = (value: unknown): string | null =>
  value === undefined || value === null || value === '' ? null : String(value);

const numberOf = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;
