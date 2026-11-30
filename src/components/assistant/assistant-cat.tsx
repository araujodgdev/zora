import catIdleAlpha from '@/assets/brand/assistant-cat-idle-alpha.mp4'
import catIdleStill from '@/assets/brand/assistant-cat-idle-still.webp'
import catSleepingAlpha from '@/assets/brand/assistant-cat-sleeping-alpha.mp4'
import catSleepingStill from '@/assets/brand/assistant-cat-sleeping-still.webp'
import catThinkingAlpha from '@/assets/brand/assistant-cat-thinking-alpha.mp4'
import catThinkingStill from '@/assets/brand/assistant-cat-thinking-still.webp'
import catWorkingAlpha from '@/assets/brand/assistant-cat-working-alpha.mp4'
import catWorkingStill from '@/assets/brand/assistant-cat-working-still.webp'
import catWritingAlpha from '@/assets/brand/assistant-cat-writing-alpha.mp4'
import catWritingStill from '@/assets/brand/assistant-cat-writing-still.webp'
import { AlphaLoop } from '@/components/brand'
import { cn } from '@/lib/utils'

/** Visual state of the assistant's claymation cat. */
export type AssistantCatMood = 'sleeping' | 'idle' | 'thinking' | 'writing' | 'working'

const CAT_ASSETS: Record<
  AssistantCatMood,
  { src: string; still: string; width: number; height: number }
> = {
  sleeping: { src: catSleepingAlpha, still: catSleepingStill, width: 300, height: 122 },
  idle: { src: catIdleAlpha, still: catIdleStill, width: 300, height: 288 },
  thinking: { src: catThinkingAlpha, still: catThinkingStill, width: 280, height: 300 },
  writing: { src: catWritingAlpha, still: catWritingStill, width: 300, height: 188 },
  working: { src: catWorkingAlpha, still: catWorkingStill, width: 300, height: 214 },
}

export const ASSISTANT_CAT_STATUS_LABELS: Partial<Record<AssistantCatMood, string>> = {
  thinking: 'Pensando…',
  working: 'Trabalhando…',
  writing: 'Escrevendo…',
}

/**
 * The assistant's claymation cat, cut out straight onto any surface (dark,
 * light or fun mode) via `AlphaLoop`. Pass an explicit height class (e.g.
 * `h-11` or `h-12`); width follows the clip's aspect ratio automatically.
 * Respects `prefers-reduced-motion` by showing the transparent WebP still.
 */
export function AssistantCat({
  mood,
  className,
}: {
  mood: AssistantCatMood
  className?: string
}) {
  const asset = CAT_ASSETS[mood]
  return (
    <AlphaLoop
      key={mood}
      src={asset.src}
      still={asset.still}
      width={asset.width}
      height={asset.height}
      className={cn('shrink-0', className)}
    />
  )
}
