// Groq fallback: when Gemini classification fails and GROQ_API_KEY is set,
// the same prompt is sent to Groq. Without the key, behaviour is unchanged.
const mockGenerateContent = jest.fn();
jest.mock("@google/genai", () => ({
    GoogleGenAI: jest.fn(() => ({
        models: { generateContent: mockGenerateContent },
    })),
}));

process.env.GEMINI_API_KEY = "test-key";
const { classifyMessage } = require("../src/messaging/classifier");

const LAUNCH_MESSAGE = "שיגורים מאיראן לעבר מרכז הארץ";

function groqResponse(content, ok = true, status = 200) {
    return {
        ok,
        status,
        json: async () => ({ choices: [{ message: { content } }] }),
    };
}

describe("Groq fallback classification", () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        mockGenerateContent.mockReset();
        global.fetch = jest.fn();
        delete process.env.GROQ_API_KEY;
        delete process.env.GROQ_MODEL;
    });

    afterAll(() => {
        global.fetch = originalFetch;
        delete process.env.GROQ_API_KEY;
        delete process.env.GROQ_MODEL;
    });

    test("falls back to Groq after Gemini failure and uses its category", async () => {
        process.env.GROQ_API_KEY = "groq-test-key";
        mockGenerateContent.mockRejectedValue(Object.assign(new Error("service unavailable"), { status: 503 }));
        global.fetch.mockResolvedValue(groqResponse(
            JSON.stringify({ category: "LAUNCH_REPORT", reasoning: "Groq fallback classification." })
        ));

        const result = await classifyMessage("channel", LAUNCH_MESSAGE, null);

        expect(result.category).toBe("LAUNCH_REPORT");
        expect(result.source).toBe("איראן");
        expect(global.fetch).toHaveBeenCalledTimes(1);
        const [url, options] = global.fetch.mock.calls[0];
        expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
        expect(options.headers.Authorization).toBe("Bearer groq-test-key");
        const body = JSON.parse(options.body);
        expect(body.model).toBe("openai/gpt-oss-20b");
        expect(body.messages[0].content).toContain("LAUNCH_REPORT");
    });

    test("honours GROQ_MODEL override", async () => {
        process.env.GROQ_API_KEY = "groq-test-key";
        process.env.GROQ_MODEL = "openai/gpt-oss-120b";
        mockGenerateContent.mockRejectedValue(new Error("bad request"));
        global.fetch.mockResolvedValue(groqResponse(
            JSON.stringify({ category: "IRRELEVANT", reasoning: "Not a launch." })
        ));

        const result = await classifyMessage("channel", LAUNCH_MESSAGE, null);

        expect(result.category).toBe("IRRELEVANT");
        expect(JSON.parse(global.fetch.mock.calls[0][1].body).model).toBe("openai/gpt-oss-120b");
    });

    test("without GROQ_API_KEY, Gemini failure keeps the PROCESSING_ERROR path and never calls Groq", async () => {
        mockGenerateContent.mockRejectedValue(new Error("bad request"));

        const result = await classifyMessage("channel", LAUNCH_MESSAGE, null);

        expect(result.category).toBe("PROCESSING_ERROR");
        expect(result.retryable).toBe(true);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test("when both providers fail, PROCESSING_ERROR is preserved with both errors", async () => {
        process.env.GROQ_API_KEY = "groq-test-key";
        mockGenerateContent.mockRejectedValue(new Error("gemini down"));
        global.fetch.mockResolvedValue(groqResponse("", false, 429));

        const result = await classifyMessage("channel", LAUNCH_MESSAGE, null);

        expect(result.category).toBe("PROCESSING_ERROR");
        expect(result.retryable).toBe(true);
        expect(result.error).toContain("gemini down");
        expect(result.error).toContain("429");
    });

    test("malformed Groq response keeps the PROCESSING_ERROR path", async () => {
        process.env.GROQ_API_KEY = "groq-test-key";
        mockGenerateContent.mockRejectedValue(new Error("gemini down"));
        global.fetch.mockResolvedValue(groqResponse("not json at all"));

        const result = await classifyMessage("channel", LAUNCH_MESSAGE, null);

        expect(result.category).toBe("PROCESSING_ERROR");
        expect(result.error).toContain("Groq returned no valid JSON object");
    });

    test("Gemini success does not call Groq even when the key is set", async () => {
        process.env.GROQ_API_KEY = "groq-test-key";
        mockGenerateContent.mockResolvedValue({
            text: JSON.stringify({ category: "LAUNCH_REPORT", reasoning: "Gemini classification." }),
        });

        const result = await classifyMessage("channel", LAUNCH_MESSAGE, null);

        expect(result.category).toBe("LAUNCH_REPORT");
        expect(global.fetch).not.toHaveBeenCalled();
    });
});
