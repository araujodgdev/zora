import { Copy, RemoveFormatting } from 'lucide-react'
import { Suspense, lazy } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { CHANNEL_LABELS } from '@/lib/content'
import type { Channel } from '@/lib/content'
import {
  CHANNEL_TEXT_LIMITS,
  countCharacters,
  hasMarkdownFormatting,
  isMarkdownChannel,
  stripMarkdown,
} from '@/lib/post-text'
import { cn } from '@/lib/utils'

// Tiptap is only needed for blog articles; lazy-loading keeps it out of the
// item form chunk for social channels (X, LinkedIn, Instagram, TikTok, YouTube).
const MarkdownEditor = lazy(() => import('./content-markdown-editor'))

export type ContentBodyEditorProps = {
  /** Id of the visible label element ("Texto"). */
  labelId: string
  channel: Channel
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  /**
   * Whether the text differs from the saved item. The blog editor shows the
   * formatted text once it is saved and goes back to that view after a save.
   */
  dirty?: boolean
}

/**
 * The item's text, edited the way its channel publishes it (`@/lib/post-text`):
 * a rich-text editor that writes Markdown for the blog (showing the saved
 * text formatted until "Editar"); plain text with a
 * character count, a Markdown warning and a copy button for social networks.
 * Switching channel keeps the text; a social channel then offers to strip
 * the formatting.
 */
export function ContentBodyEditor(props: ContentBodyEditorProps) {
  if (isMarkdownChannel(props.channel)) {
    return (
      <Suspense fallback={<Skeleton className="min-h-72 w-full rounded-lg" />}>
        <MarkdownEditor {...props} />
      </Suspense>
    )
  }
  return <PlainPostEditor {...props} />
}

function PlainPostEditor({
  labelId,
  channel,
  value,
  onChange,
  onBlur,
}: ContentBodyEditorProps) {
  const limit = CHANNEL_TEXT_LIMITS[channel]
  const count = countCharacters(value)
  const over = limit !== null && count > limit
  const formatted = hasMarkdownFormatting(value)

  return (
    <div className="grid gap-2">
      <Textarea
        aria-labelledby={labelId}
        aria-describedby={`${labelId}-meta`}
        placeholder={`O texto do post, como vai aparecer no ${CHANNEL_LABELS[channel]}.`}
        value={value}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={over || undefined}
        className="min-h-56 text-[0.9375rem] leading-relaxed"
      />
      <div
        id={`${labelId}-meta`}
        className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs"
      >
        {limit !== null ? (
          <span
            className={cn(
              'tabular-nums',
              over ? 'text-destructive font-medium' : 'text-muted-foreground',
            )}
          >
            {count.toLocaleString('pt-BR')} / {limit.toLocaleString('pt-BR')}
            {over
              ? ` · ${(count - limit).toLocaleString('pt-BR')} acima do limite do ${CHANNEL_LABELS[channel]}`
              : ''}
          </span>
        ) : null}
        {formatted ? (
          <span className="text-status-draft flex items-center gap-2">
            O {CHANNEL_LABELS[channel]} não mostra formatação: os símbolos vão aparecer no post.
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onChange(stripMarkdown(value))}
            >
              <RemoveFormatting data-icon="inline-start" />
              Remover formatação
            </Button>
          </span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto"
          disabled={!value.trim()}
          onClick={() => void copyText(value)}
        >
          <Copy data-icon="inline-start" />
          Copiar texto
        </Button>
      </div>
    </div>
  )
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('Texto copiado.')
  } catch {
    toast.error('Não foi possível copiar. Selecione o texto e copie à mão.')
  }
}
