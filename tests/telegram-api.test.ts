import { describe, expect, it, vi } from "vitest";
import { TelegramApi, TelegramApiError } from "../src/telegram-api";
import type { Env } from "../src/telegram-types";

const env: Env = {
  BOT_TOKEN: "test-token",
  BOT_USERNAME: "test_bot",
  WEBHOOK_SECRET: "test-secret",
  SESSIONS: {} as DurableObjectNamespace
};

describe("TelegramApi", () => {
  it("calls the fetch implementation", async () => {
    const fetchImpl = vi.fn((): Promise<Response> => {
      return Promise.resolve(new Response(JSON.stringify({
        ok: true,
        result: "ok"
      }), { status: 200 }));
    });

    const api = new TelegramApi(env, fetchImpl, 100);
    await expect(api.call("test", {})).resolves.toBe("ok");
  });

  it("retries 429 responses using retry_after", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: false,
        error_code: 429,
        description: "Too Many Requests",
        parameters: { retry_after: 1 }
      }), { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        result: true
      }), { status: 200 }));

    const api = new TelegramApi(env, fetchImpl, 100);
    await expect(api.call("test", {})).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not retry a non-retryable Telegram error", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        ok: false,
        error_code: 400,
        description: "Bad Request"
      }), { status: 400 })
    );

    const api = new TelegramApi(env, fetchImpl, 100);
    await expect(api.call("test", {})).rejects.toBeInstanceOf(
      TelegramApiError
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries network failures", async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        result: "ok"
      }), { status: 200 }));

    const api = new TelegramApi(env, fetchImpl, 100);
    await expect(api.call("test", {})).resolves.toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries timed-out requests", async () => {
    const fetchImpl = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        result: "ok"
      }), { status: 200 }));

    const api = new TelegramApi(env, fetchImpl, 10);
    await expect(api.call("test", {})).resolves.toBe("ok");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("uploads JSON history as a multipart document", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        ok: true,
        result: true
      }), { status: 200 })
    );

    const api = new TelegramApi(env, fetchImpl, 100);
    await api.sendDocument(123, "history.json", "{\"packs\":[]}");

    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    const form = init.body as FormData;
    expect(form.get("chat_id")).toBe("123");
    expect(form.get("document")).toBeInstanceOf(Blob);
  });
});
