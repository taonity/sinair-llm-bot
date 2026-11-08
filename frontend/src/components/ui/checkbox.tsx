'use client'

import type { InputHTMLAttributes } from 'react'
import { Check, Minus } from 'lucide-react'
import { cn } from '@/lib/utils'

export function Checkbox({ indeterminate = false, className, ...props }: InputHTMLAttributes<HTMLInputElement> & {
  indeterminate?: boolean
}) {
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        {...props}
        type="checkbox"
        ref={(input) => { if (input) input.indeterminate = indeterminate }}
        className={cn('peer m-0 size-4 appearance-none rounded-[3px] border border-muted-foreground/60 bg-muted/60 transition-colors checked:border-muted-foreground checked:bg-muted indeterminate:border-muted-foreground indeterminate:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50', className)}
      />
      {indeterminate ? (
        <Minus aria-hidden="true" strokeWidth={3} className="pointer-events-none absolute size-3 text-foreground peer-disabled:opacity-50" />
      ) : (
        <Check aria-hidden="true" strokeWidth={3} className="pointer-events-none absolute size-3 text-foreground opacity-0 peer-checked:opacity-100" />
      )}
    </span>
  )
}
