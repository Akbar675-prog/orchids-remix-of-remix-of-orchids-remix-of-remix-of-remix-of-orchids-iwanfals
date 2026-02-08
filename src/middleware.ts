import { updateSession } from "@/utils/supabase/middleware"
import { NextResponse, type NextRequest } from "next/server"
import { getGenApiLandingHtml } from "@/lib/genapi-landing"

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, PATCH",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-vs-api-key, x-api-key, Accept",
  "Access-Control-Max-Age": "86400",
}

export async function middleware(request: NextRequest) {
  const hostname = request.nextUrl.hostname
  const pathname = request.nextUrl.pathname

  // CORS: handle preflight OPTIONS for /api/* and /v1/*
  if ((pathname.startsWith("/api") || pathname.startsWith("/v1")) && request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: corsHeaders })
  }

  if (hostname === "genapi.visora.my.id" && !pathname.startsWith("/api") && !pathname.startsWith("/v1")) {
    const rayId = request.headers.get("cf-ray") || undefined
    const ip = (request as any).ip || request.headers.get("x-forwarded-for")?.split(",")[0] || undefined
    
    return new NextResponse(getGenApiLandingHtml(rayId, ip), {
      headers: { "Content-Type": "text/html" },
    })
  }

  // For /api/* and /v1/* routes, attach CORS headers and skip session update
  if (pathname.startsWith("/api") || pathname.startsWith("/v1")) {
    const response = NextResponse.next()
    for (const [key, value] of Object.entries(corsHeaders)) {
      response.headers.set(key, value)
    }
    return response
  }

  const response = await updateSession(request)

  const isDev = process.env.NODE_ENV === "development"
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseDomain = supabaseUrl ? new URL(supabaseUrl).origin : ""

  response.headers.set(
    "Content-Security-Policy",
    isDev
      ? `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://assets.onedollarstats.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: blob:; connect-src 'self' wss: https://api.openai.com https://api.mistral.ai https://api.supabase.com ${supabaseDomain} https://api.github.com https://collector.onedollarstats.com; frame-src 'self';`
      : `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://analytics.umami.is https://vercel.live https://assets.onedollarstats.com; frame-src 'self' https://vercel.live; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: blob:; connect-src 'self' wss: https://api.openai.com https://api.mistral.ai https://api.supabase.com ${supabaseDomain} https://api-gateway.umami.dev https://api.github.com https://collector.onedollarstats.com;`
  )

  return response
}

export const config = {
  matcher: [
    "/api/:path*",
    "/v1/:path*",
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
}
