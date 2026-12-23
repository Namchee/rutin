import { createContext, createMemo, createSignal, type JSXElement, useContext } from 'solid-js';
import { useQueryState } from '@/lib/hooks/use-query-state';
import { Processors } from '@/lib/processors';
import type { FieldName, ScheduleFormat } from '@/types/schedule';

export type ScheduleState = 'valid' | 'invalid' | 'incomplete';
export type ScheduleType = 'macro' | 'normal';

const ScheduleLabel: Record<Exclude<ScheduleState, 'valid'>, string> = {
  incomplete: 'Schedule is not complete',
  invalid: 'There are error(s) in your schedule syntax',
};

interface Macro {
  label: string;
  alias: string;
}

export const Macros: Record<ScheduleFormat, Record<string, Macro>> = {
  amazon: {},
  'cf-workers': {},
  node: {
    '@annually': { alias: '0 0 1 1 *', label: 'Every year' },
    '@daily': { alias: '0 0 * * *', label: 'Every day' },
    '@hourly': { alias: '0 * * * *', label: 'Every hour' },
    '@midnight': { alias: '0 0 * * *', label: 'Every day on midnight' },
    '@monthly': { alias: '0 0 1 * *', label: 'Every month' },
    '@weekly': { alias: '0 0 * * 0', label: 'Every week' },
    '@yearly': { alias: '0 0 1 1 *', label: 'Every year' },
  },
  quartz: {},
  // biome-ignore assist/source/useSortedKeys: Keep fields in logical cron order rather than alphabetical
  systemd: {
    minutely: { alias: '*-*-* *:*:00', label: 'Every minute' },
    hourly: { alias: '*-*-* *:00:00', label: 'Every hour' },
    daily: { alias: '*-*-* 00:00:00', label: 'Every day' },
    weekly: { alias: 'Mon *-*-* 00:00:00', label: 'Every week on Mondays' },
    monthly: { alias: '*-*-01 00:00:00', label: 'Every month on 1st day' },
    yearly: { alias: '*-01-01 00:00:00', label: 'Every year on 1st date' },
    quarterly: { alias: '*-01,04,07,10-01 00:00:00', label: 'Every quarter year' },
    semianually: { alias: '*-01,07-01 00:00:00', label: 'Twice per year' },
  },
  unix: {
    '@annually': { alias: '0 0 1 1 *', label: 'Every year' },
    '@daily': { alias: '0 0 * * *', label: 'Every day' },
    '@hourly': { alias: '0 * * * *', label: 'Every hour' },
    '@midnight': { alias: '0 0 * * *', label: 'Every day on midnight' },
    '@monthly': { alias: '0 0 1 * *', label: 'Every month' },
    '@weekly': { alias: '0 0 * * 0', label: 'Every week' },
    '@yearly': { alias: '0 0 1 1 *', label: 'Every year' },
  },
};

interface ExistingToken {
  name: FieldName;
  position: [number, number];
}

function createEditorContext() {
  let input: HTMLInputElement | undefined;

  function ref(el: HTMLInputElement) {
    input = el;
  }

  const [format, setFormat] = useQueryState<ScheduleFormat>('dialect', { default: 'unix' });
  const [currentToken, setCurrentToken] = createSignal<FieldName | undefined>(undefined);
  const [value, setValue] = useQueryState('q', { default: '' });

  const parsed = createMemo(() => Processors[format()].process(value()));

  const state = () => parsed().status;
  const normal = () => parsed().normal;
  const tokens = () => parsed().tokens;
  const errors = () => {
    const p = parsed();
    if (p.status === 'invalid') {
      return p.error;
    }

    return [];
  };

  const descriptor = () => {
    const p = parsed();
    if (p.status === 'valid') {
      return p.descriptor;
    }

    return ScheduleLabel[p.status];
  };

  const generator = () => {
    const p = parsed();
    if (p.status === 'valid') {
      return p.generator;
    }

    return undefined;
  };

  function updateCurrentToken() {
    if (!input) {
      return;
    }

    const { selectionStart } = input;
    const val = value();
    const trimmed = val.trim();

    if (selectionStart === null) {
      return;
    }

    if (
      trimmed.length === 0 ||
      (trimmed.startsWith('@') && Object.keys(Macros[format()]).length > 0) ||
      (trimmed.endsWith('ly') && Object.keys(Macros[format()]).length > 0)
    ) {
      setCurrentToken(undefined);
      return;
    }

    const currentTokens = Object.entries(tokens())
      .map(([name, token]) => {
        if (!token) {
          return undefined;
        }

        return {
          name,
          position: token.position,
        };
      })
      .filter(Boolean) as ExistingToken[];
    currentTokens.sort((a, b) => a.position[0] - b.position[0]);

    let currentToken = currentTokens.find(({ position }) => selectionStart <= position[1]);

    // if it ends with whitespace, just select the last one
    if (val.match(/\s+$/)) {
      currentToken = currentTokens.at(-1);
    }

    setCurrentToken(currentToken?.name as FieldName);
  }

  function onInput(val: string) {
    setValue(val);
    updateCurrentToken();
  }

  function onBlur(event: FocusEvent) {
    const target = event.relatedTarget;

    if (!target || !(target instanceof HTMLElement) || !target.dataset.hint) {
      setCurrentToken(undefined);
    }
  }

  function onHintSelect(field: FieldName) {
    const pos = tokens()[field]?.position;

    if (pos === undefined || !input) {
      return;
    }

    input.focus();
    input.setSelectionRange(pos[0], pos[1]);
  }

  function normalize() {
    const { value: normalizedValue } = Processors[format()].normalize(value());

    setValue(normalizedValue);
  }

  function updateFormat(newFormat: ScheduleFormat) {
    const val =
      state() === 'valid' ? Processors[newFormat].convert(tokens(), value(), format()).value : value();

    setFormat(newFormat);
    setValue(val);
  }

  return {
    currentToken,
    descriptor,
    errors,
    format,
    generator,
    normal,
    normalize,
    onBlur,
    onCaretMovement: updateCurrentToken,
    onHintSelect,

    onInput,
    ref,

    setFormat: updateFormat,
    setValue,
    state,
    tokens,

    value,
  } as const;
}

export const EditorContext = createContext<ReturnType<typeof createEditorContext>>();

export function EditorContextProvider(props: { children: JSXElement }) {
  return (
    <EditorContext.Provider value={createEditorContext()}>{props.children}</EditorContext.Provider>
  );
}

export function useEditorContext() {
  const store = useContext(EditorContext);
  if (!store) {
    throw new Error('useEditorContext must be used within EditorContextProvider');
  }

  return store;
}
