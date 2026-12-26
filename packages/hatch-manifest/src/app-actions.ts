/**
 * `app.actions`: what a native App offers outside its own window, in Siri
 * and Shortcuts on Apple's systems and behind the client's icon on Android
 * (`docs/app-actions.md`). Declared, not set at run time, so that a shell
 * knows the actions before the App ever ran and a rollback brings back the
 * old ones. An App also declares the native capability `actions`.
 *
 * Names are a contract: a shortcut the user saved keeps the App's id and the
 * action's name.
 */
import { z } from 'zod';
import { GLANCE_ICONS } from '../../hatch-platform-api/glance.js';

export const APP_ACTIONS_MAX_COUNT = 20;
export const APP_ACTION_TITLE_MAX_LENGTH = 60;
export const APP_ACTION_ASK_MAX_LENGTH = 120;
export const APP_ACTION_OPTIONS_MAX_COUNT = 20;
/** The longest `default` of a `text` input. */
export const APP_ACTION_TEXT_DEFAULT_MAX_LENGTH = 300;

export const APP_ACTION_NAME_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** An input's name is a property the handler destructures. */
export const APP_ACTION_INPUT_NAME_RE = /^[a-z][a-zA-Z0-9]{0,39}$/;

/**
 * The types of an input. An action has at most one of each: the intent a
 * client is built with has one field per type, so the type says which value
 * is meant.
 */
export const APP_ACTION_INPUT_TYPES = [
  'text',
  'number',
  'date',
  'choice',
] as const;
export type AppActionInputType = (typeof APP_ACTION_INPUT_TYPES)[number];

const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => text.trim() !== '' && !/[\r\n]/.test(text), {
      message: 'must be one line of text',
    });

const common = {
  title: line(APP_ACTION_TITLE_MAX_LENGTH),
  /** The question put to the user when the value is missing. */
  ask: line(APP_ACTION_ASK_MAX_LENGTH).optional(),
};

/** `default` makes an input optional; without it a missing value is asked for. */
const inputSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('text'),
      ...common,
      default: z
        .string()
        .min(1)
        .max(APP_ACTION_TEXT_DEFAULT_MAX_LENGTH)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('number'),
      ...common,
      default: z.number().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('date'),
      ...common,
      /** The time the action runs. A fixed date would soon be a past one. */
      default: z.literal('now').optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('choice'),
      ...common,
      options: z
        .array(line(APP_ACTION_TITLE_MAX_LENGTH))
        .min(1)
        .max(APP_ACTION_OPTIONS_MAX_COUNT),
      default: z.string().optional(),
    })
    .strict()
    .superRefine((input, ctx) => {
      if (new Set(input.options).size !== input.options.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'must not repeat an option',
          path: ['options'],
        });
      }
      if (
        input.default !== undefined &&
        !input.options.includes(input.default)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be one of the options',
          path: ['default'],
        });
      }
    }),
]);

const actionSchema = z
  .object({
    title: line(APP_ACTION_TITLE_MAX_LENGTH),
    /** One of the glance icons, which every client carries. */
    icon: z
      .enum(GLANCE_ICONS, {
        error: 'must be one of the glance icons (GLANCE_ICONS)',
      })
      .optional(),
    inputs: z
      .record(z.string(), inputSchema)
      .superRefine((inputs, ctx) => {
        const seen = new Set<AppActionInputType>();
        for (const [name, { type }] of Object.entries(inputs)) {
          if (!APP_ACTION_INPUT_NAME_RE.test(name)) {
            ctx.addIssue({
              code: 'custom',
              message:
                'an input name is a letter a-z, then at most 39 letters or digits',
              path: [name],
            });
          }
          if (seen.has(type)) {
            ctx.addIssue({
              code: 'custom',
              message: `an action takes at most one input of each type (${APP_ACTION_INPUT_TYPES.join(', ')})`,
              path: [name, 'type'],
            });
          }
          seen.add(type);
        }
      })
      .optional(),
  })
  .strict();

export const appActionsSchema = z
  .record(z.string(), actionSchema)
  .superRefine((actions, ctx) => {
    const names = Object.keys(actions);
    if (names.length > APP_ACTIONS_MAX_COUNT) {
      ctx.addIssue({
        code: 'custom',
        message: `an App has at most ${APP_ACTIONS_MAX_COUNT} actions`,
      });
    }
    for (const name of names.filter((key) => !APP_ACTION_NAME_RE.test(key))) {
      ctx.addIssue({
        code: 'custom',
        message:
          'an action name is a letter a-z, then at most 39 lowercase letters, digits or hyphens',
        path: [name],
      });
    }
  });

export type AppActionsDeclaration = z.infer<typeof appActionsSchema>;

/** An input as a deployment keeps it and a client reads it. */
export type AppActionInput = { name: string } & z.infer<typeof inputSchema>;

export type AppAction = {
  name: string;
  title: string;
  icon?: string;
  inputs: AppActionInput[];
};

/**
 * The declaration as lists. A deployment is stored as `jsonb`, which does
 * not keep the order of an object's keys, and the order is the author's: a
 * client shows the first actions first and asks for the inputs in turn.
 */
export function listAppActions(declared: AppActionsDeclaration): AppAction[] {
  return Object.entries(declared).map(([name, { inputs, ...action }]) => ({
    name,
    ...action,
    inputs: Object.entries(inputs ?? {}).map(([input, definition]) => ({
      name: input,
      ...definition,
    })),
  }));
}
