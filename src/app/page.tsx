import { ChatContainer } from "@/app/components/chat/chat-container"
import { LayoutApp } from "@/app/components/layout/layout-app"
import { getGenApiLandingHtml } from "@/lib/genapi-landing"
import { headers } from "next/headers"

export const dynamic = "force-dynamic"

export default async function Home() {
  const headersList = await headers()
  const host = headersList.get("host") || ""
  
  // Hanya tampilkan landing page jika domain adalah genapi.visora.my.id
  if (host === "genapi.visora.my.id") {
    const rayId = headersList.get("cf-ray") || undefined
    const ip = headersList.get("x-forwarded-for")?.split(",")[0] || undefined
    const html = getGenApiLandingHtml(rayId, ip)
    
    return (
      <div dangerouslySetInnerHTML={{ __html: html }} />
    )
  }

  // Untuk domain lain (seperti chat.visora.my.id), tampilkan chat normal
  return (
    <LayoutApp>
      <ChatContainer />
    </LayoutApp>
  )
}
