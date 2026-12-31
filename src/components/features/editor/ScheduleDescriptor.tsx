import { For } from 'solid-js';

import { cn } from '@/lib/css';
import type { DescriptorSegment } from '@/lib/descriptor';

import { useEditorContext } from './context';

export function ScheduleDescriptor() {
  const { descriptor, state } = useEditorContext();

  const segments = (): DescriptorSegment[] => {
    const value = descriptor();

    return typeof value === 'string' ? [{ text: value }] : value;
  };

  return (
    <div class="flex items-start gap-2 border-separator border-t p-4 text-sm">
      <div class="i-lucide-speech mt-[1px] size-4 shrink-0 text-content-tertiary" />

      <div class="flex flex-col gap-2">
        <p class="font-semibold text-content-secondary text-xs uppercase">In plain English</p>

        <p
          class={cn('leading-relaxed', {
            'text-content-secondary': state() === 'valid',
            'text-content-tertiary': state() !== 'valid',
          })}>
          <For each={segments()}>
            {segment =>
              segment.highlight ? (
                <span class="font-medium text-content-primary">{segment.text}</span>
              ) : (
                segment.text
              )
            }
          </For>
        </p>
      </div>
    </div>
  );
}
