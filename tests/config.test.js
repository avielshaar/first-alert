const { parseChannelIds, validateConfig } = require("../src/config");

describe("configuration validation", () => {
    test("combines alert and test channels while removing blanks and duplicates", () => {
        expect(parseChannelIds(" -1001, -1002, -1001 ", "-1002,, -1003 "))
            .toEqual(["-1001", "-1002", "-1003"]);
    });

    test("accepts a complete valid runtime configuration", () => {
        const env = {
            TELEGRAM_API_ID: "123456",
            TELEGRAM_API_HASH: "telegram-hash",
            ALERT_CHANNELS: "-1001,-1002",
            TEST_CHANNELS: "-1003",
            GEMINI_API_KEY: "gemini-key",
            WHATSAPP_GROUPS: "Exact Alert Group",
            WHATSAPP_INVITE_LINK: "https://chat.whatsapp.com/example",
        };
        expect(validateConfig(env)).toEqual([]);
    });

    test("reports all missing required settings rather than failing later in a client library", () => {
        expect(validateConfig({})).toEqual([
            "TELEGRAM_API_ID must be a positive integer.",
            "TELEGRAM_API_HASH is required.",
            "Configure at least one channel in ALERT_CHANNELS or TEST_CHANNELS.",
            "GEMINI_API_KEY is required.",
            "WHATSAPP_GROUPS must contain the exact target WhatsApp group name.",
            "WHATSAPP_INVITE_LINK is required.",
        ]);
    });

    test.each(["abc", "-1001,news", "12.5", "0", "9007199254740992"])(
        "rejects non-numeric channel ID %p",
        channels => {
            const env = {
                TELEGRAM_API_ID: "123456",
                TELEGRAM_API_HASH: "hash",
                ALERT_CHANNELS: channels,
                GEMINI_API_KEY: "key",
                WHATSAPP_GROUPS: "group",
                WHATSAPP_INVITE_LINK: "https://chat.whatsapp.com/example",
            };
            expect(validateConfig(env))
                .toContain("ALERT_CHANNELS and TEST_CHANNELS must contain only numeric Telegram channel IDs.");
        }
    );

    test.each(["not-a-url", "chat.whatsapp.com/example", "http://chat.whatsapp.com/example"])(
        "rejects invalid WhatsApp invite link %p",
        inviteLink => {
            const env = {
                TELEGRAM_API_ID: "123456",
                TELEGRAM_API_HASH: "hash",
                ALERT_CHANNELS: "-1001",
                GEMINI_API_KEY: "key",
                WHATSAPP_GROUPS: "group",
                WHATSAPP_INVITE_LINK: inviteLink,
            };
            expect(validateConfig(env)).toContain("WHATSAPP_INVITE_LINK must be a valid https URL.");
        }
    );

    test("rejects an invalid log time zone instead of crashing later", () => {
        const env = {
            TELEGRAM_API_ID: "123456",
            TELEGRAM_API_HASH: "hash",
            ALERT_CHANNELS: "-1001",
            GEMINI_API_KEY: "key",
            WHATSAPP_GROUPS: "group",
            WHATSAPP_INVITE_LINK: "https://chat.whatsapp.com/example",
            LOG_TIME_ZONE: "Not/AZone",
        };
        expect(validateConfig(env))
            .toContain("LOG_TIME_ZONE must be a valid IANA time zone name (for example Asia/Jerusalem).");
        expect(validateConfig({ ...env, LOG_TIME_ZONE: "Asia/Jerusalem" })).toEqual([]);
        expect(validateConfig({ ...env, LOG_TIME_ZONE: "" })).toEqual([]);
    });

    test.each(["", "abc", "123abc", "-1", "1.5", "9007199254740992"])(
        "rejects invalid Telegram API ID %p",
        apiId => {
            const env = {
                TELEGRAM_API_ID: apiId,
                TELEGRAM_API_HASH: "hash",
                ALERT_CHANNELS: "-1001",
                GEMINI_API_KEY: "key",
                WHATSAPP_GROUPS: "group",
                WHATSAPP_INVITE_LINK: "https://chat.whatsapp.com/example",
            };
            expect(validateConfig(env)).toContain("TELEGRAM_API_ID must be a positive integer.");
        }
    );

    test("accepts optional Groq fallback settings and rejects malformed ones", () => {
        const env = {
            TELEGRAM_API_ID: "123456",
            TELEGRAM_API_HASH: "hash",
            ALERT_CHANNELS: "-1001",
            GEMINI_API_KEY: "gemini-key",
            WHATSAPP_GROUPS: "group",
            WHATSAPP_INVITE_LINK: "https://chat.whatsapp.com/example",
        };
        expect(validateConfig(env)).toEqual([]);
        expect(validateConfig({ ...env, GROQ_API_KEY: "groq-key" })).toEqual([]);
        expect(validateConfig({ ...env, GROQ_API_KEY: "groq-key", GROQ_MODEL: "openai/gpt-oss-20b" })).toEqual([]);
        expect(validateConfig({ ...env, GROQ_API_KEY: "two words" }))
            .toContain("GROQ_API_KEY must not contain whitespace.");
        expect(validateConfig({ ...env, GROQ_MODEL: "openai/gpt-oss-20b" }))
            .toContain("GROQ_MODEL requires GROQ_API_KEY to be set.");
        expect(validateConfig({ ...env, GROQ_API_KEY: "groq-key", GROQ_MODEL: "not a model!" }))
            .toContain("GROQ_MODEL must be a valid Groq model ID (for example openai/gpt-oss-20b).");
    });
});
