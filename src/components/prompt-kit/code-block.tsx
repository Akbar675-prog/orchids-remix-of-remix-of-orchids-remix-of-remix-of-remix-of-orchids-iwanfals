"use client"

import { cn } from "@/lib/utils"
import { useTheme } from "next-themes"
import React, { useDeferredValue, useEffect, useRef, useState } from "react"
import { codeToHtml } from "shiki"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { useIsMobile } from "@/hooks/use-mobile"
import { ArrowsOutSimple } from "@phosphor-icons/react"

export type CodeBlockProps = {
  children?: React.ReactNode
  className?: string
} & React.HTMLProps<HTMLDivElement>

function CodeBlock({ children, className, ...props }: CodeBlockProps) {
  return (
    <div
      className={cn(
        "not-prose flex w-full flex-col overflow-clip border",
        "border-border bg-card text-card-foreground rounded-xl",
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export type CodeBlockCodeProps = {
  code: string
  language?: string
  theme?: string
  className?: string
} & React.HTMLProps<HTMLDivElement>

function CodeBlockCode({
  code,
  language = "tsx",
  className,
  ...props
}: CodeBlockCodeProps) {
  const { resolvedTheme: appTheme } = useTheme()
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null)
  const deferredCode = useDeferredValue(code)
  const lastHighlightedCode = useRef<string>("")
  const isHighlighting = useRef<boolean>(false)

  useEffect(() => {
    // Skip if code is same as last highlighted to avoid redundant work
    if (deferredCode === lastHighlightedCode.current || isHighlighting.current) return

    async function highlight() {
      isHighlighting.current = true
      try {
        const html = await codeToHtml(deferredCode, {
          lang: language,
          theme: appTheme === "dark" ? "vitesse-dark" : "vitesse-light",
        })
        setHighlightedHtml(html)
        lastHighlightedCode.current = deferredCode
      } catch (err) {
        console.error("Shiki error:", err)
      } finally {
        isHighlighting.current = false
      }
    }

    // Debounce the highlight slightly during streaming
    const timeout = setTimeout(highlight, 100)
    return () => clearTimeout(timeout)
  }, [deferredCode, language, appTheme])

  const classNames = cn(
    "w-full overflow-x-auto text-[13px] [&>pre]:px-4 [&>pre]:py-4",
    className
  )

  // Use plain text if we don't have highlighted HTML yet, OR if the code has changed 
  // but highlighting hasn't caught up yet (to keep UI responsive)
  const shouldShowPlain = !highlightedHtml || code !== lastHighlightedCode.current

  return shouldShowPlain ? (
    <div className={classNames} {...props}>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  ) : (
    <div
      className={classNames}
      dangerouslySetInnerHTML={{ __html: highlightedHtml }}
      {...props}
    />
  )
}

export type CodeBlockGroupProps = React.HTMLAttributes<HTMLDivElement>

function CodeBlockGroup({
  children,
  className,
  ...props
}: CodeBlockGroupProps) {
  return (
    <div
      className={cn("flex items-center justify-between", className)}
      {...props}
    >
      {children}
    </div>
  )
}

export function CodeBlockFullscreen({ code, language }: { code: string, language: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const isMobile = useIsMobile()

  return (
    <>
      <button
        onClick={() => setIsOpen(true)}
        className="hover:bg-accent/60 text-muted-foreground hover:text-foreground flex h-6 items-center gap-1.5 rounded px-2 text-xs font-medium transition-colors"
        title="Maximize Code"
      >
        <ArrowsOutSimple className="size-3.5" />
      </button>

      {isMobile ? (
        <Drawer open={isOpen} onOpenChange={setIsOpen}>
          <DrawerContent className="h-[85vh] p-0">
            <div className="mx-auto w-full h-full flex flex-col overflow-hidden">
              <DrawerHeader className="border-b px-4 py-3 bg-background shrink-0">
                <DrawerTitle className="font-mono text-sm uppercase text-center">{language}</DrawerTitle>
              </DrawerHeader>
              <div className="flex-1 overflow-auto p-4">
                <CodeBlockCode code={code} language={language} className="rounded-lg border h-full" />
              </div>
            </div>
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={isOpen} onOpenChange={setIsOpen}>
          <DialogContent className="max-w-5xl w-full h-[80vh] flex flex-col p-0 overflow-hidden">
            <DialogHeader className="px-6 py-4 border-b shrink-0 bg-background">
              <DialogTitle className="font-mono text-sm uppercase">{language}</DialogTitle>
            </DialogHeader>
            <div className="flex-1 overflow-auto p-6">
              <CodeBlockCode code={code} language={language} className="h-full rounded-xl border" />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

export { CodeBlockGroup, CodeBlockCode, CodeBlock }
