"use client"

export function Loader() {
  return (
    <div className="flex h-10 items-center justify-center py-2" aria-label="Loading">
      <div className="size-1.5 rounded-full bg-black animate-[pulse-dot_1.6s_cubic-bezier(0.4,0,0.6,1)_infinite]" />
    </div>
  )
}
