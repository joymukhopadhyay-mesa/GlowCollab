// Safety net: tests must never call Gemini/OpenRouter or Resend for real.
import { vi } from "vitest";

vi.stubGlobal(
  "fetch",
  vi.fn(async () => {
    throw new Error("network disabled in tests");
  }),
);

vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async () => {
        throw new Error("real Resend must not be called in tests");
      },
    };
    domains = {
      list: async () => {
        throw new Error("real Resend must not be called in tests");
      },
    };
  },
}));
