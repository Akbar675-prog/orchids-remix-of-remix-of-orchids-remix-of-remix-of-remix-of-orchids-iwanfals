import { createClient } from "@supabase/supabase-js"
import { NextResponse } from "next/server"

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params

  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(id)

    if (error || !data.user) {
      return new NextResponse(null, { status: 404 })
    }

    const metadata = data.user.user_metadata || {}
    const avatarUrl = metadata.avatar_url || metadata.picture

    if (!avatarUrl) {
      return new NextResponse(null, { status: 404 })
    }

    const response = await fetch(avatarUrl)

    if (!response.ok) {
      return new NextResponse(null, { status: 502 })
    }

    const imageBuffer = await response.arrayBuffer()
    const contentType = response.headers.get("content-type") || "image/jpeg"

    return new NextResponse(imageBuffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600, s-maxage=86400",
      },
    })
  } catch {
    return new NextResponse(null, { status: 500 })
  }
}
