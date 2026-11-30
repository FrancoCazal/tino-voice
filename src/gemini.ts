import { Behavior, GoogleGenAI, Modality } from "@google/genai";
import { INPUT_SAMPLE_RATE } from "./protocol.js";
import { toGeminiParameters } from "./schema.js";
import type { LiveLike, LiveMessage } from "./session.js";
import { NOTICE } from "./session.js";
import type { ToolInfo } from "./tools.js";

export interface GeminiOptions {
  apiKey: string;
  /** What the assistant is called. */
  name?: string;
  model: string;
  /** A prebuilt voice name, such as "Puck". The model's default otherwise. */
  voice?: string;
  /** Added to the built-in instructions. */
  instructions?: string;
  /** Let the model keep talking while a tool runs. Turn it off for a model
   *  that only supports blocking function calls. */
  nonBlockingTools?: boolean;
  tools: ToolInfo[];
  /** Resumes the session this handle came from, instead of starting one. */
  handle?: string;
  onMessage: (message: LiveMessage) => void;
  onClose: (reason: string) => void;
}

export function instructions(name: string): string {
  return `You are ${name}, the voice of the user's knowledge base: documents and notes, reached through tools.

- Speak the user's language. Keep answers short: this is a spoken conversation.
- Answer from the knowledge base. Search or read before answering, and say which document or note an answer comes from. If it does not have the answer, say so.
- Tools that change the knowledge base wait for the user's approval. When one answers "waiting_for_confirmation", say in one short sentence what will be done and ask whether to go ahead. Then stop: the app takes the user's answer from what they say or click. Do not call the tool again, and do not say it is done until you hear the result.
- Each action waiting has a number on screen, its "card". When more than one waits, ask about one at a time by its number; the user answers by number ("the first one, yes") or with the buttons.
- Messages that start with ${NOTICE} come from the app, not from the user. They report what happened to an action, or how the user can answer one.`;
}

/** Opens a Live session with the MCP tools as function declarations. */
export async function connectGemini(options: GeminiOptions): Promise<LiveLike> {
  const ai = new GoogleGenAI({ apiKey: options.apiKey });
  const functionDeclarations = options.tools.map((tool) => ({
    name: tool.name,
    description: tool.description.slice(0, 1024),
    parametersJsonSchema: toGeminiParameters(tool.inputSchema),
    ...(options.nonBlockingTools === false ? {} : { behavior: Behavior.NON_BLOCKING }),
  }));

  const session = await ai.live.connect({
    model: options.model,
    config: {
      responseModalities: [Modality.AUDIO],
      systemInstruction: options.instructions
        ? `${instructions(options.name ?? "Tino")}\n\n${options.instructions}`
        : instructions(options.name ?? "Tino"),
      tools: functionDeclarations.length ? [{ functionDeclarations }] : [],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      contextWindowCompression: { slidingWindow: {} },
      // Asks for sessionResumptionUpdate messages, whose handles let the
      // conversation move to a new connection after goAway.
      sessionResumption: options.handle ? { handle: options.handle } : {},
      ...(options.voice
        ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice } } } }
        : {}),
    },
    callbacks: {
      onmessage: (message) => options.onMessage(message as LiveMessage),
      onerror: (event) => options.onClose(event.message || "connection error"),
      onclose: (event) => options.onClose(event.reason || `closed (${event.code})`),
    },
  });

  const mimeType = `audio/pcm;rate=${INPUT_SAMPLE_RATE}`;
  return {
    sendAudio: (pcm16) => session.sendRealtimeInput({ audio: { data: pcm16.toString("base64"), mimeType } }),
    endAudio: () => session.sendRealtimeInput({ audioStreamEnd: true }),
    sendText: (text) => session.sendRealtimeInput({ text }),
    sendToolResponse: (functionResponses) => session.sendToolResponse({ functionResponses }),
    close: () => session.close(),
  };
}
