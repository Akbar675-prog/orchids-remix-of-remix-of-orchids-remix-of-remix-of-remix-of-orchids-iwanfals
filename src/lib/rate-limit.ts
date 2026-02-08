import { SupabaseClientType } from "@/app/types/api.types";
import { MODEL_COOLDOWNS } from "./rate-limit-config";

const DEFAULT_COOLDOWN_SECONDS = MODEL_COOLDOWNS.default ?? 60;

/**
 * Checks if the user is allowed to make a request to the specified model
 * based on per-model cooldown periods.
 *
 * @param supabase - Authenticated Supabase client
 * @param userId - The ID of the user making the request
 * @param model - The model identifier (e.g., "gpt-4o", "claude-3.5-sonnet")
 * @returns Object indicating whether the request is allowed, and retry information if not
 */
export async function checkRateLimit(
  supabase: SupabaseClientType,
  userId: string,
  model: string
): Promise<{
  allowed: boolean;
  retryAfter?: number;
  message?: string;
  details?: string;
}> {
  const modelKey = model.toLowerCase().trim();
  const cooldownSeconds = MODEL_COOLDOWNS[modelKey] ?? DEFAULT_COOLDOWN_SECONDS;

  // Fetch the most recent user message and API usage log for this model
  const [messageResult, logResult] = await Promise.all([
    supabase
      .from("messages")
      .select("created_at")
      .eq("user_id", userId)
      .ilike("model", `%${modelKey}%`)
      .eq("role", "user")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),

    supabase
      .from("api_usage_logs")
      .select("created_at")
      .eq("user_id", userId)
      .ilike("model", `%${modelKey}%`)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const lastMessageTime = messageResult.data?.created_at
    ? new Date(messageResult.data.created_at).getTime()
    : 0;

  const lastLogTime = logResult.data?.created_at
    ? new Date(logResult.data.created_at).getTime()
    : 0;

  const lastRequestTimestamp = Math.max(lastMessageTime, lastLogTime);

  // No previous request found → allowed
  if (lastRequestTimestamp === 0) {
    return { allowed: true };
  }

  const now = Date.now();
  const secondsElapsed = (now - lastRequestTimestamp) / 1000;

  if (secondsElapsed < cooldownSeconds) {
    const retryAfterSeconds = Math.ceil(cooldownSeconds - secondsElapsed);

    return {
      allowed: false,
      retryAfter: retryAfterSeconds,
      message: "Rate limit exceeded. Please try again later.",
      details: `Request frequency exceeded. Maximum 1 request every ${cooldownSeconds} seconds. Try again in ${retryAfterSeconds} seconds.`,
    };
  }

  return { allowed: true };
}
