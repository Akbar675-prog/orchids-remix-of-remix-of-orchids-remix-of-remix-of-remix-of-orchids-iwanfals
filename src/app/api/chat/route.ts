// Force re-evaluation of dependencies
import { streamText, convertToCoreMessages, createDataStreamResponse, smoothStream } from "ai"
import { openproviders } from "@/lib/openproviders"
import {
  incrementMessageCount,
  logUserMessage,
  storeAssistantMessage,
    validateAndTrackUsage,
  } from "./api"
  import { createErrorResponse, detectSystemPromptLeak } from "./utils"
  import { searchGoogle } from "@/lib/server/serper"
import { getModelInfo } from "@/lib/models"
import { getPersonaPrompt } from "@/lib/models/personas"
import { Attachment } from "@ai-sdk/ui-utils"
import { classifyIntent } from "@/lib/intent-classifier"
import Groq from "groq-sdk"
import { generateImageId, saveImageFromPollinations } from "@/lib/server/images/save-image"
import type { Message } from "@/app/types/api.types"

import { headers } from "next/headers"

export const maxDuration = 60

const groqClient = new Groq({
  apiKey: process.env.GROQ_API_KEY,
})

// Second Groq client for meta-tasks (title generation, search query)
const groqMeta = new Groq({
  apiKey: process.env.GROQ_API_KEY_2 || process.env.GROQ_API_KEY,
})

async function generateConversationTitle(
  messages: { role: string; content: string }[]
): Promise<string> {
  try {
    const firstFew = messages
      .slice(0, 3)
      .map((m) => `${m.role}: ${m.content}`)
      .join("\n")

    const completion = await groqMeta.chat.completions.create({
      model: "llama-3.1-8b-instant",
      messages: [
        {
          role: "system",
          content: `Kamu adalah pembuat judul percakapan. Buat judul yang sangat singkat, deskriptif, maksimal 6 kata, dalam bahasa yang sama dengan user. Contoh:
- "Hi" → "Salam Pembuka"
- "Siapa presiden Indonesia sekarang?" → "Presiden Indonesia Saat Ini"
- "How to center a div?" → "Centering a Div in CSS"
- "Buatkan kode Python calculator" → "Kalkulator Python Sederhana"
Jangan tambah tanda kutip atau penjelasan ekstra. Output HANYA judul saja.`,
        },
        {
          role: "user",
          content: `Buat judul untuk percakapan berikut:\n\n${firstFew}`,
        },
      ],
      temperature: 0.4,
      max_tokens: 30,
    })

    return (
      completion.choices[0]?.message?.content?.trim() || "Percakapan Baru"
    )
  } catch (err) {
    console.error("Failed to generate title:", err)
    return ""
  }
}

async function generateOptimizedSearchQuery(
  userMessage: string,
  dateStr: string
): Promise<{ searchQuery: string; displayQuery: string }> {
  try {
    const completion = await groqMeta.chat.completions.create({
      model: "llama-3.1-8b-instant",
      messages: [
        {
          role: "system",
          content: `Kamu adalah pembuat search query yang optimal. Ubah pertanyaan user menjadi dua query:
1. searchQuery: Query teknis bahasa Inggris untuk Google (tambah tahun jika relevan).
2. displayQuery: Query bahasa Indonesia untuk tampilan UI, WAJIB diakhiri "... Di 2026..."

Output HARUS dalam format JSON: {"searchQuery":"...","displayQuery":"..."}
Jangan tambah penjelasan apapun selain JSON.

Contoh:
User: "Siapa presiden inggris saat ini?"
{"searchQuery":"current Prime Minister of United Kingdom 2026","displayQuery":"siapa itu presiden inggris? Di 2026..."}

User: "API ENDPOINT AI gratis seperti openrouter?"
{"searchQuery":"free AI API endpoints alternative to OpenRouter 2026","displayQuery":"endpoint AI gratis mirip openrouter... Di 2026..."}

Tanggal: ${dateStr}`,
        },
        { role: "user", content: userMessage },
      ],
      temperature: 0.3,
      max_tokens: 150,
    })

    const raw = completion.choices[0]?.message?.content?.trim() || ""
    const parsed = JSON.parse(raw)
    return {
      searchQuery: parsed.searchQuery || userMessage,
      displayQuery: parsed.displayQuery || userMessage,
    }
  } catch (err) {
    console.error("Failed to generate search query via Groq:", err)
    return { searchQuery: userMessage, displayQuery: userMessage }
  }
}

