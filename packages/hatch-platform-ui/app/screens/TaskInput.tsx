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
  Switch,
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
  /** It cannot run now. */
  disabled?: () => boolean;
  onRun: (input: Record<string, unknown>) => void;
  /** In a window on a desk: in the words of the React UI. */
  desk?: boolean;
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
    if (props.desk) {
      if (!now) return null;
      if (!field) return t('web.runs.form.inputInvalidJson');
      return now.kind === 'required'
        ? t('web.runs.form.fieldRequired', { field: field.label })
        : t('web.runs.form.fieldInvalidJson', { field: field.key });
    }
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
        return props.desk ? (
          <Switch
            label={label}
            description={schema.description}
            checked={values()[key] === true}
            onChange={(checked) => change(key, checked)}
          />
        ) : (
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
            description={[
              schema.description,
              props.desk ? null : t('tasks.form.asJson'),
            ]
              .filter((part) => part)
              .join(' · ')}
            error={props.desk ? undefined : errorOf(key)}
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
          label={props.desk ? t('web.runs.form.rawLabel') : t('tasks.form.raw')}
          description={
            props.desk
              ? t('web.runs.form.rawDescription')
              : t('tasks.form.rawDescription')
          }
          rows={5}
          kind="code"
          placeholder="{}"
          error={props.desk ? undefined : errorOf()}
          value={written()}
          onChange={(value) => {
            written.set(value);
            problem.set(null);
          }}
        />
      ) : fields.length === 0 ? (
        <Text size="sm" tone="muted">
          {props.desk ? t('web.tasks.detail.noInput') : t('tasks.form.none')}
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
          label={props.desk ? t('web.runs.form.runNow') : t('tasks.runNow')}
          loading={props.busy()}
          disabled={props.disabled?.()}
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
