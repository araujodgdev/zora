import * as React from "react"
import { cn } from "cn"
import { ClayTextarea } from "@/components/clay/clay-input"
import { useUiMode } from "@/lib/ui-mode"

/** Inline-edited text (a transparent heading, like the item title) stays classic in fun mode. */
const isInlineEdit = (className?: string) => /\bbg-transparent\b/.test(className ?? "")

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  const uiMode = useUiMode()

  // Fun mode: the clay field with a textarea in its groove.
  if (uiMode === "fun" && !isInlineEdit(className)) {
    // rows={1}: a single line that grows (the assistant's composer).
    return (
      <ClayTextarea
        data-slot="textarea"
        className={className}
        {...props}
        compact={props.rows === 1}
        size="sm"
        color="stone"
      />
    )
  }

  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-card px-2.5 py-2 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
