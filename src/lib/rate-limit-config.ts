export const MODEL_COOLDOWNS: Record<string, number> = {
  // Gemini
  "gemini-3-flash": 6,
  "gemini-3-pro": 12,

  // GPT
  "gpt-4o": 7,
  "gpt-5.2": 10,

  // Claude
  "claude-sonnet-3.5": 8,
  "claude-sonnet-4.5": 12,
  "claude-opus-4.5": 18,
  "claude-opus-4.6": 25,
  "claude-4.5-opus": 18, // Alias
  "claude-4.5-sonnet": 12, // Alias
  "claude-3.5-sonnet": 8, // Alias

  // DeepSeek
  "deepseek-r1": 6,

  // Grok
  "grok-2": 6,
  "grok-3": 10,
  "grok-4": 12,
  "grok-4-heavy": 30,

  // Others
  "xvai-q-4.5": 6,
  "search": 10,
  
  // Default cooldown for other models
  "default": 5
};