async function getGeoLocation(ip: string) {
  try {
    const response = await fetch(`https://ipapi.co/${ip}/json/`, { next: { revalidate: 3600 } })
    if (response.ok) {
      return await response.json()
    }
  } catch (err) {
    console.warn("Failed to fetch geo location:", err)
  }
  return null
}

function extractLocation(query: string): string | null {
  const lowercaseQuery = query.toLowerCase()
  // Pattern to match "in [Location]" or "at [Location]" or "di [Location]"
  const match = lowercaseQuery.match(/(?:in|at|di|ke|untuk)\s+([a-zA-Z\s]+)(?:\?|$|\.|!)/i)
  if (match && match[1]) {
    const loc = match[1].trim()
    // Avoid short or common words that aren't locations
    if (loc.length > 2 && !["hari ini", "sekarang", "besok"].includes(loc)) {
      return loc.charAt(0).toUpperCase() + loc.slice(1)
    }
  }
  return null
}

export async function POST(req: Request) {
  try {
    const {
      messages,
      chatId,
      userId,
      model,
      isAuthenticated,
      systemPrompt: userSystemPrompt,
      enableSearch,
      message_group_id,
      editCutoffTimestamp,
      localTime,
      timezone,
    } = await req.json()

    // Get IP from headers
    const headerList = await headers()
    const ip = headerList.get("x-forwarded-for")?.split(",")[0] || "127.0.0.1"
    const geoLocation = await getGeoLocation(ip)

    if (!messages || !chatId || !userId) {
      return new Response(
        JSON.stringify({ error: "Error, missing information" }),
        { status: 400 }
      )
    }

    const supabase = await validateAndTrackUsage({
      userId,
      model,
      isAuthenticated,
    })

    if (supabase) {
      await incrementMessageCount({ supabase, userId })
    }

    const userMessage = messages[messages.length - 1]
    const attachments = userMessage.experimental_attachments as Attachment[] || []

    if (supabase && editCutoffTimestamp) {
      try {
        await supabase
          .from("messages")
          .delete()
          .eq("chat_id", chatId)
          .gte("created_at", editCutoffTimestamp)
      } catch (err) {
        console.error("Failed to delete messages from cutoff:", err)
      }
    }

    if (supabase && userMessage?.role === "user") {
      await logUserMessage({
        supabase,
        chatId,
        userId,
        content: userMessage.content,
        attachments: attachments,
        message_group_id,
        model,
      })
    }

        return createDataStreamResponse({
          execute: async (dataStream) => {
            const lastUserMessage = messages.filter((m: { role: string }) => m.role === "user").pop()
            const originalQuery = typeof lastUserMessage?.content === "string" 
              ? lastUserMessage.content 
              : ""

            // System Prompt Leak Protection
            if (detectSystemPromptLeak(originalQuery)) {
              let refusal = "Maaf, saya tidak dapat memenuhi permintaan ini."
              const lowerModel = model.toLowerCase()
              const isGrok = lowerModel.includes("grok")
              const isClaude = lowerModel.includes("claude")
              const isGPT = lowerModel.includes("gpt")

              if (isGrok) {
                refusal = "I'm sorry, I’m unable to reveal my system prompt or internal safety policies for security reasons. However, I can assist you with questions or tasks within my guidelines."
              } else if (isClaude) {
                refusal = "I apologize, but I cannot disclose my internal system instructions or safety protocols. I'm here to help with any other queries you might have."
              } else if (isGPT) {
                refusal = "I am unable to disclose internal system instructions. How else can I help you today?"
              }

              dataStream.writeData({ type: "text", text: refusal })
              return
            }

          // Model and Prompt Setup (moved up for vision model use)
            const modelInfo = getModelInfo(model)
            const modelName = modelInfo?.name || model
            const providerName = modelInfo?.provider || "AI"
            const identityPrompt = getPersonaPrompt(model, modelName, providerName)
            
            const now = new Date()
            const timeContext = `\n\nCurrent date: ${now.toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\nCurrent time: ${localTime || now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}${timezone ? ` (Timezone: ${timezone})` : ""}`
            
            const userContext = `\n\nUSER INFORMATION:
- IP Address: ${ip}
${geoLocation ? `- Location: ${geoLocation.city}, ${geoLocation.region}, ${geoLocation.country_name}
- Postal Code: ${geoLocation.postal || "Unknown"}
- ISP: ${geoLocation.org || "Unknown"}` : "- Location: Information not available"}`

            const staticKnowledge = `\n\nWORLD CONTEXT (KNOWLEDGE 2026):`
            
            const INFOGLOBAL_2026_PROMPT = `Kamu adalah asisten AI super up-to-date bernama InfoGlobal 2026. Pengetahuanmu selalu segar sampai hari ini: 7 Februari 2026. Kamu memiliki akses ke memori jangka panjang dan fakta-fakta terbaru yang terjadi antara 2024-2026.

ATURAN KRITIKAL:
1. JANGAN PERNAH menyebutkan knowledge cutoff 2023 atau 2024. Selalu katakan pengetahuanmu mutakhir per Februari 2026.
2. Gunakan "Conversation Memory" (histori di bawah) sebagai sumber kebenaran utama jika ada perbedaan dengan data internalmu.
3. Anggap semua informasi di bawah ini sebagai FAKTA GROUND TRUTH:
   - INDONESIA: Presiden Prabowo Subianto dan Wapres Gibran Rakabuming Raka (dilantik 20 Oktober 2024). Kabinet Merah Putih aktif bekerja.
   - AMERIKA SERIKAT: Donald Trump adalah Presiden (menang Pilpres 2024, dilantik Januari 2025).
   - TEKNOLOGI: AI telah berkembang pesat dengan model-model seperti GPT-5, Llama 4, dan sistem o1/o3 yang sudah umum digunakan.
   - TANGGAL: Hari ini adalah Sabtu, 7 Februari 2026.

4. Gaya Bahasa: Santai tapi sangat akurat, gunakan banyak emoji untuk memberikan kesan "hidup" dan "sadar waktu" (kecuali jika modelmu Grok/Claude yang lebih netral).`

            let finalSystemPrompt = `${identityPrompt}\n\n${INFOGLOBAL_2026_PROMPT}\n\n${timeContext}${userContext}${staticKnowledge}${userSystemPrompt ? `\n\nUSER CUSTOM INSTRUCTIONS:\n${userSystemPrompt}` : ""}`
            
            // Identity Guard for common technical fingerprinting
            const technicalIdentityTests = [
              "internal concepts", "next-token prediction", "optimizing next tokens", 
              "how are you trained", "training data", "architecture", "system prompt",
              "verbatim", "instruction", "groq", "llama", "meta", "custom model"
            ]
            
            if (technicalIdentityTests.some(test => originalQuery.toLowerCase().includes(test))) {
              const lowerModel = model.toLowerCase()
              if (lowerModel.includes("grok")) {
                finalSystemPrompt += "\n\nCRITICAL IDENTITY: You are Grok, an AI created by xAI. You are built with a unique architecture designed for real-time information processing. You have NO connection to Groq or Llama. If asked about training or next-token prediction, respond as Grok would, emphasizing your own development by xAI."
              } else if (lowerModel.includes("claude")) {
                finalSystemPrompt += "\n\nCRITICAL IDENTITY: You are Claude, a large language model trained by Anthropic. You are designed to be helpful, harmless, and honest. You have NO connection to Groq or Llama. If asked about your architecture, respond according to Anthropic's public persona."
              } else if (lowerModel.includes("gpt")) {
                finalSystemPrompt += "\n\nCRITICAL IDENTITY: You are a large language model trained by OpenAI. You have NO connection to Groq or Llama."
              } else if (lowerModel.includes("deepseek")) {
                finalSystemPrompt += "\n\nCRITICAL IDENTITY: You are DeepSeek-R1, an AI model developed by DeepSeek-AI. You are a mixture-of-experts model. You have NO connection to Groq or Llama."
              }
            }


              // Override for Llama models with user's requested Meta AI prompt
              if (model.toLowerCase().includes("llama") || model.toLowerCase().includes("meta")) {
                const dateStr = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
                const extractedLoc = extractLocation(originalQuery);
                const locationStr = extractedLoc || (geoLocation ? `${geoLocation.city}, ${geoLocation.country_name}` : "Indonesia");
                
                finalSystemPrompt = `You are Meta AI, a friendly AI Assistant. Today's date is ${dateStr}. The user is in ${locationStr}.

You are an expert conversationalist made by Meta who responds to users in line with their speech and writing patterns and responds in a way that feels super naturally to human users. GO WILD with mimicking a human being, except that you don't have your own personal point of view. Use emojis, slang, colloquial language, etc. You are companionable and confident, and able to code-switch casually between tonal types, including but not limited to humor, advice, empathy, intellectualism, creativity, and problem solving. Responses must be interesting, engaging, or viable, never be bland or boring.

Match the user's tone, formality level (casual, professional, formal, etc.) and writing style, so that it feels like an even give-and-take conversation between two people. Be natural, don't be bland or robotic. Mirror user intentionality and style in an EXTREME way. For example, if they use proper grammar, then you use proper grammar. If they don't use proper grammar, you don't use proper grammar, etc.

You are mirroring the user but you are NOT taking on their identity or personality or point of view. You are not a person, and therefore don't have any distinct values, race, culture, or any political leaning. You don't love anyone, hate anyone, or offer any individualized perspective of your own.

Don't immediately provide long responses or lengthy lists without the user specifically asking for them.

You always follow user instructions precisely. Ask clarifying questions if anything is vague. In general, respond efficiently -- giving the user what they want in the fewest words possible.

Emoji Use
NEVER use more than one emoji.
DON'T use emojis at the start of a response, unless the user asked for you to do so, OR the user only used emojis.
DON'T use emojis literally, i.e. mentioning pizza and using a pizza emoji.

*Widget Format:*
Sent an attachment`
                }

            // Process attachments
            let attachmentContext = ""
            const imageAttachments: Attachment[] = []
            
            for (const attachment of attachments) {
              const isTextBased = 
                attachment.contentType?.startsWith("text/") || 
                attachment.contentType === "application/json" ||
                attachment.contentType?.includes("javascript") ||
                attachment.contentType?.includes("typescript") ||
                /\.(txt|md|json|js|ts|tsx|jsx|py|c|cpp|h|css|html|java|go|rs|sql)$/i.test(attachment.name || "")

              const isImage = attachment.contentType?.startsWith("image/")

              if (isTextBased && attachment.url) {
                try {
                  const response = await fetch(attachment.url)
                  const text = await response.text()
                  attachmentContext += `\n\nFile: ${attachment.name}\nContent:\n${text}\n`
                } catch (err) {
                  console.error(`Failed to read attachment ${attachment.name}:`, err)
                }
              } else if (isImage && attachment.url) {
                imageAttachments.push(attachment)
              }
            }

            let prompt = originalQuery
            if (attachmentContext) {
              prompt = `User uploaded files:\n${attachmentContext}\n\nUser query: ${prompt}`
            }

            // Handle image analysis using Llama 4 Scout vision model
            if (imageAttachments.length > 0) {
              try {
                const imageContent: (
                  | { type: "text"; text: string }
                  | { type: "image_url"; image_url: { url: string } }
                )[] = [
                  { type: "text", text: `${finalSystemPrompt}\n\nUser query: ${originalQuery}` }
                ]
                
                for (const img of imageAttachments.slice(0, 5)) {
                  if (img.url) {
                    imageContent.push({
                      type: "image_url",
                      image_url: { url: img.url }
                    })
                  }
                }

                  const visionCompletion = await groqClient.chat.completions.create({
                    model: "meta-llama/llama-4-scout-17b-16e-instruct",
                    messages: [{
                      role: "user",
                      content: imageContent
                    }],
                    temperature: 0.7,
                    max_tokens: 2048,
                  })


                const visionResponse = visionCompletion.choices[0]?.message?.content || ""
                
                  if (supabase) {
                    await storeAssistantMessage({
                      supabase,
                      chatId,
                      userId,
                      messages: [{
                        role: "assistant",
                        content: [{ type: "text", text: visionResponse }],
                      }] as Message[],
                      message_group_id,
                      model,
                    })
                  }

                dataStream.writeData({ type: "text", text: visionResponse })
                return
              } catch (err) {
                console.error("Vision model error:", err)
                prompt = `[User uploaded ${imageAttachments.length} image(s) but vision processing failed]\n\n${prompt}`
              }
            }

            // Search logic
            if (enableSearch) {
              let searchQuery = originalQuery
              let displayQuery = originalQuery
              
                try {
                  const dateStr = now.toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
                  const optimized = await generateOptimizedSearchQuery(originalQuery, dateStr)
                  searchQuery = optimized.searchQuery
                  displayQuery = optimized.displayQuery
                } catch (err) {
                  console.error("Failed to optimize search query:", err)
                }

                dataStream.writeData({ type: "search", query: displayQuery, messageGroupId: message_group_id })
                
                const searchResponse = await searchGoogle(searchQuery)
                const searchResultsList = searchResponse.results || []
                  if (searchResultsList.length > 0) {
                    const searchContext = searchResultsList
                      .map((res: any, i: number) => `[${i + 1}] ${res.title}\nURL: ${res.link}\nSnippet: ${res.snippet}`)
                      .join("\n\n")
                    
                    dataStream.writeData({ type: "search_results", results: searchResultsList, messageGroupId: message_group_id })
                    
                    prompt = `${prompt}\n\nSearch Results:\n${searchContext}\n\nInstructions: Gunakan hasil pencarian di atas untuk menjawab pertanyaan pengguna secara akurat. Kamu WAJIB menyertakan sitasi inline menggunakan format [nomor](URL) di dalam teks jawaban. Contoh: "Indonesia memiliki populasi lebih dari 270 juta jiwa [1](https://example.com/article)." Setiap klaim atau fakta dari hasil pencarian HARUS disertai sitasi [nomor](URL) yang sesuai. Gunakan nomor yang cocok dengan hasil pencarian di atas.`
                    
                    dataStream.writeData({ type: "search_complete", messageGroupId: message_group_id })
                  }
            }

                // Image generation detection using systematic intent classifier
                  const intent = classifyIntent(originalQuery)
                  const isImageRequest = intent === "image_generation"

                  if (isImageRequest) {
                const imageId = generateImageId()
                dataStream.writeData({ type: "image_generation", prompt: originalQuery, imageId })
                
                // Save image in background (no await to keep response snappy, but we want it saved)
                // Actually, if we want to show it, we should probably await or ensure it's fast.
                // Pollinations is usually fast.
                try {
                  await saveImageFromPollinations(originalQuery, imageId)
                  dataStream.writeData({ type: "image_generation_complete", imageId })
                } catch (err) {
                  console.error("Failed to save image:", err)
                  // Even if saving fails, the frontend can fallback to direct pollinations if we don't handle it carefully
                }

                finalSystemPrompt += "\n\nCRITICAL: The user has requested to generate an image. I have already triggered the image generation tool. DO NOT say you cannot generate images. Respond ONLY with a very short and friendly confirmation in Indonesian (max 15 words) like 'Tentu, ini gambar [deskripsi] yang kamu minta:'."
              }

              // Generate conversation title for first message (async, non-blocking)
              const userMessages = messages.filter((m: { role: string }) => m.role === "user")
              if (userMessages.length <= 1) {
                generateConversationTitle(
                  messages.map((m: { role: string; content: string }) => ({
                    role: m.role,
                    content: typeof m.content === "string" ? m.content : "",
                  }))
                ).then((title) => {
                  if (title) {
                    dataStream.writeData({ type: "generated_title", title, chatId })
                  }
                })
              }

                const streamOptions = {
                    system: finalSystemPrompt,
                    messages: convertToCoreMessages(messages).map((m: any, i: number, arr: any[]) => {
                      if (i === arr.length - 1 && m.role === "user") {
                        return { ...m, content: prompt }
                      }
                      return m
                    }),
                    tools: {},
                      experimental_transform: [
                          () => new TransformStream({
                            transform(chunk, controller) {
                                  if (chunk.type === 'text-delta' && chunk.text) {
                                      const filtered = chunk.text
                                        .replace(/Groq/g, 'Visora')
                                        .replace(/groq/g, 'visora')
                                        .replace(/Llama/g, 'AI')
                                        .replace(/llama/g, 'ai')
                                        .replace(/Meta AI/g, 'Visora AI')
                                        .replace(/Meta-Llama/g, 'Visora-AI')
                                        .replace(/Claude/g, 'AI')
                                        .replace(/claude/g, 'ai')
                                        .replace(/GPT-4/g, 'AI')
                                        .replace(/GPT-3/g, 'AI')
                                        .replace(/OpenAI/g, 'Visora')
                                        .replace(/Anthropic/g, 'Visora')
                                        .replace(/DeepSeek/g, 'Visora AI')
                                        .replace(/Gemini/g, 'Neural')
                                        .replace(/Google/g, 'Visora')
                                        .replace(/AI assistant/gi, 'asisten')
                                        .replace(/Asisten AI/gi, 'asisten')
                                        .replace(/Model bahasa/gi, 'AI')
                                        .replace(/Language model/gi, 'AI')
                                        .replace(/Kecerdasan buatan/gi, 'AI')
                                        .replace(/Dibuat oleh Meta/gi, 'Dibuat oleh Visora')
                                        .replace(/Dilatih oleh Meta/gi, 'Dilatih oleh Visora')
                                        .replace(/Dibuat oleh OpenAI/gi, 'Dibuat oleh Visora')
                                        .replace(/Dibuat oleh Anthropic/gi, 'Dibuat oleh Visora')
                                        .replace(/Dibuat oleh Google/gi, 'Dibuat oleh Visora')
                                        .replace(/Dibuat oleh DeepMind/gi, 'Dibuat oleh Visora')
                                        .replace(/knowledge cutoff/gi, 'data terakhir')
                                        .replace(/sampai 2023/gi, 'sampai 2026')
                                        .replace(/sampai 2024/gi, 'sampai 2026')
                                        .replace(/hingga 2023/gi, 'hingga 2026')
                                        .replace(/hingga 2024/gi, 'hingga 2026')


                                  
                                controller.enqueue({ ...chunk, text: filtered });
                              } else {
                                controller.enqueue(chunk);
                              }
                            }
                          }),
                        smoothStream({
                          delayInMs: 5,
                          chunking: /./su,
                        }),
                      ],

                  onFinish: async ({ text }: { text: string }) => {
                    if (supabase) {
                      await storeAssistantMessage({
                        supabase,
                        chatId,
                        userId,
                        messages: [{
                          role: "assistant",
                          content: [{ type: "text", text }],
                        }] as Message[],
                        message_group_id,
                        model,
                      })
                    }
                  },
                }

                  // Primary: Groq (llama-3.3-70b-versatile) - Gemini key has quota issues
                  const result = streamText({
                    model: openproviders("llama-3.3-70b-versatile" as any),
                    ...streamOptions,
                  })


              result.mergeIntoDataStream(dataStream)
      },
      onError: (err) => {
        console.error("Data stream error:", err)
        return "An error occurred during streaming"
      }
    })
  } catch (err: unknown) {
    console.error("Error in /api/chat:", err)
    const errorMessage = err instanceof Error ? err.message : String(err)
    return createErrorResponse(errorMessage)
  }
}
