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
    public readonly retryAfter: number | null = null,
    public readonly causeCode: string | null = null
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

export class TelegramApi {
  constructor(
    private readonly env: Env,
    private readonly fetchImpl: FetchImplementation = (input, init) =>
      fetch(input, init),
    private readonly timeoutMs = 10_000
  ) {}

  async call<T>(
    method: string,
    data: Record<string, unknown>,
    attempts = 5
  ): Promise<T> {
    const url = `https://api.telegram.org/bot${this.env.BOT_TOKEN}/${method}`;
    let lastError: TelegramApiError | null = null;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const response = await withTimeout(
          this.fetchImpl(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data)
          }),
          this.timeoutMs
        );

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
          if (
            attempt < attempts - 1 &&
            (
              error.code === "TIMEOUT" ||
              error.code === "INVALID_RESPONSE"
            )
          ) {
            lastError = error;
            await delay(backoff(attempt));
            continue;
          }

          throw error;
        }

        lastError = new TelegramApiError(
          "NETWORK_ERROR",
          "Unable to reach Telegram",
          null,
          null,
          getCauseCode(error)
        );

        if (attempt < attempts - 1) {
          await delay(backoff(attempt));
          continue;
        }
      }
    }

    throw lastError ?? new TelegramApiError(
      "NETWORK_ERROR",
      "Unable to reach Telegram",
      null
    );
  }

  async callMultipart<T>(
    method: string,
    form: FormData,
    attempts = 3
  ): Promise<T> {
    const url = `https://api.telegram.org/bot${this.env.BOT_TOKEN}/${method}`;
    let lastError: TelegramApiError | null = null;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const response = await withTimeout(
          this.fetchImpl(url, {
            method: "POST",
            body: form
          }),
          this.timeoutMs
        );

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

        const error = new TelegramApiError(
          String(body.error_code ?? "TELEGRAM_ERROR"),
          body.description || "Telegram request failed",
          body.error_code ?? response.status,
          typeof body.parameters?.retry_after === "number"
            ? body.parameters.retry_after
            : null
        );

        if (
          attempt < attempts - 1 &&
          (error.status === 429 || (error.status ?? 0) >= 500)
        ) {
          lastError = error;
          await delay(error.retryAfter
            ? error.retryAfter * 1000
            : backoff(attempt));
          continue;
        }

        throw error;
      } catch (error) {
        if (error instanceof TelegramApiError) {
          if (
            attempt < attempts - 1 &&
            (error.code === "TIMEOUT" ||
              error.code === "INVALID_RESPONSE")
          ) {
            lastError = error;
            await delay(backoff(attempt));
            continue;
          }

          throw error;
        }

        lastError = new TelegramApiError(
          "NETWORK_ERROR",
          "Unable to reach Telegram"
        );

        if (attempt < attempts - 1) {
          await delay(backoff(attempt));
          continue;
        }
      }
    }

    throw lastError ?? new TelegramApiError(
      "NETWORK_ERROR",
      "Unable to reach Telegram"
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

  sendDocument(
    chatId: number,
    filename: string,
    content: string
  ): Promise<unknown> {
    const form = new FormData();
    form.set("chat_id", String(chatId));
    form.set(
      "document",
      new Blob([content], { type: "application/json" }),
      filename
    );

    return this.callMultipart("sendDocument", form);
  }

  sendSticker(chatId: number, sticker: string): Promise<unknown> {
    return this.call("sendSticker", {
      chat_id: chatId,
      sticker
    });
  }

  getChat(chatId: number): Promise<{
    id: number;
    username?: string;
    first_name?: string;
  }> {
    return this.call("getChat", { chat_id: chatId });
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

function getCauseCode(error: unknown): string | null {
  if (
    error instanceof Error &&
    error.cause &&
    typeof error.cause === "object" &&
    "code" in error.cause
  ) {
    return String(error.cause.code);
  }

  return null;
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new TelegramApiError(
            "TIMEOUT",
            "Telegram request timed out",
            null
          )),
          timeoutMs
        );
      })
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
