import type {
  Env,
  InlineKeyboardMarkup,
  InputSticker,
  TelegramStickerSet
} from "./telegram-types";

interface TelegramResponse {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  parameters?: {
    retry_after?: number;
  };
}

type FetchImplementation = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export class TelegramApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number | null = null,
    public readonly retryAfter: number | null = null
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

export class TelegramApi {
  constructor(
    private readonly env: Env,
    private readonly fetchImpl: FetchImplementation = fetch,
    private readonly timeoutMs = 10_000
  ) {}

  async call<T>(
    method: string,
    data: Record<string, unknown>,
    attempts = 3
  ): Promise<T> {
    const url = `https://api.telegram.org/bot${this.env.BOT_TOKEN}/${method}`;
    let lastError: TelegramApiError | null = null;

    for (let attempt = 0; attempt < attempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        this.timeoutMs
      );

      try {
        const response = await this.fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
          signal: controller.signal
        });

        let body: TelegramResponse;
        try {
          body = await response.json() as TelegramResponse;
        } catch {
          throw new TelegramApiError(
            "INVALID_RESPONSE",
            "Telegram returned an invalid response",
            response.status
          );
        }

        if (body.ok) {
          return body.result as T;
        }

        const retryAfter =
          typeof body.parameters?.retry_after === "number"
            ? Math.min(Math.max(body.parameters.retry_after, 1), 30)
            : null;
        const error = new TelegramApiError(
          String(body.error_code ?? "TELEGRAM_ERROR"),
          body.description || "Telegram request failed",
          body.error_code ?? response.status,
          retryAfter
        );

        if (
          attempt < attempts - 1 &&
          (error.status === 429 || (error.status ?? 0) >= 500)
        ) {
          lastError = error;
          await delay(
            retryAfter
              ? retryAfter * 1000
              : backoff(attempt)
          );
          continue;
        }

        throw error;
      } catch (error) {
        if (error instanceof TelegramApiError) {
          throw error;
        }

        lastError = new TelegramApiError(
          "NETWORK_ERROR",
          "Unable to reach Telegram",
          null
        );

        if (attempt < attempts - 1) {
          await delay(backoff(attempt));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError ?? new TelegramApiError(
      "NETWORK_ERROR",
      "Unable to reach Telegram",
      null
    );
  }

  sendMessage(
    chatId: number,
    text: string,
    replyMarkup?: InlineKeyboardMarkup
  ): Promise<unknown> {
    return this.call("sendMessage", {
      chat_id: chatId,
      text,
      reply_markup: replyMarkup
    });
  }

  answerCallbackQuery(
    callbackQueryId: string,
    text?: string
  ): Promise<unknown> {
    return this.call("answerCallbackQuery", {
      callback_query_id: callbackQueryId,
      text
    });
  }

  getStickerSet(name: string): Promise<TelegramStickerSet> {
    return this.call("getStickerSet", { name });
  }

  createNewStickerSet(
    userId: number,
    name: string,
    title: string,
    stickers: InputSticker[]
  ): Promise<boolean> {
    return this.call("createNewStickerSet", {
      user_id: userId,
      name,
      title,
      stickers,
      sticker_type: "regular"
    });
  }

  addStickerToSet(
    userId: number,
    name: string,
    sticker: InputSticker
  ): Promise<boolean> {
    return this.call("addStickerToSet", {
      user_id: userId,
      name,
      sticker
    });
  }

  setMyCommands(commands: Array<{
    command: string;
    description: string;
  }>): Promise<boolean> {
    return this.call("setMyCommands", { commands });
  }
}

function backoff(attempt: number): number {
  return 250 * (2 ** attempt);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}
