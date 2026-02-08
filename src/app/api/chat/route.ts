// Force re-evaluation of dependencies
import { groq } from "@ai-sdk/groq"
import { streamText, convertToCoreMessages, createDataStreamResponse, smoothStream, generateObject } from "ai"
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
import { z } from "zod"

import { headers } from "next/headers"

export const maxDuration = 60

const groqClient = new Groq({
  apiKey: process.env.GROQ_API_KEY,
})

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
                  const { object: queries } = await generateObject({
                    model: groq("llama-3-8b-8192"),
                    schema: z.object({
                      searchQuery: z.string().describe("Query teknis bahasa Inggris untuk pencarian (optimized)"),
                      displayQuery: z.string().describe("Query bahasa Indonesia untuk tampilan UI (cantik, ada konteks 2026)"),
                    }),
                      prompt: `Tugas Anda adalah membuat query pencarian Google yang sangat profesional, cerdas, dan efektif berdasarkan pesan pengguna.

Anda harus menghasilkan dua jenis query:
1. searchQuery: Query teknis dalam bahasa Inggris untuk mendapatkan hasil global terbaik.
2. displayQuery: Query dalam bahasa Indonesia yang ramah pengguna untuk ditampilkan di UI (Mencari {displayQuery}...). 

ATURAN DISPLAY QUERY (SANGAT PENTING):
- ANDA WAJIB menambahkan kata "... Di 2026..." di bagian paling akhir setiap displayQuery, TANPA KECUALI.
- Buat query yang cantik dan sopan dalam Bahasa Indonesia.
- Jangan gunakan tanda kutip di awal dan akhir query.

Konteks Waktu Sekarang: ${now.toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}

Contoh:
Pesan: "Siapa presiden inggris saat ini?"
searchQuery: "current Prime Minister of United Kingdom 2026"
displayQuery: "siapa itu presiden inggris? Di 2026..."

  Pesan: "Saya mau API ENDPOINT AI gratis seperti openrouter, visora, ai studio google, bisa dicari?"
  searchQuery: "free AI API endpoints alternative to OpenRouter Visora Google AI Studio Gemini 2026"
  displayQuery: "endpoint AI gratis mirip openrouter, visora, dan ai studio gemini dari google... Di 2026..."

Pesan: ${originalQuery}`,
                  })
                
                searchQuery = queries.searchQuery
                displayQuery = queries.displayQuery
              } catch (err) {
                console.error("Failed to optimize search query:", err)
              }

                dataStream.writeData({ type: "search", query: displayQuery, messageGroupId: message_group_id })
                
                const searchResults = await searchGoogle(searchQuery)
                  if (searchResults.length > 0) {
                    const searchContext = searchResults
                      .map((res, i) => `[${i + 1}] ${res.title}\nSource: ${res.link}\nSnippet: ${res.snippet}`)
                      .join("\n\n")
                    
                    dataStream.writeData({ type: "search_results", results: searchResults, messageGroupId: message_group_id })
                    
                    prompt = `${prompt}\n\nSearch Results:\n${searchContext}\n\nInstructions: Gunakan hasil pencarian di atas untuk menjawab pertanyaan pengguna. Anda WAJIB menyertakan sumber (sitasi) menggunakan URL langsung tanpa kurung siku (contoh: https://example.com), bukan format [1] atau [https://...]. Berikan jawaban yang akurat berdasarkan sumber tersebut.`
                    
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

                let result;
                
                // Determine the best Groq model for the request
                const getGroqModel = (requestedModel: string) => {
                  const lowerModel = requestedModel.toLowerCase();
                  if (lowerModel.includes('gemini')) return null; // Don't use Groq for Gemini
                  if (lowerModel.includes('llama')) return "llama-3.3-70b-versatile";
                  if (lowerModel.includes('mixtral')) return "mixtral-8x7b-32768";
                  if (lowerModel.includes('gemma')) return "gemma2-9b-it";
                  if (lowerModel.includes('deepseek')) return "llama-3.3-70b-versatile";
                  if (lowerModel.includes('xvai')) return "llama-3.3-70b-versatile";
                  if (lowerModel.includes('grok')) return "llama-3.3-70b-versatile";
                  if (lowerModel.includes('claude')) return "llama-3.3-70b-versatile";
                  if (lowerModel.includes('gpt')) return "llama-3.3-70b-versatile";
                  return "llama-3.3-70b-versatile";
                };

                const groqModel = getGroqModel(model);

                try {
                  if (groqModel) {
                    // Primary: Force Groq API for most models
                    result = streamText({
                      model: openproviders(groqModel as any),
                      ...streamOptions,
                    })
                  } else {
                    // Use the requested model directly via openproviders (for Gemini, etc.)
                    // Special handling for Gemini 3 requested by user
                    let apiKey = undefined;
                    if (model.includes('gemini-3')) {
                      apiKey = "AIzaSyBWNCkGKv_aVJ3WkD1X_1SKsNiPsjD0kMc";
                    }

                    result = streamText({
                      model: openproviders(model as any, undefined, apiKey),
                      ...streamOptions,
                    })
                  }
                } catch (err) {
                  console.error(`Groq error for model ${groqModel}, trying fallback:`, err)
                  try {
                    // Fallback: Ensure stability with Llama 3.3 70B on Groq
                    result = streamText({
                      model: openproviders("llama-3.3-70b-versatile" as any),
                      ...streamOptions,
                    })
                  } catch (err2) {
                    console.error("Critical Groq failure, falling back to OpenRouter:", err2)
                    // Final safety fallback: OpenRouter Gemini 2.0 Flash
                    result = streamText({
                      model: openproviders("google/gemini-2.0-flash-exp:free" as any),
                      ...streamOptions,
                    })
                  }
                }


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
